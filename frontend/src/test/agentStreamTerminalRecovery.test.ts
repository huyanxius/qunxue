import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamAgentTurn, type AgentEvent } from '../modules/research-agent'

const turn = { conversation_id: 'conversation-terminal', message: '保留研究问题', idempotencyKey: 'terminal-run-key' }
const encoder = new TextEncoder()
const frame = (event: string, data: object) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
const citation = { citation_id: 'citation-1', label: '来源', kind: 'source', source_id: 'synthetic-source' }
const canvasPatch = { schema_version: 1, nodes: [], relations: [], remove_node_ids: [], remove_relation_ids: [] }
const snapshot = { conversation_id: turn.conversation_id, turns: [{ assistant: { content: '权威完整结论', citations: [citation] } }] }
const completion = frame('turn_completed', { conversation: snapshot, knowledge_release_id: 'synthetic-release' })

function openBody(cancel = vi.fn()) {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(value) { controller = value }, cancel })
  return { body, controller, cancel, send: (data: string) => controller.enqueue(encoder.encode(data)) }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Agent SSE terminal boundaries', () => {
  it('delivers all preterminal content and the authoritative snapshot, then settles despite a wedged EOF and trailing garbage', async () => {
    // Simulate an intermediary that never finishes close. Cleanup must be initiated, not awaited.
    const live = openBody(vi.fn(() => new Promise<void>(() => undefined)))
    const fetch = vi.fn(async () => new Response(live.body))
    vi.stubGlobal('fetch', fetch)
    const onEvent = vi.fn()
    const settled = streamAgentTurn(turn, onEvent)
    // This also catches failure on malformed trailing bytes in past implementations.
    void settled.catch(() => undefined)
    live.send(frame('assistant_delta', { delta: '界面已显示片段' }) + frame('citation_added', citation) + frame('canvas_patch', canvasPatch))

    const prefixBytes = encoder.encode(completion.slice(0, completion.indexOf('权')))
    const completeBytes = encoder.encode(completion)
    // Split both an actual Chinese UTF-8 character and the last blank-line byte.
    const split = prefixBytes.length + 1
    live.controller.enqueue(completeBytes.slice(0, split))
    live.controller.enqueue(completeBytes.slice(split, -1))
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(3))
    expect(live.cancel).not.toHaveBeenCalled()

    live.send('\n: late keep-alive\n\nevent: assistant_delta\ndata: {malformed}\n\n')
    await vi.waitFor(() => expect(live.cancel).toHaveBeenCalledOnce())
    await settled
    expect(live.body.locked).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(onEvent.mock.calls.map(([event]) => event)).toEqual([
      { type: 'assistant_delta', delta: '界面已显示片段' },
      { type: 'citation_added', citation },
      { type: 'canvas_patch', patch: canvasPatch },
      { type: 'turn_completed', conversation: snapshot, knowledge_release_id: 'synthetic-release' },
    ])
  })

  it.each([
    ['turn_failed', { code: 'agent_unavailable', message: '本轮未完成' }],
    ['turn_interrupted', { code: 'interrupted', message: '暂停并保留部分回答' }],
    ['research_waiting', { run_id: 'fixture-run', state: 'awaiting_clarification', question: '请补充' }],
    ['research_waiting', { run_id: 'fixture-run', state: 'awaiting_plan_confirmation', title: '待确认方案' }],
  ] as const)('settles %s without replay or losing the partial response (%j)', async (event, data) => {
    const live = openBody()
    const fetch = vi.fn(async () => new Response(live.body))
    vi.stubGlobal('fetch', fetch)
    const displayed: AgentEvent[] = []
    const result = streamAgentTurn(turn, (update) => displayed.push(update))
    void result.catch(() => undefined)

    const partial = { delta: '已生成内容' }
    live.send(frame('assistant_delta', partial) + frame(event, data) + frame('assistant_delta', { delta: '不可见的尾帧' }))
    await vi.waitFor(() => expect(live.cancel).toHaveBeenCalledOnce())
    await result
    expect(displayed).toEqual([{ type: 'assistant_delta', ...partial }, expect.objectContaining({ type: event, ...data })])
    expect(live.body.locked).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('releases the reader on caller abort and ignores a terminal after cancellation in the same received chunk', async () => {
    const live = openBody()
    const controller = new AbortController()
    const reason = new DOMException('切换对话', 'AbortError')
    const fetch = vi.fn(async () => new Response(live.body))
    vi.stubGlobal('fetch', fetch)
    const onEvent = vi.fn(() => controller.abort(reason))
    const result = expect(streamAgentTurn(turn, onEvent, controller.signal)).rejects.toBe(reason)
    const partial = { delta: '先保留片段' }
    live.send(frame('assistant_delta', partial) + completion)
    await vi.waitFor(() => expect(live.cancel).toHaveBeenCalledOnce())
    await result
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'assistant_delta', ...partial })
    expect(live.body.locked).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not settle a complete JSON line while its SSE frame is still open, but preserves the existing EOF fallback', async () => {
    const live = openBody()
    const fetch = vi.fn(async () => new Response(live.body))
    vi.stubGlobal('fetch', fetch)
    const onEvent = vi.fn()
    const done = vi.fn()
    const pending = streamAgentTurn(turn, onEvent).then(done)
    live.send(frame('assistant_delta', { delta: '片段' }) + completion.slice(0, -1))
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1))
    expect(done).not.toHaveBeenCalled()
    expect(live.cancel).not.toHaveBeenCalled()
    live.controller.close()
    await pending
    expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual(['assistant_delta', 'turn_completed'])
    expect(done).toHaveBeenCalledOnce()
    expect(live.cancel).not.toHaveBeenCalled()
    expect(live.body.locked).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('retains the existing same-key recovery when EOF precedes a valid terminal frame', async () => {
    vi.useFakeTimers()
    const uncompleted = new Response(frame('assistant_delta', { delta: '片段' }) + frame('turn_completed', { conversation: true }))
    const complete = new Response(completion)
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => complete).mockResolvedValueOnce(uncompleted)
    vi.stubGlobal('fetch', fetch)
    const onEvent = vi.fn()
    const pending = streamAgentTurn(turn, onEvent)
    void pending.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(249)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual(['assistant_delta'])
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(fetch).toHaveBeenCalledTimes(2)
    const [first, second] = fetch.mock.calls.map(([, init]) => init)
    expect(new Headers(first?.headers).get('Idempotency-Key')).toBe(turn.idempotencyKey)
    expect(second).toEqual(first)
    expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual(['assistant_delta', 'turn_completed'])
    expect(uncompleted.body?.locked).toBe(false)
    expect(complete.body?.locked).toBe(false)
  })

  it('does not reinterpret malformed, delimited terminal JSON as success or schedule a retry', async () => {
    const live = openBody()
    const fetch = vi.fn(async () => new Response(live.body))
    vi.stubGlobal('fetch', fetch)
    const onEvent = vi.fn()
    const pending = expect(streamAgentTurn(turn, onEvent)).rejects.toBeInstanceOf(SyntaxError)
    live.send('event: turn_completed\ndata: {malformed}\n\n')
    await pending
    expect(onEvent).not.toHaveBeenCalled()
    expect(live.cancel).toHaveBeenCalledOnce()
    expect(live.body.locked).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not replay an already settled server turn when a subscriber throws a TypeError on its terminal', async () => {
    vi.useFakeTimers()
    const failure = new TypeError('subscriber failed')
    const fetch = vi.fn(async () => new Response(completion))
    vi.stubGlobal('fetch', fetch)
    const onEvent = vi.fn(() => { throw failure })
    const result = expect(streamAgentTurn(turn, onEvent)).rejects.toBe(failure)
    await vi.advanceTimersByTimeAsync(1750)
    await result
    expect(onEvent).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

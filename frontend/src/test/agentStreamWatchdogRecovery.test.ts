import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { subscribeToSessionRejected } from '../api/sessionEvents'
import { streamAgentTurn } from '../modules/research-agent'

const payload = { message: '问题', conversation_id: 'one', idempotencyKey: 'recovery-stream-key' }
const end = 'event: turn_interrupted\ndata: {"code":"paused","message":"已停止"}\n\n'
const encoder = new TextEncoder()
const partialEvent = (word: string) => 'event: assistant_delta\ndata: ' + JSON.stringify({ delta: word }) + '\n\n'

function body(cancel = vi.fn()) {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value }, cancel })
  return { stream, controller, cancel, send: (value: string) => controller.enqueue(encoder.encode(value)) }
}

function install(stream: ReadableStream<Uint8Array>) {
  const fetch = vi.fn(async (_input: RequestInfo | URL, _options?: RequestInit) => new Response(stream))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Agent deadline watchdog recovery', () => {
  it('bounds header wait, aborts and discards a late body without 401 notification or replay', async () => {
    let answer!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { answer = resolve })
    const fetch = vi.fn((_input: RequestInfo | URL, _options?: RequestInit) => pending)
    const notify = vi.fn()
    const unsubscribe = subscribeToSessionRejected(notify)
    vi.stubGlobal('fetch', fetch)
    try {
      const responder = vi.fn()
      const checked = expect(streamAgentTurn(payload, responder)).rejects.toMatchObject({ name: 'AgentStreamTimeout', phase: 'headers' })
      const signal = fetch.mock.calls[0][1]?.signal
      await vi.advanceTimersByTimeAsync(19_999)
      expect(signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await checked
      expect(signal?.aborted).toBe(true)
      const late = body()
      answer(new Response(late.stream, { status: 401 }))
      await vi.advanceTimersByTimeAsync(2000)
      expect(late.cancel).toHaveBeenCalledTimes(1)
      expect(notify).not.toHaveBeenCalled()
      expect(responder).not.toHaveBeenCalled()
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      unsubscribe()
    }
  })

  it('starts idle after response headers and only a nonempty read resets it', async () => {
    let answer!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { answer = resolve })
    const fetch = vi.fn(() => pending)
    vi.stubGlobal('fetch', fetch)
    const pipe = body()
    const checked = expect(streamAgentTurn(payload, () => {})).rejects.toMatchObject({ phase: 'idle' })
    await vi.advanceTimersByTimeAsync(19_999)
    answer(new Response(pipe.stream))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(pipe.stream.locked).toBe(true)
    pipe.controller.enqueue(new Uint8Array())
    await vi.advanceTimersByTimeAsync(1)
    await checked
    expect(pipe.cancel).toHaveBeenCalledTimes(1)
    expect(pipe.stream.locked).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts heartbeat bytes without a total cap, preserving split UTF-8 and subsequent frames', async () => {
    const pipe = body()
    const fetch = install(pipe.stream)
    const events = vi.fn()
    const result = streamAgentTurn(payload, events)
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 62; i += 1) {
      await vi.advanceTimersByTimeAsync(5000)
      pipe.send(': keep-alive\n\n')
      await vi.advanceTimersByTimeAsync(0)
    }
    const frame = partialEvent('汉') + end
    const split = encoder.encode(frame.slice(0, frame.indexOf('汉'))).length + 1
    const bytes = encoder.encode(frame)
    await vi.advanceTimersByTimeAsync(29_000)
    pipe.controller.enqueue(bytes.slice(0, split))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(events).not.toHaveBeenCalled()
    pipe.controller.enqueue(bytes.slice(split))
    pipe.controller.close()
    await result
    expect(events.mock.calls).toEqual([
      [{ type: 'assistant_delta', delta: '汉' }],
      [{ type: 'turn_interrupted', code: 'paused', message: '已停止' }],
    ])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(pipe.cancel).not.toHaveBeenCalled()
    expect(pipe.stream.locked).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserves visible frames, cancels an unresponsive reader, and never replays idle timeout', async () => {
    const pipe = body(vi.fn(() => new Promise<void>(() => {})))
    const fetch = install(pipe.stream)
    const events = vi.fn()
    const checked = expect(streamAgentTurn(payload, events)).rejects.toMatchObject({ phase: 'idle' })
    await vi.advanceTimersByTimeAsync(0)
    pipe.send(partialEvent('已显示'))
    await vi.advanceTimersByTimeAsync(30_000)
    await checked
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(pipe.cancel).toHaveBeenCalledTimes(1)
    expect(pipe.stream.locked).toBe(false)
    expect(() => pipe.send(end)).toThrow()
    await vi.advanceTimersByTimeAsync(2000)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(events.mock.calls).toEqual([[{ type: 'assistant_delta', delta: '已显示' }]])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('after a terminal event cleans up stalled EOF without error or replay', async () => {
    const pipe = body()
    const fetch = install(pipe.stream)
    const events = vi.fn()
    const checked = expect(streamAgentTurn(payload, events)).resolves.toBeUndefined()
    await vi.advanceTimersByTimeAsync(0)
    pipe.send(end)
    await vi.advanceTimersByTimeAsync(30_000)
    await checked
    expect(events.mock.calls).toEqual([[{ type: 'turn_interrupted', code: 'paused', message: '已停止' }]])
    expect(pipe.cancel).toHaveBeenCalledTimes(1)
    expect(pipe.stream.locked).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('prefers the exact same-tick caller cancellation over an already-fired watchdog', async () => {
    const control = new AbortController()
    const reason = Symbol('caller received cancellation')
    const fetch = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetch)
    const checked = expect(streamAgentTurn(payload, () => {}, control.signal)).rejects.toBe(reason)
    vi.advanceTimersByTime(20_000)
    control.abort(reason)
    await checked
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps exact caller reason during the existing reconnect backoff', async () => {
    const control = new AbortController()
    const reason = new DOMException('返回列表', 'AbortError')
    const fetch = vi.fn(async () => { throw new TypeError('offline') })
    vi.stubGlobal('fetch', fetch)
    const checked = expect(streamAgentTurn(payload, () => {}, control.signal)).rejects.toBe(reason)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    control.abort(reason)
    await checked
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

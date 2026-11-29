import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const buildUrl = vi.hoisted(() => vi.fn())

vi.mock('../../api/client', () => ({
  apiClient: { buildUrl },
  observeSessionRejection: vi.fn(),
}))

import {
  parseAgentEventStream,
  streamAgentTurn,
} from './researchAgentApi'

beforeEach(() => {
  buildUrl.mockReset()
  buildUrl.mockImplementation(({ path, url }: {
    path?: Record<string, unknown>
    url: string
  }) => {
    const resolvedPath = Object.entries(path ?? {}).reduce(
      (current, [key, value]) => current.replace(`{${key}}`, encodeURIComponent(String(value))),
      url,
    )
    return `https://api.qunxue.test${resolvedPath}`
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('research agent SSE adapter', () => {
  it('preserves the Agent runtime mode reported by the independent runner', () => {
    expect(parseAgentEventStream(
      'event: turn_started\ndata: {"conversation_id":"conversation-1","run_id":"run-1","replayed":false,"runtime_mode":"base"}\n',
    )).toEqual([{
      type: 'turn_started',
      conversation_id: 'conversation-1',
      run_id: 'run-1',
      replayed: false,
      runtime_mode: 'base',
    }])
  })

  it('parses streamed deltas and citation events without exposing framework messages', () => {
    const events = parseAgentEventStream([
      'event: agent_status',
      'data: {"status":"thinking"}',
      '',
      'event: assistant_delta',
      'data: {"delta":"知识"}',
      '',
      'event: citation_added',
      'data: {"citation_id":"knowledge:C1","label":"符号互动论","kind":"entry"}',
      '',
    ].join('\n'))

    expect(events).toEqual([
      { type: 'agent_status', status: 'thinking' },
      { type: 'assistant_delta', delta: '知识' },
      {
        type: 'citation_added',
        citation: { citation_id: 'knowledge:C1', label: '符号互动论', kind: 'entry' },
      },
    ])
  })

  it('ignores retired Agent statuses outside the frozen stream contract', () => {
    expect(parseAgentEventStream(
      'event: agent_status\ndata: {"status":"retrieving"}\n',
    )).toEqual([])
  })

  it('parses tool progress events for the visible Agent work trace', () => {
    const events = parseAgentEventStream([
      'event: tool_started',
      'data: {"tool":"search_knowledge","call_id":"tool-call-1","input":{"query":"青年孤独"}}',
      '',
      'event: tool_finished',
      'data: {"tool":"search_knowledge","call_id":"tool-call-1","output":{"summary":"找到 3 条可引用证据"}}',
      '',
    ].join('\n'))

    expect(events).toEqual([
      {
        type: 'tool_started',
        tool: 'search_knowledge',
        call_id: 'tool-call-1',
        input: { query: '青年孤独' },
        detail: null,
      },
      {
        type: 'tool_finished',
        tool: 'search_knowledge',
        call_id: 'tool-call-1',
        output: { summary: '找到 3 条可引用证据' },
        detail: null,
      },
    ])
  })

  it('parses a typed research canvas patch independently from tool activity', () => {
    const patch = {
      schema_version: 1 as const,
      nodes: [{
        id: 'claim-time-poverty',
        kind: 'claim' as const,
        title: '时间贫困压缩稳定关系的维护空间',
        summary: '高强度劳动与通勤使重复互动更难持续。',
        status: 'grounded' as const,
        citation_ids: [],
      }],
      relations: [],
      remove_node_ids: [],
      remove_relation_ids: [],
    }

    expect(parseAgentEventStream(
      `event: canvas_patch\ndata: ${JSON.stringify(patch)}\n`,
    )).toEqual([{ type: 'canvas_patch', patch }])
  })

  it('rejects canvas patches whose nested nodes or relations violate the contract', () => {
    const invalidPatches = [
      {
        schema_version: 1,
        nodes: [{
          id: 'tool-step',
          kind: 'tool',
          title: '检索知识库',
          status: 'running',
          citation_ids: [],
        }],
        relations: [],
        remove_node_ids: [],
        remove_relation_ids: [],
      },
      {
        schema_version: 1,
        nodes: [],
        relations: [{
          id: 'relation-invalid',
          source: 'claim-a',
          relation: 'supports',
        }],
        remove_node_ids: [],
        remove_relation_ids: [],
      },
    ]

    for (const patch of invalidPatches) {
      expect(parseAgentEventStream(
        `event: canvas_patch\ndata: ${JSON.stringify(patch)}\n`,
      )).toEqual([])
    }
  })

  it('parses a failed tool call without turning it into a completed step', () => {
    expect(parseAgentEventStream([
      'event: tool_failed',
      'data: {"tool":"search_knowledge","call_id":"tool-call-2","input":{"query":"青年孤独"},"message":"知识库暂时不可用","error_code":"knowledge_unavailable","detail":"请稍后重试"}',
      '',
    ].join('\n'))).toEqual([
      {
        type: 'tool_failed',
        tool: 'search_knowledge',
        call_id: 'tool-call-2',
        input: { query: '青年孤独' },
        message: '知识库暂时不可用',
        error_code: 'knowledge_unavailable',
        detail: '请稍后重试',
      },
    ])
  })

  it('parses an explicit interruption event', () => {
    expect(parseAgentEventStream(
      'event: turn_interrupted\ndata: {"code":"interrupted","message":"已停止生成"}\n',
    )).toEqual([
      { type: 'turn_interrupted', code: 'interrupted', message: '已停止生成' },
    ])
  })

  it('builds the raw Agent stream through the shared API base URL', async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL) => new Response(
      'event: turn_failed\ndata: {"code":"agent_unavailable","message":"暂不可用"}\n\n',
    ))
    vi.stubGlobal('fetch', fetch)
    await streamAgentTurn({ message: '你好', idempotencyKey: 'turn-1' }, () => undefined)
    expect(buildUrl).toHaveBeenCalledWith({ url: '/api/agent/turns' })
    expect(fetch.mock.calls[0][0]).toBe('https://api.qunxue.test/api/agent/turns')
  })

  it('reconnects a truncated mobile stream with the same idempotency key', async () => {
    const events: string[] = []
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(
        'event: turn_started\ndata: {"conversation_id":"conversation-1","run_id":"run-1","replayed":false}\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      ))
      .mockResolvedValueOnce(new Response(
        'event: turn_started\ndata: {"conversation_id":"conversation-1","run_id":"run-1","replayed":true}\n\n'
          + 'event: turn_completed\ndata: {"conversation":{"conversation_id":"conversation-1","turns":[]},"knowledge_release_id":"release-1"}\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      ))
    vi.stubGlobal('fetch', fetch)

    await streamAgentTurn(
      { conversation_id: null, message: '问题', idempotencyKey: 'truncated-1' },
      (event) => events.push(event.type),
    )

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(events).toContain('turn_completed')
  })

  it('surfaces a validation response as an actionable input error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 422 })))

    await expect(streamAgentTurn(
      { conversation_id: null, message: '超长问题', idempotencyKey: 'invalid-1' },
      () => undefined,
    )).rejects.toThrow('问题长度或格式不符合要求')
  })
})

it('ends repeated connection failures so the user can recover explicitly', async () => {
  vi.useFakeTimers()
  const fetch = vi.fn(async () => { throw new TypeError('offline') })
  vi.stubGlobal('fetch', fetch)
  const result = expect(streamAgentTurn({ conversation_id: 'a', message: '保留问题', idempotencyKey: 'same-run' }, () => undefined)).rejects.toThrow(/连接|offline|中断/)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(fetch.mock.calls.length).toBeLessThanOrEqual(4)
  await result
  vi.useRealTimers()
})

it('sends the selected course through the actual streaming request', async () => {
  const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('event: turn_failed\ndata: {"code":"agent_unavailable","message":"暂不可用"}\n\n', { headers: { 'Content-Type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetch)
  await streamAgentTurn({ message: '按课件回答', reference_knowledge_base_id: 'course-1', idempotencyKey: 'course-turn' }, () => undefined)
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({ reference_knowledge_base_id: 'course-1' })
})

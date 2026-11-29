import { afterEach, describe, expect, it, vi } from 'vitest'
import { subscribeToSessionRejected } from '../api/sessionEvents'
import {
  confirmResearchStartProposal,
  deleteAgentConversation,
  getAgentConversation,
  getResearchStartJourney,
  listAgentConversations,
  renameAgentConversation,
  stopAgentRun,
} from '../modules/research-agent'

const conversation = { conversation_id: 'test/one', title: '样例', updated_at: '2026-01-01T00:00:00Z', turn_count: 0 }
const proposal = { proposalId: 'proposal/1', expectedVersion: 4, phenomenon: '现象', researchIntent: null, context: null, idempotencyKey: 'owned-proposal-key' }
const journey = { conversation_id: conversation.conversation_id, status: 'collecting', task_id: null, proposal: null, navigation: null }

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Agent non-stream generated Request boundary', () => {
  it('preserves endpoints, IDs, credentials, and the conversation shape', async () => {
    const fetch = vi.fn(async (request: Request) => request.url.endsWith('/conversations') ? json({ items: [conversation] }) : json(conversation))
    vi.stubGlobal('fetch', fetch)
    await expect(listAgentConversations()).resolves.toEqual([conversation])
    await expect(getAgentConversation('test/one')).resolves.toEqual(conversation)
    expect(fetch.mock.calls.map(([request]) => [request.method, new URL(request.url).pathname, request.credentials])).toEqual([
      ['GET', '/api/agent/conversations', 'include'],
      ['GET', '/api/agent/conversations/test%2Fone', 'include'],
    ])
  })

  it('uses a new PATCH key per rename even when the title repeats, and a stable empty DELETE', async () => {
    const bare = new Response(null, { status: 204 })
    const parse = vi.spyOn(bare, 'json')
    const read = vi.spyOn(bare, 'text')
    const fetch = vi.fn(async (request: Request) => request.method === 'DELETE' ? bare : json(conversation))
    vi.stubGlobal('fetch', fetch)
    await renameAgentConversation('test/one', '同名')
    await renameAgentConversation('test/one', '同名')
    await expect(deleteAgentConversation('test/one')).resolves.toBeUndefined()
    await expect(deleteAgentConversation('test/one')).resolves.toBeUndefined()
    const keys = []
    for (const [request] of fetch.mock.calls) {
      expect(new URL(request.url).pathname).toBe('/api/agent/conversations/test%2Fone')
      expect(request.credentials).toBe('include')
      const key = request.headers.get('Idempotency-Key')
      if (request.method === 'PATCH') {
        expect(key).toMatch(/^[0-9a-f-]{8,128}$/)
        keys.push(key)
        expect(await request.json()).toEqual({ title: '同名' })
      } else {
        expect(request.method).toBe('DELETE')
        expect(key).toBe('delete-agent-conversation:test/one')
        expect(request.body).toBeNull()
      }
    }
    expect(new Set(keys).size).toBe(2)
    expect(parse).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
  })

  it('keeps the proposal caller key, expected version and nullable fields, mapping both results', async () => {
    const bound = { ...journey, status: 'task_bound', task_id: 'task-1', navigation: {
      knowledge_release_id: 'release-1', phenomenon_summary: '现象', resume_path: '/research/task-1',
    } }
    const fetch = vi.fn(async (request: Request) => json(request.method === 'POST' ? bound : journey))
    vi.stubGlobal('fetch', fetch)
    await expect(getResearchStartJourney('test/one')).resolves.toEqual({
      conversationId: 'test/one', status: 'collecting', taskId: null, proposal: null,
      knowledgeReleaseId: null, phenomenonConfirmed: false, resumePath: null,
    })
    await expect(confirmResearchStartProposal(proposal)).resolves.toMatchObject({
      status: 'task_bound', taskId: 'task-1', phenomenonConfirmed: true,
      knowledgeReleaseId: 'release-1', resumePath: '/research/task-1',
    })
    const [[get], [post]] = fetch.mock.calls
    expect(new URL(get.url).pathname).toBe('/api/agent/conversations/test%2Fone/journey')
    expect(new URL(post.url).pathname).toBe('/api/agent/research-start-proposals/proposal%2F1/confirm')
    expect(post.headers.get('Idempotency-Key')).toBe('owned-proposal-key')
    expect(await post.json()).toEqual({ expected_version: 4, phenomenon: '现象', research_intent: null, context: null })
  })

  it.each([
    [401, '无法加载对话记录'],
    [403, '无法加载对话记录'],
    [429, '无法加载对话记录'],
  ])('retains the error and dispatches one notification only for live 401 (%s)', async (status, message) => {
    const notify = vi.fn()
    const unsubscribe = subscribeToSessionRejected(notify)
    const fetch = vi.fn(async () => json({}, status))
    vi.stubGlobal('fetch', fetch)
    try {
      await expect(listAgentConversations()).rejects.toThrow(message)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(notify).toHaveBeenCalledTimes(status === 401 ? 1 : 0)
    } finally {
      unsubscribe()
    }
  })

  it.each([
    listAgentConversations,
    (signal: AbortSignal) => getAgentConversation('test/one', signal),
    (signal: AbortSignal) => getResearchStartJourney('test/one', signal),
    (signal: AbortSignal) => confirmResearchStartProposal(proposal, signal),
  ])('passes cancellation to Request and ignores late 401 without retry', async (go) => {
    const controller = new AbortController()
    const reason = new DOMException('取消', 'AbortError')
    const notify = vi.fn()
    const unsubscribe = subscribeToSessionRejected(notify)
    let ready!: (request: Request) => void
    let respond!: (response: Response) => void
    const sent = new Promise<Request>((resolve) => { ready = resolve })
    const reply = new Promise<Response>((resolve) => { respond = resolve })
    const fetch = vi.fn((request: Request) => { ready(request); return reply })
    vi.stubGlobal('fetch', fetch)
    try {
      const checked = expect(go(controller.signal)).rejects.toBe(reason)
      const request = await sent
      controller.abort(reason)
      expect(request.signal.reason).toBe(reason)
      respond(json({}, 401))
      await checked
      expect(notify).not.toHaveBeenCalled()
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
    }
  })

  it('keeps localized write, journey-not-found and confirmation-conflict messages without retry', async () => {
    const fetch = vi.fn(async (request: Request) => json({}, request.method === 'POST' ? 409 : 404))
    vi.stubGlobal('fetch', fetch)
    await expect(renameAgentConversation('test/one', '标题')).rejects.toThrow('这段对话不存在或无权访问。')
    await expect(deleteAgentConversation('test/one')).rejects.toThrow('这段对话不存在或无权访问。')
    await expect(getResearchStartJourney('test/one')).rejects.toThrow('这段研究对话不存在或无权访问。')
    await expect(confirmResearchStartProposal(proposal)).rejects.toThrow('研究状态已更新，请重新加载后继续。')
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('actually sets Request.keepalive and accepts running 202 without timers', async () => {
    vi.useFakeTimers()
    const running = { run_id: 'run/1', status: 'running', cancel_requested: true }
    const fetch = vi.fn(async (_request: Request) => json(running, 202))
    vi.stubGlobal('fetch', fetch)
    await expect(stopAgentRun('run/1', { keepalive: true })).resolves.toEqual(running)
    const request = fetch.mock.calls[0][0]
    expect(request.keepalive).toBe(true)
    expect(request.credentials).toBe('include')
    expect(request.method).toBe('POST')
    expect(new URL(request.url).pathname).toBe('/api/agent/runs/run%2F1/stop')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('polls running 202 at exact cadence and returns bare 204 with a stable fallback key', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('crypto', {})
    const start = Date.now()
    const times: number[] = []
    const fetch = vi.fn(async (_request: Request) => {
      times.push(Date.now() - start)
      return times.length < 3 ? json({ run_id: 'old', status: 'running', cancel_requested: true }, 202) : new Response(null, { status: 204 })
    })
    vi.stubGlobal('fetch', fetch)
    const checked = expect(stopAgentRun('old')).resolves.toEqual({ run_id: 'old', status: 'interrupted', cancel_requested: true })
    await vi.advanceTimersByTimeAsync(500)
    await checked
    expect(times).toEqual([0, 250, 500])
    expect(fetch.mock.calls.map(([request]) => request.headers.get('Idempotency-Key'))).toEqual(Array(3).fill('stop-agent-run:old'))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('maps JSON 200 and keeps the original 40-request retry limit for running 202', async () => {
    vi.useFakeTimers()
    const stopped = { run_id: 'done', status: 'completed', cancel_requested: false }
    const fetch = vi.fn(async (_request: Request) => json(stopped))
    vi.stubGlobal('fetch', fetch)
    await expect(stopAgentRun('done')).resolves.toEqual(stopped)
    fetch.mockClear().mockImplementation(async () => json({ ...stopped, status: 'running' }, 202))
    const checked = expect(stopAgentRun('done')).rejects.toThrow('暂停仍未确认，请重试暂停。')
    await vi.advanceTimersByTimeAsync(39 * 250)
    await checked
    expect(fetch).toHaveBeenCalledTimes(40)
    expect(new Set(fetch.mock.calls.map(([request]) => request.headers.get('Idempotency-Key'))).size).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

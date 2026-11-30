import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiRequestError } from '../api/error'
import { subscribeToSessionRejected } from '../api/sessionEvents'
import { streamAgentTurn } from '../modules/research-agent'

const turn = { conversation_id: 'conversation-1', message: '保留的问题', idempotencyKey: 'same-run-key' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Agent raw streaming HTTP rejection', () => {
  it.each([
    [401, '登录状态已失效，请重新登录后继续研究。'],
    [403, '登录状态已失效，请重新登录后继续研究。'],
    [422, '问题长度或格式不符合要求，请修改后重试。'],
    [429, 'Agent 暂时无法连接'],
    [503, 'Agent 暂时无法连接'],
  ])('keeps the localized message, typed status, and notification policy (%i)', async (status, message) => {
    const notify = vi.fn()
    const unsubscribe = subscribeToSessionRejected(notify)
    const onEvent = vi.fn()
    const response = new Response('raw error body', { status, headers: { 'Retry-After': '120' } })
    const read = vi.spyOn(response, 'text')
    const fetch = vi.fn(async () => response)
    vi.stubGlobal('fetch', fetch)
    try {
      const failure = await streamAgentTurn(turn, onEvent).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(ApiRequestError)
      expect(failure).toMatchObject({ status, message })
      expect((failure as ApiRequestError).retryAfter).toBe(status === 429 ? '120' : undefined)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(notify).toHaveBeenCalledTimes(status === 401 ? 1 : 0)
      expect(onEvent).not.toHaveBeenCalled()
      expect(read).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it.each([null, 'Wed, 21 Oct 2030 07:28:00 GMT'])('keeps raw optional 429 metadata without scheduling (%s)', async (header) => {
    vi.useFakeTimers()
    const fetch = vi.fn(async () => new Response(null, {
      status: 429,
      headers: header === null ? undefined : { 'Retry-After': header },
    }))
    vi.stubGlobal('fetch', fetch)
    const failure = await streamAgentTurn(turn, () => {}).catch((error: unknown) => error)
    expect(failure).toMatchObject({ status: 429 })
    expect((failure as ApiRequestError).retryAfter).toBe(header ?? undefined)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores a late 401 after user abort without notification or replay', async () => {
    const controller = new AbortController()
    const reason = new DOMException('导航取消', 'AbortError')
    const notify = vi.fn()
    const unsubscribe = subscribeToSessionRejected(notify)
    const onEvent = vi.fn()
    let send!: (response: Response) => void
    const reply = new Promise<Response>((resolve) => { send = resolve })
    const fetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => reply)
    vi.stubGlobal('fetch', fetch)
    try {
      const checked = expect(streamAgentTurn(turn, onEvent, controller.signal)).rejects.toBe(reason)
      const attemptSignal = fetch.mock.calls[0][1]?.signal
      expect(attemptSignal?.aborted).toBe(false)
      controller.abort(reason)
      expect(attemptSignal?.reason).toBe(reason)
      send(new Response('', { status: 401 }))
      await checked
      expect(notify).not.toHaveBeenCalled()
      expect(onEvent).not.toHaveBeenCalled()
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
    }
  })

  it('keeps all three early-EOF replay delays, request bodies and idempotency keys', async () => {
    vi.useFakeTimers()
    const began = Date.now()
    const attempts: number[] = []
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      attempts.push(Date.now() - began)
      return new Response('event: assistant_delta\ndata: {"delta":"片段"}\n\n')
    })
    vi.stubGlobal('fetch', fetch)
    const onEvent = vi.fn()
    const checked = expect(streamAgentTurn(turn, onEvent)).rejects.toThrow('完成前中断')
    await vi.advanceTimersByTimeAsync(1750)
    await checked
    expect(attempts).toEqual([0, 250, 750, 1750])
    expect(onEvent).toHaveBeenCalledTimes(4)
    for (const [input, init] of fetch.mock.calls) {
      expect(input).toBe(`${location.origin}/api/agent/turns`)
      expect(init).toMatchObject({ method: 'POST', credentials: 'include' })
      expect(new Headers(init?.headers).get('Idempotency-Key')).toBe(turn.idempotencyKey)
      expect(init?.body).toBe(fetch.mock.calls[0][1]?.body)
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('notifies once when an existing network replay ends in a live 401, then stops', async () => {
    vi.useFakeTimers()
    const notify = vi.fn()
    const unsubscribe = subscribeToSessionRejected(notify)
    const fetch = vi.fn(async () => new Response(null, { status: 401 }))
      .mockRejectedValueOnce(new TypeError('offline'))
    vi.stubGlobal('fetch', fetch)
    try {
      const checked = expect(streamAgentTurn(turn, () => {})).rejects.toMatchObject({ status: 401 })
      await vi.advanceTimersByTimeAsync(1000)
      await checked
      expect(notify).toHaveBeenCalledTimes(1)
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      unsubscribe()
    }
  })
})

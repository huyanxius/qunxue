import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiClient } from '../api/client'
import { ApiRequestError } from '../api/error'
import { subscribeToSessionRejected } from '../api/sessionEvents'
import { streamAgentTurn } from '../modules/research-agent'

const turn = { conversation_id: 'conversation-1', message: '保留的问题', idempotencyKey: 'same-run-key' }
const terminal = 'event: turn_failed\ndata: {"code":"turn_timeout","message":"等待响应超时"}\n\n'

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
    // A gateway may send status headers before completing the error body.
    const cancel = vi.fn(() => new Promise<void>(() => undefined))
    const body = new ReadableStream<Uint8Array>({ cancel })
    const response = new Response(body, { status, headers: { 'Retry-After': '120' } })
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
      expect(cancel).toHaveBeenCalledOnce()
      expect(body.locked).toBe(false)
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
      expect(fetch.mock.calls[0][1]?.signal).toBe(controller.signal)
      controller.abort(reason)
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

  it('uses the configured SDK transport for streams without borrowing its JSON parser', async () => {
    const initial = apiClient.getConfig()
    const configured = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(terminal))
    const fallback = vi.fn(async () => new Response(terminal))
    const onEvent = vi.fn()
    apiClient.setConfig({ baseUrl: 'https://api.qunxue.test/root', credentials: 'same-origin', fetch: configured })
    vi.stubGlobal('fetch', fallback)
    try {
      await streamAgentTurn(turn, onEvent)
      expect(configured).toHaveBeenCalledTimes(1)
      const [url, init] = configured.mock.calls[0]
      expect(url).toBe('https://api.qunxue.test/root/api/agent/turns')
      expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' })
      expect(new Headers(init?.headers).get('Accept')).toBe('text/event-stream')
      expect(new Headers(init?.headers).get('Idempotency-Key')).toBe(turn.idempotencyKey)
      expect(fallback).not.toHaveBeenCalled()
      expect(onEvent).toHaveBeenCalledWith({ type: 'turn_failed', code: 'turn_timeout', message: '等待响应超时' })
    } finally {
      apiClient.setConfig(initial)
    }
  })

  it('never replays a turn when the event subscriber throws a TypeError', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn(async () => new Response('event: assistant_delta\ndata: {"delta":"片段"}\n\n'))
    vi.stubGlobal('fetch', fetch)
    const failure = new TypeError('event consumer fault')
    const onEvent = vi.fn(() => { throw failure })
    const checked = expect(streamAgentTurn(turn, onEvent)).rejects.toBe(failure)
    await vi.advanceTimersByTimeAsync(1750)
    await checked
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(onEvent).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserves the caller deadline reason if canceling a pending replay', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn(async () => { throw new TypeError('offline') })
    vi.stubGlobal('fetch', fetch)
    const controller = new AbortController()
    const reason = new DOMException('caller deadline', 'TimeoutError')
    const promise = streamAgentTurn(turn, () => {}, controller.signal).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(1)
    expect(vi.getTimerCount()).toBe(1)
    controller.abort(reason)
    await vi.advanceTimersByTimeAsync(1750)
    expect(await promise).toBe(reason)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([200, 401])('releases the unread body of a late %i after the calling scope ends', async (status) => {
    const controller = new AbortController()
    const reason = new DOMException('旧页面已关闭', 'AbortError')
    const cancel = vi.fn()
    const onEvent = vi.fn()
    let send!: (response: Response) => void
    const fetch = vi.fn(() => new Promise<Response>((resolve) => { send = resolve }))
    vi.stubGlobal('fetch', fetch)
    const checked = expect(streamAgentTurn(turn, onEvent, controller.signal)).rejects.toBe(reason)
    controller.abort(reason)
    send(new Response(new ReadableStream({ cancel }), { status }))
    await checked
    expect(cancel).toHaveBeenCalledExactlyOnceWith(reason)
    expect(onEvent).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('cancels a held read when the caller stops even if the body ignores the fetch signal', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const reason = new DOMException('已取消本次读取', 'AbortError')
    const cancel = vi.fn()
    let close!: () => void
    const fetch = vi.fn(async () => new Response(new ReadableStream({
      start(source) { close = () => source.close() },
      cancel,
    })))
    vi.stubGlobal('fetch', fetch)
    let settled = false
    const run = streamAgentTurn(turn, () => {}, controller.signal).catch((error: unknown) => {
      settled = true
      return error
    })
    await vi.advanceTimersByTimeAsync(0)
    controller.abort(reason)
    await vi.advanceTimersByTimeAsync(0)
    const settledOnAbort = settled
    if (!settledOnAbort) close() // make the old implementation settle for the comparison
    expect(await run).toBe(reason)
    expect(settledOnAbort).toBe(true)
    expect(cancel).toHaveBeenCalledExactlyOnceWith(reason)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('has no local retry or deadline while headers and idle SSE are expected', async () => {
    vi.useFakeTimers()
    const onEvent = vi.fn()
    let send!: (response: Response) => void
    const fetch = vi.fn(() => new Promise<Response>((resolve) => { send = resolve }))
    vi.stubGlobal('fetch', fetch)
    const run = streamAgentTurn(turn, onEvent)
    await vi.advanceTimersByTimeAsync(35_000)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(onEvent).not.toHaveBeenCalled()

    let emit!: (bytes: Uint8Array) => void
    const cancel = vi.fn()
    send(new Response(new ReadableStream({
      start(controller) { emit = (bytes) => controller.enqueue(bytes) },
      cancel,
    })))
    const encode = new TextEncoder()
    for (let i = 0; i < 60; i++) {
      emit(encode.encode(': heartbeat\n\n'))
      await vi.advanceTimersByTimeAsync(5_000)
    }
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(onEvent).not.toHaveBeenCalled()
    emit(encode.encode(terminal))
    await run
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'turn_failed', code: 'turn_timeout', message: '等待响应超时' })
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render as testingRender, renderHook as testingRenderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { useResearchMaterialWindowKey } from './researchMaterialWindowQuery'
import { ResearchMaterialsPanel } from './ResearchMaterialsPanel'
import { useResearchMaterialWindow } from './useResearchMaterialWindow'

const fixtureSession = { user: { userId: 'material-owner' }, sessionId: 'material-session' }

function fixture() {
  const client = new QueryClient()
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>
    <PrivateQuerySessionContext.Provider value={fixtureSession}>{children}</PrivateQuerySessionContext.Provider>
  </QueryClientProvider>
}

function render(ui: ReactNode) {
  return testingRender(ui, { wrapper: fixture() })
}

function renderWindow() {
  return testingRenderHook(() => {
    const key = useResearchMaterialWindowKey('t1', 'workspace', true)
    return useResearchMaterialWindow('t1', true, key!)
  }, { wrapper: fixture() })
}

const headCursor = 'v1.synthetic_cursor'
const header = 'X-Qunxue-Materials-Cursor'

function json(body: unknown, cursor?: string, status = 200) {
  return Response.json(body, { status, headers: cursor ? { [header]: cursor } : {} })
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}
function source(taskId: string, id: string, name: string, pending = false) {
  return {
    material_id: id, task_id: taskId, filename: name, media_type: 'text/plain',
    size_bytes: 100, status: pending ? 'processing' : 'ready',
    ingestion_status: pending ? 'queued' : 'ready', segment_count: pending ? 0 : 2,
    updated_at: '2026-11-29T12:00:00Z',
  }
}
function page(taskId: string, items: object[], cursor?: string) {
  return json({ task_id: taskId, items }, cursor)
}
function panel(taskId = 't1', enabled = true) {
  return <ResearchMaterialsPanel presentation="workspace" taskId={taskId} enableMaterialKeyset={enabled} />
}
const old = source('t1', 'm-head', '较新的材料.txt')
const tail = source('t1', 'm-tail', '更早的材料.txt')
const loadMore = () => fireEvent.click(screen.getByRole('button', { name: '加载更多材料' }))

function server(handler: (url: URL, request: Request) => Promise<Response> | Response) {
  const handlers = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    return handler(new URL(request.url), request)
  })
  vi.stubGlobal('fetch', handlers)
  return handlers
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('opt-in research material workbench window', () => {
  it.each(['default-workspace', 'dialog'])('leaves %s on the original list and UI', async (mode) => {
    const queries: string[] = []
    server((url) => {
      if (!url.pathname.endsWith('/materials')) return json({})
      queries.push(url.search)
      return page('t1', [old], headCursor)
    })
    render(mode === 'dialog' ? <ResearchMaterialsPanel taskId="t1" enableMaterialKeyset /> : panel('t1', false))
    expect(await screen.findByRole('button', { name: '查看材料：较新的材料.txt' })).toBeVisible()
    expect(queries).toEqual([''])
    expect(screen.queryByRole('button', { name: '加载更多材料' })).not.toBeInTheDocument()
    expect(screen.queryByText('没有更早的材料')).not.toBeInTheDocument()
    expect(screen.queryByText(/^已显示/)).not.toBeInTheDocument()
  })

  it.each([undefined, 'v2.unsupported', 'v1.a, v1.b'])('treats first header %s as compatibility, not end', async (value) => {
    const queries: string[] = []
    server((url) => {
      if (!url.pathname.endsWith('/materials')) return json({})
      queries.push(url.search)
      return page('t1', [old], value)
    })
    render(panel())
    expect(await screen.findByRole('button', { name: '查看材料：较新的材料.txt' })).toBeVisible()
    expect(queries).toEqual(['?pagination=keyset-v1'])
    expect(screen.queryByRole('button', { name: '加载更多材料' })).not.toBeInTheDocument()
    expect(screen.queryByText('没有更早的材料')).not.toBeInTheDocument()
  })

  it('only an explicit click loads one older page and late overlapping poll cannot remove or duplicate tail rows', async () => {
    vi.useFakeTimers()
    const pendingHead = source('t1', 'm-head', old.filename, true)
    const pendingTail = source('t1', 'm-tail', tail.filename, true)
    const headPoll = deferred<Response>()
    const tailPage = deferred<Response>()
    const queries: Array<string | null> = []
    const observations: string[] = []
    server((url) => {
      if (url.pathname.endsWith('/ingestion')) {
        const id = url.pathname.split('/').at(-2)!
        observations.push(id)
        return observations.length === 1 ? headPoll.promise : json({
          material_id: id, ingestion_status: 'ready', ingestion_job_id: 'tail-job',
        })
      }
      if (!url.pathname.endsWith('/materials')) return json({})
      const after = url.searchParams.get('cursor')
      queries.push(after)
      if (after) return tailPage.promise
      return page('t1', [pendingHead], headCursor)
    })
    await act(async () => { render(panel()) })
    expect(queries).toEqual([null])
    await act(() => vi.advanceTimersByTimeAsync(1500))
    expect(observations).toEqual(['m-head'])
    const button = screen.getByRole('button', { name: '加载更多材料' })
    await act(async () => { fireEvent.click(button); fireEvent.click(button) })
    expect(queries).toEqual([null, headCursor])
    expect(screen.getByRole('button', { name: '正在加载更早的材料…' })).toBeDisabled()

    await act(async () => { tailPage.resolve(page('t1', [old, pendingTail, pendingTail], 'end')) })
    expect(screen.getAllByRole('button', { name: '查看材料：较新的材料.txt' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: '查看材料：更早的材料.txt' })).toHaveLength(1)
    expect(screen.getByText('没有更早的材料')).toBeVisible()
    await act(async () => { headPoll.resolve(json({ material_id: 'm-head', ingestion_status: 'ready', ingestion_job_id: 'head-job' })) })
    expect(screen.getByRole('button', { name: '查看材料：更早的材料.txt' })).toBeVisible()
    // The first poll is aborted when the set of watched IDs changes; confirming
    // terminal status of both loaded rows still never revisits or overwrites the page.
    await act(() => vi.advanceTimersByTimeAsync(750))
    expect(observations).toContain('m-tail')
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(screen.getByRole('button', { name: '查看材料：更早的材料.txt' })).toHaveTextContent('已就绪')
    expect(screen.getByRole('button', { name: '查看材料：较新的材料.txt' })).toHaveTextContent('已就绪')
    await act(() => vi.advanceTimersByTimeAsync(2250))
    expect(queries).toEqual([null, headCursor])
  })

  it('continues to wait for a genuine late observation if the added tail is already settled', async () => {
    vi.useFakeTimers()
    const pending = source('t1', 'm-head', old.filename, true)
    const observation = deferred<Response>()
    let signal: AbortSignal | undefined
    server((url, request) => {
      if (url.pathname.endsWith('/ingestion')) {
        signal = request.signal
        return observation.promise
      }
      if (!url.pathname.endsWith('/materials')) return json({})
      return url.searchParams.has('cursor') ? page('t1', [tail], 'end') : page('t1', [pending], headCursor)
    })
    await act(async () => { render(panel()) })
    await act(() => vi.advanceTimersByTimeAsync(750))
    expect(signal?.aborted).toBe(false)
    await act(async () => { loadMore() })
    expect(signal?.aborted).toBe(false)
    await act(async () => { observation.resolve(json({ material_id: 'm-head', ingestion_status: 'ready' })) })
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(screen.getByRole('button', { name: '查看材料：较新的材料.txt' })).toHaveTextContent('已就绪')
    expect(screen.getByRole('button', { name: '查看材料：更早的材料.txt' })).toBeVisible()
  })

  it('merges a late explicit head refresh after concurrent append without replacing the continuation', async () => {
    const newHead = source('t1', 'm-new', '刚上传的新材料.txt')
    const refresh = deferred<Response>()
    const page2 = deferred<Response>()
    const cursors: (string | null)[] = []
    const nextCursor = 'v1.after_tail'
    server((url) => {
      const after = url.searchParams.get('cursor')
      cursors.push(after)
      return after === headCursor ? page2.promise
        : after === nextCursor ? page('t1', [], 'end')
        : cursors.length === 1 ? page('t1', [old], headCursor) : refresh.promise
    })
    const { result } = renderWindow()
    await waitFor(() => expect(result.current.cursor.kind).toBe('next'))
    await act(async () => { void result.current.refreshHead(); void result.current.loadMore() })
    await act(async () => { page2.resolve(page('t1', [tail], nextCursor)) })
    expect(result.current.cursor).toEqual({ kind: 'next', value: nextCursor })
    // The newer first page has pushed the former head outside its window.
    await act(async () => { refresh.resolve(page('t1', [newHead], 'v1.fresh_head')) })
    expect(result.current.materials.map(({ materialId }) => materialId)).toEqual(['m-new', 'm-head', 'm-tail'])
    expect(result.current.cursor).toEqual({ kind: 'next', value: nextCursor })
    await act(async () => { await result.current.loadMore() })
    expect(cursors).toEqual([null, null, headCursor, nextCursor])
    expect(result.current.cursor.kind).toBe('end')
  })

  it('polls loaded pending IDs in bounded rotation without fetching further list pages', async () => {
    vi.useFakeTimers()
    const pending = Array.from({ length: 6 }, (_, index) => source('t1', `m-${index}`, `排队 ${index}.txt`, true))
    const poll: string[] = []
    let listed = 0
    server((url) => {
      if (url.pathname.endsWith('/ingestion')) {
        const id = url.pathname.split('/').at(-2)!
        poll.push(id)
        return json({ material_id: id, ingestion_status: 'queued', ingestion_job_id: null })
      }
      if (!url.pathname.endsWith('/materials')) return json({})
      listed += 1
      return page('t1', pending, headCursor)
    })
    await act(async () => { render(panel()) })
    await act(() => vi.advanceTimersByTimeAsync(750))
    expect(poll).toEqual(['m-0', 'm-1', 'm-2', 'm-3'])
    await act(() => vi.advanceTimersByTimeAsync(750))
    expect(poll).toEqual(['m-0', 'm-1', 'm-2', 'm-3', 'm-4', 'm-5', 'm-0', 'm-1'])
    expect(listed).toBe(1)
  })

  it('discards an ambiguous continuation body and fetches the plain head after backend/proxy fallback', async () => {
    const queries: string[] = []
    const recovered = source('t1', 'm-recovery', '旧接口首页.txt')
    server((url) => {
      if (!url.pathname.endsWith('/materials')) return json({})
      queries.push(url.search)
      if (url.searchParams.has('cursor')) return page('t1', [tail])
      return url.search ? page('t1', [old], headCursor) : page('t1', [recovered])
    })
    render(panel())
    await screen.findByRole('button', { name: '加载更多材料' })
    loadMore()
    expect(await screen.findByRole('button', { name: '查看材料：旧接口首页.txt' })).toBeVisible()
    expect(screen.queryByRole('button', { name: '查看材料：更早的材料.txt' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '加载更多材料' })).not.toBeInTheDocument()
    expect(screen.queryByText('没有更早的材料')).not.toBeInTheDocument()
    expect(queries).toEqual(['?pagination=keyset-v1', '?pagination=keyset-v1&cursor=v1.synthetic_cursor', ''])
  })

  it('drops a late opt-in head refresh after a plain-window fallback', async () => {
    const lateHead = deferred<Response>()
    const recovered = source('t1', 'm-recovery', '恢复旧窗口.txt')
    let headReads = 0
    let signal: AbortSignal | undefined
    server((url, request) => {
      if (!url.search) return page('t1', [recovered])
      if (url.searchParams.has('cursor')) return page('t1', [tail])
      if (++headReads === 1) return page('t1', [old], headCursor)
      signal = request.signal
      return lateHead.promise
    })
    const { result } = renderWindow()
    await waitFor(() => expect(result.current.cursor.kind).toBe('next'))
    await act(async () => { void result.current.refreshHead() })
    expect(signal?.aborted).toBe(false)
    await act(async () => { await result.current.loadMore() })
    expect(signal?.aborted).toBe(true)
    await act(async () => { lateHead.resolve(page('t1', [old], headCursor)) })
    expect(result.current.cursor.kind).toBe('unsupported')
    expect(result.current.materials.map(({ materialId }) => materialId)).toEqual(['m-recovery'])
  })

  it('does not append a repeated cursor, keeps rows, and waits for a user retry', async () => {
    let retries = 0
    server((url) => {
      if (!url.pathname.endsWith('/materials')) return json({})
      if (!url.searchParams.has('cursor')) return page('t1', [old], headCursor)
      retries += 1
      return page('t1', [tail], retries === 1 ? headCursor : 'end')
    })
    render(panel())
    await screen.findByRole('button', { name: '加载更多材料' })
    loadMore()
    expect(await screen.findByRole('alert')).toHaveTextContent('材料分页没有前进')
    expect(screen.queryByRole('button', { name: '查看材料：更早的材料.txt' })).not.toBeInTheDocument()
    expect(retries).toBe(1)
    loadMore()
    expect(await screen.findByText('没有更早的材料')).toBeVisible()
    expect(retries).toBe(2)
  })

  it('aborts an old continuation on task change and drops its late result even if the transport returns it', async () => {
    const continuation = deferred<Response>()
    let signal: AbortSignal | undefined
    server((url, request) => {
      if (url.pathname.endsWith('/t2/materials')) {
        expect(url.searchParams.get('cursor')).toBeNull()
        return page('t2', [source('t2', 'm-new', '任务二.txt')], 'end')
      }
      if (!url.pathname.endsWith('/t1/materials')) return json({})
      if (!url.searchParams.has('cursor')) return page('t1', [old], headCursor)
      signal = request.signal
      return continuation.promise
    })
    const view = render(panel())
    await screen.findByRole('button', { name: '加载更多材料' })
    loadMore()
    await waitFor(() => expect(signal).toBeDefined())
    view.rerender(panel('t2'))
    expect(await screen.findByRole('button', { name: '查看材料：任务二.txt' })).toBeVisible()
    expect(signal?.aborted).toBe(true)
    await act(async () => { continuation.resolve(page('t1', [tail], 'end')) })
    expect(screen.queryByRole('button', { name: '查看材料：较新的材料.txt' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '查看材料：更早的材料.txt' })).not.toBeInTheDocument()
  })

  it.each([true, false])('checks an unlisted historical deep link with no page scan (allowed=%s)', async (allowed) => {
    let detailCalls = 0
    const cursors: (string | null)[] = []
    server((url) => {
      if (url.pathname.endsWith('/materials')) {
        cursors.push(url.searchParams.get('cursor'))
        return page('t1', [old], headCursor)
      }
      if (url.pathname.endsWith('/materials/m-tail')) {
        detailCalls += 1
        expect(url.searchParams.get('parse_id')).toBe('historical-parse')
        if (!allowed) return json({ error: { message: '原文解析版本不存在或无权访问。' } }, undefined, 404)
        return json({
          ...tail, parse_id: 'historical-parse', segments: [{
            segment_id: 'historical-segment', material_id: 'm-tail', parse_id: 'historical-parse',
            ordinal: 0, kind: 'paragraph', text: '准确的历史片段。', locator: { paragraph: 1 },
          }],
        })
      }
      return json({})
    })
    render(<ResearchMaterialsPanel
      presentation="workspace"
      taskId="t1"
      enableMaterialKeyset
      initialMaterialId="m-tail"
      initialParseId="historical-parse"
      initialSegmentId="historical-segment"
    />)
    if (allowed) {
      expect(await screen.findByText('准确的历史片段。')).toBeVisible()
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent('原文解析版本不存在或无权访问。')
      expect(screen.queryByText('准确的历史片段。')).not.toBeInTheDocument()
    }
    expect(detailCalls).toBe(1)
    expect(cursors).toEqual([null])
  })
})

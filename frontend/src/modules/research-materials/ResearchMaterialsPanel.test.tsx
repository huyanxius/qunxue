import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render as testingRender, screen, waitFor, within } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import * as sharedUi from '../../ui'
import { ResearchMaterialsPanel } from './ResearchMaterialsPanel'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const fixtureSession = { user: { userId: 'material-owner' }, sessionId: 'material-session' }

function render(ui: ReactNode) {
  const client = new QueryClient()
  return testingRender(ui, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>
      <PrivateQuerySessionContext.Provider value={fixtureSession}>{children}</PrivateQuerySessionContext.Provider>
    </QueryClientProvider>,
  })
}

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function requestOf(input: RequestInfo | URL, init?: RequestInit): Request {
  return input instanceof Request ? input : new Request(String(input), init)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((nextResolve) => { resolve = nextResolve })
  return { promise, resolve }
}

const material = {
  material_id: 'material-1', task_id: 'task-1', filename: '社区访谈.docx',
  media_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size_bytes: 2048, status: 'ready', version: 1, parse_version: 1,
  segment_count: 3, updated_at: '2026-08-29T00:00:00Z', error_code: null,
}

describe('ResearchMaterialsPanel', () => {
  it('polling waits for its in-flight request before refreshing again', async () => {
    vi.useFakeTimers()
    const pending = { ...material, status: 'processing', ingestion_status: 'queued', segment_count: 0 }
    const poll = deferred<Response>()
    const requests: Request[] = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      if (!new URL(request.url).pathname.endsWith('/materials')) {
        return Promise.resolve(response({ annotations: [], codes: [], memos: [] }))
      }
      requests.push(request)
      if (requests.length === 2) return poll.promise
      return Promise.resolve(response({ task_id: 'task-1', items: [requests.length === 1 ? pending : material] }))
    }))

    await act(async () => { render(<ResearchMaterialsPanel taskId="task-1" presentation="workspace" />) })
    expect(screen.getByText('等待解析')).toBeVisible()
    await act(() => vi.advanceTimersByTimeAsync(750))
    expect(requests).toHaveLength(2)

    await act(() => vi.advanceTimersByTimeAsync(2250))
    expect(requests).toHaveLength(2)
    expect(screen.getByText('等待解析')).toBeVisible()

    await act(async () => { poll.resolve(response({ task_id: 'task-1', items: [pending] })) })
    await act(() => vi.advanceTimersByTimeAsync(750))
    expect(requests).toHaveLength(3)
    // TanStack publishes the completed row snapshot on its zero-delay scheduler.
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(screen.getByText('3 个可定位片段')).toBeVisible()
    await act(() => vi.advanceTimersByTimeAsync(2250))
    expect(requests).toHaveLength(3)
  })

  it.each(['switching tasks', 'leaving the panel'])('polling cancels the old request when %s', async (action) => {
    vi.useFakeTimers()
    const poll = deferred<Response>()
    const requests: Request[] = []
    const nextMaterial = { ...material, task_id: 'task-2', material_id: 'material-2', filename: '另一研究.docx' }
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const path = new URL(request.url).pathname
      if (path === '/api/research-tasks/task-1/materials') {
        requests.push(request)
        if (requests.length > 1) return poll.promise
        return Promise.resolve(response({ task_id: 'task-1', items: [{
          ...material, status: 'processing', ingestion_status: 'queued', segment_count: 0,
        }] }))
      }
      if (path === '/api/research-tasks/task-2/materials') {
        return Promise.resolve(response({ task_id: 'task-2', items: [nextMaterial] }))
      }
      return Promise.resolve(response({ annotations: [], codes: [], memos: [] }))
    }))
    function Workspace() {
      const [taskId, setTaskId] = useState<string | null>('task-1')
      return <>
        <button onClick={() => setTaskId(action === 'switching tasks' ? 'task-2' : null)}>切换或离开研究</button>
        <button onClick={() => setTaskId('task-2')}>打开另一研究</button>
        {taskId && <ResearchMaterialsPanel taskId={taskId} presentation="workspace" />}
      </>
    }

    await act(async () => { render(<Workspace />) })
    expect(screen.getByText('等待解析')).toBeVisible()
    await act(() => vi.advanceTimersByTimeAsync(750))
    expect(requests).toHaveLength(2)
    const signal = requests[1].signal
    expect(signal.aborted).toBe(false)

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '切换或离开研究' })) })
    const cancelledOnLeave = signal.aborted
    if (action === 'leaving the panel') {
      expect(screen.queryByRole('region', { name: '研究材料' })).not.toBeInTheDocument()
    }
    await act(() => vi.advanceTimersByTimeAsync(2250))
    expect(requests).toHaveLength(2)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开另一研究' })) })
    expect(screen.getByRole('button', { name: '查看材料：另一研究.docx' })).toBeVisible()

    // The transport deliberately completes after cancellation to exercise the stale-response guard.
    await act(async () => { poll.resolve(response({ task_id: 'task-1', items: [material] })) })
    await act(() => vi.advanceTimersByTimeAsync(2250))
    expect(requests).toHaveLength(2)
    expect(screen.getByRole('button', { name: '查看材料：另一研究.docx' })).toBeVisible()
    expect(screen.queryByRole('button', { name: '查看材料：社区访谈.docx' })).not.toBeInTheDocument()
    expect(cancelledOnLeave).toBe(true)
  })

  it('keeps a queued material visible through a failed refresh and shows it when parsing completes', async () => {
    vi.useFakeTimers()
    const list = vi.fn()
      .mockResolvedValueOnce(response({ task_id: 'task-1', items: [{
        ...material, status: 'processing', ingestion_status: 'queued', segment_count: 0,
      }] }))
      .mockResolvedValueOnce(response({}, 503))
      .mockResolvedValue(response({ task_id: 'task-1', items: [material] }))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/materials')) return list()
      return response({ annotations: [], codes: [], memos: [] })
    }))

    await act(async () => { render(<ResearchMaterialsPanel taskId="task-1" presentation="workspace" />) })
    expect(screen.getByText('等待解析')).toBeVisible()

    await act(() => vi.advanceTimersByTimeAsync(750))
    expect(screen.getByRole('button', { name: '查看材料：社区访谈.docx' })).toBeVisible()
    expect(screen.getByText('等待解析')).toBeVisible()

    await act(() => vi.advanceTimersByTimeAsync(750))
    // TanStack publishes the completed row snapshot on its zero-delay scheduler.
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(screen.getByText('3 个可定位片段')).toBeVisible()
  })

  describe('material text search ownership', () => {
    const oldQuery = '蓝鲸晨钟'
    const newQuery = '雪豹晚铃'

    function reply(query: string, title: string | null, taskId = 'task-1') {
      const items = title ? [{
        material_id: 'material-1', parse_id: 'parse-1', segment_id: 'segment-2',
        title, material_kind: 'interview_transcript', material_format: 'docx',
        excerpt: query + '：访谈原文', locator: { paragraph: 2 }, score: 0.8,
      }] : []
      return response({ task_id: taskId, query, total: items.length, items })
    }

    async function setupSearch(handle: (req: Request) => Promise<Response>) {
      vi.useFakeTimers()
      const searches: Request[] = []
      vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const req = requestOf(input, init)
        const url = new URL(req.url)
        const taskId = url.pathname.split('/')[3]
        if (url.pathname.endsWith('/materials/search')) {
          searches.push(req)
          return handle(req)
        }
        if (url.pathname.endsWith('/materials')) {
          return Promise.resolve(response({ task_id: taskId, items: [{ ...material, task_id: taskId }] }))
        }
        return Promise.resolve(response({ annotations: [], codes: [], memos: [] }))
      }))
      let mounted!: ReturnType<typeof render>
      await act(async () => { mounted = render(<ResearchMaterialsPanel taskId="task-1" />) })
      const search = () => screen.getByRole('searchbox', { name: '检索全部材料' })
      const enter = (value: string) => fireEvent.change(search(), { target: { value } })
      return { searches, search, enter, mounted }
    }

    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    const results = () => screen.queryAllByRole('button', { name: /打开检索结果/ })
    const empty = () => screen.queryByText('没有找到匹配原文')
    const pending = () => screen.queryByText('正在检索', { selector: '[role="status"]' })

    it('only offers current matches after the existing debounce; never shows an unsearched term as empty', async () => {
      const next = deferred<Response>()
      const { enter, search, searches } = await setupSearch((req) => (
        new URL(req.url).searchParams.get('q') === oldQuery
          ? Promise.resolve(reply(oldQuery, '甲.txt'))
          : next.promise
      ))
      search().focus()
      enter(oldQuery)
      expect(empty()).not.toBeInTheDocument()
      expect(pending()).toBeVisible()
      expect(searches).toHaveLength(0)
      await advance(200)
      expect(results()).toHaveLength(1)
      expect(results()[0]).toHaveAccessibleName(/甲\.txt/)

      enter(newQuery)
      expect(results()).toHaveLength(0)
      expect(empty()).not.toBeInTheDocument()
      expect(pending()).toBeVisible()
      expect(search()).toHaveFocus()
      await advance(199)
      expect(searches).toHaveLength(1)
      await advance(1)
      expect(searches).toHaveLength(2)
      expect(new URL(searches[1].url).search).toBe('?q=' + encodeURIComponent(newQuery) + '&limit=50&offset=0')
      expect(pending()).toBeVisible()
      expect(empty()).not.toBeInTheDocument()
      await act(async () => { next.resolve(reply(newQuery, null)) })
      expect(pending()).not.toBeInTheDocument()
      expect(empty()).toBeVisible()
      expect(search()).toHaveFocus()
    })

    it('discards only the old error immediately and admits the real current error', async () => {
      const { enter, searches } = await setupSearch(() => Promise.resolve(response({ detail: '检索服务暂时不可用' }, 503)))
      enter(oldQuery)
      await advance(200)
      expect(screen.getByRole('alert')).toHaveTextContent('检索服务暂时不可用')
      enter(newQuery)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(pending()).toBeVisible()
      await advance(200)
      expect(screen.getByRole('alert')).toHaveTextContent('检索服务暂时不可用')
      enter('  ')
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(pending()).not.toBeInTheDocument()
      expect(empty()).not.toBeInTheDocument()
      await advance(201)
      expect(searches).toHaveLength(2)
    })

    it('keeps whitespace edits in one search but waits again after leaving and returning to the same term', async () => {
      const { enter, searches } = await setupSearch(() => Promise.resolve(reply(oldQuery, '甲.txt')))
      enter(oldQuery)
      await advance(200)
      expect(results()).toHaveLength(1)
      enter('  ' + oldQuery + ' ')
      expect(results()).toHaveLength(1)
      await advance(250)
      expect(searches).toHaveLength(1)

      enter(newQuery)
      enter(oldQuery)
      expect(pending()).toBeVisible()
      expect(results()).toHaveLength(0)
      await advance(200)
      expect(results()).toHaveLength(1)
      expect(searches.map((req) => new URL(req.url).searchParams.get('q'))).toEqual([oldQuery, oldQuery])
    })

    it('cannot activate a browsing row during search; clearing restores the same list', async () => {
      const { enter, mounted, search, searches } = await setupSearch(() => Promise.resolve(reply(oldQuery, '甲.txt')))
      const browseList = () => mounted.container.querySelector('.qx-library__list')
      const label = { name: '查看材料：社区访谈.docx' }
      expect(screen.getByRole('button', label)).toBeVisible()
      expect(browseList()).toBeInTheDocument()
      search().focus()

      enter(oldQuery)
      expect(browseList()).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { ...label, hidden: true })).not.toBeInTheDocument()
      expect(search()).toHaveFocus()
      await advance(200)
      expect(results()).toHaveLength(1)
      expect(browseList()).not.toBeInTheDocument()

      enter('   ')
      expect(browseList()).toBeInTheDocument()
      expect(screen.getByRole('button', label)).toBeVisible()
      expect(results()).toHaveLength(0)
      expect(search()).toHaveFocus()
      await advance(201)
      expect(searches).toHaveLength(1)
    })

    it('continues to abort a dispatched read and ignores a late response even when it completes', async () => {
      const first = deferred<Response>()
      const { enter, searches } = await setupSearch((req) => (
        new URL(req.url).searchParams.get('q') === oldQuery
          ? first.promise
          : Promise.resolve(reply(newQuery, '乙.txt'))
      ))
      enter(oldQuery)
      await advance(200)
      const stale = searches[0]
      const abort = vi.fn()
      stale.signal.addEventListener('abort', abort)
      enter(newQuery)
      expect(stale.signal.aborted).toBe(true)
      await advance(200)
      expect(results()[0]).toHaveAccessibleName(/乙\.txt/)
      await act(async () => { first.resolve(reply(oldQuery, '甲.txt')) })
      expect(abort).toHaveBeenCalledTimes(1)
      expect(results()).toHaveLength(1)
      expect(results()[0]).toHaveAccessibleName(/乙\.txt/)
    })

    it('does not transfer a pending search or results to another project in the same session', async () => {
      const previous = deferred<Response>()
      const { enter, search, mounted, searches } = await setupSearch((req) => (
        new URL(req.url).pathname.includes('/task-1/')
          ? previous.promise
          : Promise.resolve(reply(oldQuery, '另一个项目.txt', 'task-2'))
      ))
      enter(oldQuery)
      await advance(200)
      await act(async () => { mounted.rerender(<ResearchMaterialsPanel taskId="task-2" />) })
      expect(search()).toHaveValue('')
      expect(searches[0].signal.aborted).toBe(true)
      enter(oldQuery)
      await advance(200)
      await act(async () => { previous.resolve(reply(oldQuery, '甲.txt')) })
      expect(results()).toHaveLength(1)
      expect(results()[0]).toHaveAccessibleName(/另一个项目\.txt/)
      expect(searches.map((req) => new URL(req.url).pathname)).toEqual([
        '/api/research-tasks/task-1/materials/search',
        '/api/research-tasks/task-2/materials/search',
      ])
    })
  })

  it('searches across ready materials and opens the exact matching segment', async () => {
    const segment = {
      segment_id: 'segment-2', material_id: 'material-1', parse_id: 'parse-1', ordinal: 1,
      kind: 'paragraph', text: '照护安排发生了变化。', locator: { page: 3, paragraph: 2 },
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(requestOf(input, init).url)
      if (url.pathname.endsWith('/materials/search')) return response({
        task_id: 'task-1', query: '照护安排', total: 1, items: [{
          material_id: 'material-1', parse_id: 'parse-1', segment_id: 'segment-2',
          title: '社区访谈.docx', material_kind: 'interview_transcript', material_format: 'docx',
          excerpt: '照护安排发生了变化。', locator: { page: 3, paragraph: 2 }, score: 0.8,
        }],
      })
      if (url.pathname.endsWith('/materials/material-1')) {
        return response({ ...material, segments: [segment] })
      }
      return response({ task_id: 'task-1', items: [material] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<ResearchMaterialsPanel taskId="task-1" presentation="workspace" />)
    const workspace = await screen.findByRole('region', { name: '研究材料' })
    const search = await within(workspace).findByRole('searchbox', { name: '检索全部材料' })
    fireEvent.change(search, {
      target: { value: '照护安排' },
    })

    const hit = await within(workspace).findByRole('button', { name: /打开检索结果.*社区访谈/ })
    expect(hit).toHaveTextContent('第 3 页')
    fireEvent.click(hit)

    const reader = await within(workspace).findByRole('region', { name: '材料阅读台' })
    expect(within(reader).getByText('照护安排发生了变化。')).toBeVisible()
  })

  it('opens a cross-material search hit on its page in a long document', async () => {
    const segments = Array.from({ length: 30 }, (_, index) => ({
      segment_id: `segment-${index + 1}`,
      material_id: 'material-1',
      parse_id: 'parse-1',
      ordinal: index,
      kind: 'paragraph',
      text: index === 25 ? '第 26 段：目标照护记录。' : `第 ${index + 1} 段：其他记录。`,
      locator: { paragraph: index + 1 },
    }))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/materials/search')) return response({
        task_id: 'task-1', query: '目标照护', total: 1, items: [{
          material_id: 'material-1', parse_id: 'parse-1', segment_id: 'segment-26',
          title: '社区访谈.docx', material_kind: 'interview_transcript', material_format: 'docx',
          excerpt: '第 26 段：目标照护记录。', locator: { paragraph: 26 }, score: 0.8,
        }],
      })
      if (path.endsWith('/materials/material-1')) return response({
        ...material,
        segment_count: segments.length,
        segments,
      })
      return response({ task_id: 'task-1', items: [material] })
    }))

    render(<ResearchMaterialsPanel taskId="task-1" presentation="workspace" />)
    const workspace = await screen.findByRole('region', { name: '研究材料' })
    const search = await within(workspace).findByRole('searchbox', { name: '检索全部材料' })
    fireEvent.change(search, {
      target: { value: '目标照护' },
    })
    fireEvent.click(await within(workspace).findByRole('button', { name: /打开检索结果.*社区访谈/ }))

    const reader = await within(workspace).findByRole('region', { name: '文档阅读器' })
    expect(await within(reader).findByText('第 26 段：目标照护记录。')).toBeVisible()
    expect(within(reader).getByText('第 2 / 2 页')).toBeVisible()
  })

  it('paginates long source text and exposes document search instead of rendering every segment at once', async () => {
    const segments = Array.from({ length: 42 }, (_, index) => ({
      segment_id: `segment-${index + 1}`,
      material_id: 'material-1',
      parse_id: 'parse-1',
      ordinal: index,
      kind: index === 0 ? 'heading' : 'paragraph',
      text: index === 0 ? '一、家庭照护的重新分配' : `第 ${index + 1} 段：研究材料中的连续原文。`,
      locator: { paragraph: index + 1, section_path: index === 0 ? ['一、家庭照护的重新分配'] : [] },
    }))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/materials/material-1')) return response({ ...material, segment_count: segments.length, segments })
      return response({ task_id: 'task-1', items: [material] })
    }))

    render(<ResearchMaterialsPanel taskId="task-1" onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    fireEvent.click(within(dialog).getByRole('button', { name: '查看材料：社区访谈.docx' }))

    const desk = await within(dialog).findByRole('region', { name: '材料阅读台' })
    const reader = within(desk).getByRole('region', { name: '文档阅读器' })
    fireEvent.click(within(desk).getByRole('button', { name: '在材料中查找' }))
    expect(await within(desk).findByRole('searchbox', { name: '在材料中查找' })).toBeVisible()
    expect(within(desk).getByRole('navigation', { name: '章节导航' })).toBeVisible()
    expect(within(reader).getByText('第 2 段：研究材料中的连续原文。')).toBeVisible()
    expect(within(reader).queryByText('第 42 段：研究材料中的连续原文。')).not.toBeInTheDocument()
    expect(within(reader).getByRole('button', { name: '下一页' })).toBeVisible()
  })

  it('treats missing analysis collections as empty while opening a material', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/analysis')) return response({ task_id: 'task-1' })
      if (path.endsWith('/materials/material-1')) {
        return response({
          ...material,
          segments: [{
            segment_id: 'segment-1',
            material_id: 'material-1',
            parse_id: 'parse-1',
            ordinal: 0,
            kind: 'paragraph',
            text: '可继续阅读的材料正文。',
            locator: { paragraph: 1 },
          }],
        })
      }
      return response({ task_id: 'task-1', items: [material] })
    }))

    render(
      <ResearchMaterialsPanel
        taskId="task-1"
        initialMaterialId="material-1"
        onClose={() => undefined}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    expect(await within(dialog).findByText('可继续阅读的材料正文。')).toBeVisible()
  })

  it('renders as a persistent workspace without modal semantics', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ task_id: 'task-1', items: [] })))

    render(<ResearchMaterialsPanel taskId="task-1" presentation="workspace" />)

    const workspace = await screen.findByRole('region', { name: '研究材料' })
    expect(workspace).toBeVisible()
    expect(screen.queryByRole('dialog', { name: '研究材料' })).not.toBeInTheDocument()
    expect(within(workspace).queryByRole('button', { name: '关闭研究材料' })).not.toBeInTheDocument()
    expect(within(workspace).getByRole('button', { name: '选择文件' })).toBeVisible()
  })

  it('opens the reading desk on the exact source location carried by the workspace route', async () => {
    const onWorkspaceLocationChange = vi.fn()
    const segment = {
      segment_id: 'segment-1', material_id: 'material-1', parse_id: 'parse-1', ordinal: 0,
      kind: 'paragraph', text: '受访者描述了工作时间的变化。', locator: { page: 4, paragraph: 12 },
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/materials/material-1/segments/segment-1')) return response(segment)
      if (path.endsWith('/materials/material-1')) return response({ ...material, segments: [segment] })
      return response({ task_id: 'task-1', items: [material] })
    }))

    render(
      <ResearchMaterialsPanel
        taskId="task-1"
        presentation="workspace"
        initialMaterialId="material-1"
        initialParseId="parse-1"
        initialSegmentId="segment-1"
        onWorkspaceLocationChange={onWorkspaceLocationChange}
      />,
    )

    const workspace = await screen.findByRole('region', { name: '研究材料' })
    const reader = await within(workspace).findByRole('region', { name: '材料阅读台' })
    expect(within(reader).queryByRole('heading', { name: '社区访谈.docx' })).not.toBeInTheDocument()
    expect(within(reader).getByRole('button', { name: '在材料中查找' })).toBeVisible()
    expect(within(reader).getByText('受访者描述了工作时间的变化。')).toBeVisible()
    await waitFor(() => expect(onWorkspaceLocationChange).toHaveBeenLastCalledWith({
      materialId: 'material-1',
      parseId: 'parse-1',
      segmentId: 'segment-1',
    }))
  })

  it('does not publish a location before the material named by the route has loaded', async () => {
    const onWorkspaceLocationChange = vi.fn()
    let releaseDetail: (() => void) | null = null
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/materials/material-1')) {
        await new Promise<void>((resolve) => { releaseDetail = resolve })
        return response({ ...material, segments: [] })
      }
      return response({ task_id: 'task-1', items: [material] })
    }))

    render(
      <ResearchMaterialsPanel
        taskId="task-1"
        presentation="workspace"
        initialMaterialId="material-1"
        onWorkspaceLocationChange={onWorkspaceLocationChange}
      />,
    )

    await screen.findByRole('region', { name: '研究材料' })
    // 路由指名了一份材料，它还没读回来之前不能先报一个 materialId: null 的位置——
    // 那会把地址栏改回材料库，等详情到了又跳回来，看起来像界面自己在乱跳。
    expect(onWorkspaceLocationChange).not.toHaveBeenCalledWith(expect.objectContaining({ materialId: null }))
    releaseDetail?.()
    await waitFor(() => expect(onWorkspaceLocationChange).toHaveBeenLastCalledWith({
      materialId: 'material-1',
      parseId: null,
      segmentId: null,
    }))
  })

  it('opens media materials in the transcript timeline instead of the document reader', async () => {
    const onWorkspaceLocationChange = vi.fn()
    const mediaMaterial = {
      ...material,
      material_id: 'media-1',
      filename: '社区访谈.wav',
      media_type: 'audio/wav',
      status: 'uploaded',
      parse_version: null,
      segment_count: 0,
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/materials/media-1/transcription')) {
        return response({
          material_id: 'media-1', status: 'ready', automatic_available: false,
          automatic_provider: null, error_code: null,
          current_version: {
            version_id: 'parse-media-1', material_id: 'media-1', version: 1,
            source: 'imported', provider: null, created_from_version_id: null,
            created_at: '2026-09-01T00:00:00Z', is_current: true,
            segments: [{ segment_id: 'media-segment-1', ordinal: 0, speaker: '主持人', start_ms: 1250, end_ms: 3800, text: '请介绍一下。' }],
          },
          versions: [{
            version_id: 'parse-media-1', material_id: 'media-1', version: 1,
            source: 'imported', provider: null, created_from_version_id: null,
            created_at: '2026-09-01T00:00:00Z', is_current: true,
            segments: [{ segment_id: 'media-segment-1', ordinal: 0, speaker: '主持人', start_ms: 1250, end_ms: 3800, text: '请介绍一下。' }],
          }],
        })
      }
      if (path.endsWith('/materials/media-1')) return response({ ...mediaMaterial, segments: [] })
      return response({ task_id: 'task-1', items: [mediaMaterial] })
    }))

    render(<ResearchMaterialsPanel taskId="task-1" onClose={() => undefined} onWorkspaceLocationChange={onWorkspaceLocationChange} />)
    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    fireEvent.click(within(dialog).getByRole('button', { name: '查看材料：社区访谈.wav' }))

    expect(await within(dialog).findByRole('region', { name: '媒体转录时间轴' })).toBeVisible()
    expect(within(dialog).queryByRole('region', { name: '文档阅读器' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '材料档案' })).not.toHaveTextContent('档案')
    fireEvent.click(await within(dialog).findByRole('button', { name: /00:01\.250.*主持人/ }))
    await waitFor(() => expect(onWorkspaceLocationChange).toHaveBeenLastCalledWith({
      materialId: 'media-1', parseId: 'parse-media-1', segmentId: 'media-segment-1',
    }))
  })

  it('keeps a completed media transcript stable when its version is reflected in the route', async () => {
    const mediaMaterial = {
      ...material,
      material_id: 'media-route',
      filename: '社区访谈.wav',
      media_type: 'audio/wav',
      status: 'ready',
      parse_version: 1,
      segment_count: 1,
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/materials/media-route/transcription')) {
        return response({
          material_id: 'media-route', status: 'ready', automatic_available: true,
          automatic_provider: 'dashscope:filetrans', error_code: null,
          current_version: {
            version_id: 'parse-route', material_id: 'media-route', version: 1,
            source: 'automatic', provider: 'dashscope:filetrans', created_from_version_id: null,
            created_at: '2026-09-03T00:22:49+08:00', is_current: true,
            segments: [{ segment_id: 'media-segment', ordinal: 0, speaker: '受访者', start_ms: 0, end_ms: 3000, text: '转录内容已经生成。' }],
          },
          versions: [{
            version_id: 'parse-route', material_id: 'media-route', version: 1,
            source: 'automatic', provider: 'dashscope:filetrans', created_from_version_id: null,
            created_at: '2026-09-03T00:22:49+08:00', is_current: true,
            segments: [{ segment_id: 'media-segment', ordinal: 0, speaker: '受访者', start_ms: 0, end_ms: 3000, text: '转录内容已经生成。' }],
          }],
        })
      }
      if (path.endsWith('/materials/media-route')) return response({ ...mediaMaterial, segments: [] })
      return response({ task_id: 'task-1', items: [mediaMaterial] })
    })
    vi.stubGlobal('fetch', fetchMock)

    function RoutedPanel() {
      const [parseId, setParseId] = useState<string | null>(null)
      return <ResearchMaterialsPanel
        taskId="task-1"
        presentation="workspace"
        initialMaterialId="media-route"
        initialParseId={parseId}
        onWorkspaceLocationChange={({ parseId: nextParseId }) => setParseId(nextParseId)}
      />
    }

    render(<RoutedPanel />)

    expect(await screen.findByText('转录内容已经生成。')).toBeVisible()
    await new Promise((resolve) => window.setTimeout(resolve, 100))
    const transcriptionRequests = fetchMock.mock.calls.filter(([input, init]) => (
      new URL(requestOf(input, init).url).pathname.endsWith('/materials/media-route/transcription')
    ))
    expect(transcriptionRequests).toHaveLength(1)
    expect(screen.queryByText('正在加载转录时间轴……')).not.toBeInTheDocument()
  })

  it('shows persisted materials and opens an exact source locator in the detail view', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/materials/material-1')) return response({ ...material, segments: [{ segment_id: 'segment-1', material_id: 'material-1', parse_id: 'parse-1', ordinal: 0, kind: 'paragraph', text: '受访者描述了工作时间的变化。', locator: { page: 4, paragraph: 12 } }] })
      return response({ task_id: 'task-1', items: [material] })
    }))

    render(<ResearchMaterialsPanel taskId="task-1" onClose={() => undefined} />)

    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    expect(within(dialog).getByText('社区访谈.docx')).toBeVisible()
    fireEvent.click(within(dialog).getByRole('button', { name: '查看材料：社区访谈.docx' }))
    expect(await within(dialog).findByText('受访者描述了工作时间的变化。')).toBeVisible()
    expect(within(dialog).getByText('第 4 页 · 第 12 段')).toBeVisible()
  })

  it('opens one inline annotation draft from an exact single-segment text selection', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/materials/material-1')) {
        return response({
          ...material,
          segments: [{
            segment_id: 'segment-1', material_id: 'material-1', parse_id: 'parse-1', ordinal: 0,
            kind: 'paragraph', text: '甲😀乙丙', locator: { page: 4, paragraph: 12 },
          }],
        })
      }
      return response({ task_id: 'task-1', items: [material] })
    }))

    render(<ResearchMaterialsPanel taskId="task-1" onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    fireEvent.click(within(dialog).getByRole('button', { name: '查看材料：社区访谈.docx' }))
    const source = await within(dialog).findByText('甲😀乙丙')
    const text = source.firstChild as Text
    const range = document.createRange()
    range.setStart(text, 1)
    range.setEnd(text, 4)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    fireEvent.mouseUp(source)

    const draft = await within(dialog).findByRole('region', { name: '片段标记' })
    expect(within(draft).getByText('😀乙')).toBeVisible()
    expect(within(draft).getByRole('textbox', { name: '材料描述' })).toBeVisible()
    expect(within(draft).getByRole('textbox', { name: '研究者反思' })).toBeVisible()
    expect(within(draft).getByRole('textbox', { name: '案例' })).toBeVisible()
    expect(within(draft).getByRole('textbox', { name: '时间' })).toBeVisible()
  })

  it('drops a previous annotation draft when the next selection crosses source segments', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/materials/material-1')) {
        return response({
          ...material,
          segments: [
            { segment_id: 'segment-1', material_id: 'material-1', parse_id: 'parse-1', ordinal: 0, kind: 'paragraph', text: '第一个原文片段', locator: { paragraph: 1 } },
            { segment_id: 'segment-2', material_id: 'material-1', parse_id: 'parse-1', ordinal: 1, kind: 'paragraph', text: '第二个原文片段', locator: { paragraph: 2 } },
          ],
        })
      }
      return response({ task_id: 'task-1', items: [material] })
    }))

    render(<ResearchMaterialsPanel taskId="task-1" onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    fireEvent.click(within(dialog).getByRole('button', { name: '查看材料：社区访谈.docx' }))
    const first = await within(dialog).findByText('第一个原文片段')
    const second = within(dialog).getByText('第二个原文片段')
    const firstRange = document.createRange()
    firstRange.setStart(first.firstChild as Text, 0)
    firstRange.setEnd(first.firstChild as Text, 3)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(firstRange)
    fireEvent.mouseUp(first)
    expect(await within(dialog).findByRole('region', { name: '片段标记' })).toBeVisible()

    const crossRange = document.createRange()
    crossRange.setStart(first.firstChild as Text, 2)
    crossRange.setEnd(second.firstChild as Text, 2)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(crossRange)
    fireEvent.mouseUp(first)

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('一次只能选择一个原文片段')
    expect(within(dialog).queryByRole('region', { name: '片段标记' })).not.toBeInTheDocument()
  })

  it('saves the exact selection with separate description, reflection, case, and time fields', async () => {
    const segment = {
      segment_id: 'segment-1', material_id: 'material-1', parse_id: 'parse-1', ordinal: 0,
      kind: 'paragraph', text: '甲😀乙丙', locator: { page: 4, paragraph: 12 },
    }
    const created = {
      annotation_id: 'annotation-1', task_id: 'task-1', material_id: 'material-1', parse_id: 'parse-1', segment_id: 'segment-1',
      segment_content_hash: 'a'.repeat(64), quote: '😀乙', quote_hash: 'b'.repeat(64), quote_start: 1, quote_end: 3,
      locator: { page: 4, section_path: [], paragraph: 12, line_start: null, line_end: null, char_start: null, char_end: null, block_index: null, block_id: null },
      annotation_kind: 'descriptive', case_label: '家庭 A', observed_at: '迁移后', note: '照护责任发生转移',
      reflection: '我需要检查自己的先验假设', created_at: '2026-08-30T00:00:00Z',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const path = new URL(request.url).pathname
      if (path.endsWith('/analysis/annotations') && request.method === 'POST') return response(created, 201)
      if (path.endsWith('/analysis')) return response({ task_id: 'task-1', annotations: [], codes: [], memos: [], comparisons: [] })
      if (path.endsWith('/materials/material-1')) return response({ ...material, segments: [segment] })
      return response({ task_id: 'task-1', items: [material] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<ResearchMaterialsPanel taskId="task-1" onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    fireEvent.click(within(dialog).getByRole('button', { name: '查看材料：社区访谈.docx' }))
    const source = await within(dialog).findByText('甲😀乙丙')
    const range = document.createRange()
    range.setStart(source.firstChild as Text, 1)
    range.setEnd(source.firstChild as Text, 4)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    fireEvent.mouseUp(source)
    const draft = await within(dialog).findByRole('region', { name: '片段标记' })
    fireEvent.change(within(draft).getByRole('textbox', { name: '材料描述' }), { target: { value: '照护责任发生转移' } })
    fireEvent.change(within(draft).getByRole('textbox', { name: '研究者反思' }), { target: { value: '我需要检查自己的先验假设' } })
    fireEvent.change(within(draft).getByRole('textbox', { name: '案例' }), { target: { value: '家庭 A' } })
    fireEvent.change(within(draft).getByRole('textbox', { name: '时间' }), { target: { value: '迁移后' } })
    fireEvent.click(within(draft).getByRole('button', { name: '保存片段标记' }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) => {
      const request = requestOf(input, init)
      return request.method === 'POST' && new URL(request.url).pathname.endsWith('/analysis/annotations')
    })).toBe(true))
    const saveCall = fetchMock.mock.calls.find(([input, init]) => {
      const request = requestOf(input, init)
      return request.method === 'POST' && new URL(request.url).pathname.endsWith('/analysis/annotations')
    })
    expect(await requestOf(...saveCall!).json()).toEqual({
      material_id: 'material-1', parse_id: 'parse-1', segment_id: 'segment-1', quote_start: 1, quote_end: 3,
      annotation_kind: 'descriptive', note: '照护责任发生转移', reflection: '我需要检查自己的先验假设',
      case_label: '家庭 A', observed_at: '迁移后',
    })
    expect(await within(dialog).findByText('片段标记已保存。')).toBeVisible()
  })

  it('stays in the library after upload and carries the fetched source segments into the new row', async () => {
    const uploaded = {
      ...material,
      material_id: 'uploaded-material',
      filename: '观察记录.txt',
      media_type: 'text/plain',
      material_kind: 'observation_record',
    }
    const segment = {
      segment_id: 'uploaded-segment',
      material_id: 'uploaded-material',
      parse_id: 'parse-uploaded',
      ordinal: 0,
      kind: 'paragraph',
      text: '志愿者先听取居民的叙述，再调整服务安排。',
      locator: { line_start: 3, line_end: 4 },
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const path = new URL(request.url).pathname
      if (request.method === 'POST' && path.endsWith('/materials')) return response(uploaded)
      if (path.endsWith('/materials/uploaded-material')) return response({ ...uploaded, segments: [segment] })
      return response({ task_id: 'task-1', items: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<ResearchMaterialsPanel taskId="task-1" onClose={() => undefined} />)

    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    const input = within(dialog).getByLabelText('选择研究材料文件') as HTMLInputElement
    fireEvent.change(input, {
      target: { files: [new File(['观察记录'], '观察记录.txt', { type: 'text/plain' })] },
    })

    // 上传是材料库这一层的动作，加完仍然停在库里；补详情是为了这一行立刻说得清自己有多少
    // 可引用位置，而不是把人推进一份可能还在解析的文档。
    expect(await within(dialog).findByRole('button', { name: '查看材料：观察记录.txt' })).toBeVisible()
    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) => {
      const request = requestOf(input, init)
      return request.method === 'GET' && new URL(request.url).pathname.endsWith('/materials/uploaded-material')
    })).toBe(true))
    fireEvent.click(within(dialog).getByRole('button', { name: '查看材料：观察记录.txt' }))
    expect(await within(dialog).findByText('志愿者先听取居民的叙述，再调整服务安排。')).toBeVisible()
  })

  it('keeps an uploaded material when the initial list response arrives late', async () => {
    const uploaded = {
      ...material,
      material_id: 'uploaded-material',
      filename: '观察记录.txt',
      media_type: 'text/plain',
      material_kind: 'observation_record',
    }
    const listResponse = deferred<Response>()
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const path = new URL(request.url).pathname
      if (request.method === 'POST' && path.endsWith('/materials')) return Promise.resolve(response(uploaded))
      if (path.endsWith('/materials/uploaded-material')) return Promise.resolve(response(uploaded))
      if (path.endsWith('/materials')) return listResponse.promise
      return Promise.resolve(response({}, 404))
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<ResearchMaterialsPanel taskId="task-1" onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    const input = within(dialog).getByLabelText('选择研究材料文件') as HTMLInputElement
    fireEvent.change(input, {
      target: { files: [new File(['观察记录'], '观察记录.txt', { type: 'text/plain' })] },
    })

    expect(await within(dialog).findByRole('button', { name: '查看材料：观察记录.txt' })).toBeVisible()
    listResponse.resolve(response({ task_id: 'task-1', items: [] }))

    await waitFor(() => expect(within(dialog).getByRole('button', { name: /查看材料：观察记录\.txt/ })).toBeVisible())
  })

  it('does not let a slower previous material detail replace the current selection', async () => {
    const first = { ...material, material_id: 'material-first', filename: '第一份访谈.txt', media_type: 'text/plain' }
    const second = { ...material, material_id: 'material-second', filename: '第二份访谈.txt', media_type: 'text/plain' }
    const firstDetail = deferred<Response>()
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const path = new URL(request.url).pathname
      if (path.endsWith('/materials/material-first')) return firstDetail.promise
      if (path.endsWith('/materials/material-second')) {
        return Promise.resolve(response({
          ...second,
          segments: [{ segment_id: 'second-segment', material_id: 'material-second', parse_id: 'parse-2', ordinal: 0, kind: 'paragraph', text: '第二份材料的原文。', locator: { line_start: 2, line_end: 2 } }],
        }))
      }
      return Promise.resolve(response({ task_id: 'task-1', items: [first, second] }))
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<ResearchMaterialsPanel taskId="task-1" onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    await within(dialog).findByText('第一份访谈.txt')
    fireEvent.click(within(dialog).getByRole('button', { name: '查看材料：第一份访谈.txt' }))
    fireEvent.click(await within(dialog).findByRole('button', { name: '材料库' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '查看材料：第二份访谈.txt' }))

    expect(await within(dialog).findByText('第二份材料的原文。')).toBeVisible()
    firstDetail.resolve(response({
      ...first,
      segments: [{ segment_id: 'first-segment', material_id: 'material-first', parse_id: 'parse-1', ordinal: 0, kind: 'paragraph', text: '第一份材料的原文。', locator: { line_start: 1, line_end: 1 } }],
    }))

    await waitFor(() => {
      expect(within(dialog).getByText('第二份材料的原文。')).toBeVisible()
      expect(within(dialog).queryByText('第一份材料的原文。')).not.toBeInTheDocument()
    })
  })

  it('opens a historical citation using its parse id for detail and exact segment reads', async () => {
    const legacy = { ...material, material_id: 'material-legacy', filename: '旧版本访谈.txt', media_type: 'text/plain' }
    const legacySegment = {
      segment_id: 'legacy-segment', material_id: 'material-legacy', parse_id: 'parse-old', ordinal: 0,
      kind: 'paragraph', text: '', locator: { line_start: 9, line_end: 9 },
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const url = new URL(request.url)
      if (url.pathname.endsWith('/materials/material-legacy/segments/legacy-segment')) {
        return response({ ...legacySegment, text: '旧版本原文。' })
      }
      if (url.pathname.endsWith('/materials/material-legacy')) {
        return response({ ...legacy, segments: [legacySegment] })
      }
      return response({ task_id: 'task-1', items: [legacy] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <ResearchMaterialsPanel
        taskId="task-1"
        initialMaterialId="material-legacy"
        initialSegmentId="legacy-segment"
        initialParseId="parse-old"
        onClose={() => undefined}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    expect(await within(dialog).findByText('此片段没有可显示的正文。')).toBeVisible()
    fireEvent.click(within(dialog).getByText('此片段没有可显示的正文。'))
    expect(await within(dialog).findByText('旧版本原文。')).toBeVisible()

    const requests = fetchMock.mock.calls.map(([input, init]) => requestOf(input, init))
    const detailRequest = requests.find((request) => {
      const url = new URL(request.url)
      return url.pathname.endsWith('/materials/material-legacy') && url.searchParams.get('parse_id') === 'parse-old'
    })
    const segmentRequest = requests.find((request) => {
      const url = new URL(request.url)
      return url.pathname.endsWith('/segments/legacy-segment') && url.searchParams.get('parse_id') === 'parse-old'
    })
    expect(detailRequest).toBeDefined()
    expect(segmentRequest).toBeDefined()
  })

  it('scrolls a long material to the exact segment referenced by a citation', async () => {
    const targetSegmentId = 'segment-37'
    const segments = Array.from({ length: 45 }, (_, index) => ({
      segment_id: `segment-${index + 1}`,
      material_id: 'material-long',
      parse_id: 'parse-long',
      ordinal: index,
      kind: 'paragraph',
      text: index === 36 ? '需要自动滚动到这里的目标片段。' : `上下文片段 ${index + 1}`,
      locator: { line_start: index + 1, line_end: index + 1 },
    }))
    const longMaterial = {
      ...material,
      material_id: 'material-long',
      filename: '长篇田野笔记.md',
      media_type: 'text/markdown',
      parse_version: 4,
      segment_count: segments.length,
    }
    const scrolledElements: Element[] = []
    const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value(this: Element) {
        scrolledElements.push(this)
      },
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(requestOf(input, init).url)
      if (url.pathname.endsWith('/materials/material-long')) return response({ ...longMaterial, segments })
      return response({ task_id: 'task-1', items: [longMaterial] })
    }))

    try {
      render(
        <ResearchMaterialsPanel
          taskId="task-1"
          initialMaterialId="material-long"
          initialSegmentId={targetSegmentId}
          initialParseId="parse-long"
          onClose={() => undefined}
        />,
      )

      const dialog = await screen.findByRole('dialog', { name: '研究材料' })
      const targetText = await within(dialog).findByText('需要自动滚动到这里的目标片段。')
      const targetSegment = targetText.closest('.qx-segment')
      expect(targetSegment).not.toBeNull()
      await waitFor(() => expect(scrolledElements).toContain(targetSegment))
      expect(targetSegment).toHaveAttribute('aria-current', 'location')
    } finally {
      if (originalScrollIntoView) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScrollIntoView)
      else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it('rejects image selection and keeps the upload control constrained to research documents', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => response({ task_id: 'task-1', items: [] }))
    vi.stubGlobal('fetch', fetchMock)
    render(<ResearchMaterialsPanel taskId="task-1" onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    const input = within(dialog).getByLabelText('选择研究材料文件') as HTMLInputElement
    expect(input.accept).toContain('.pdf')
    expect(input.accept).toContain('.docx')
    expect(input.accept).toContain('.md')
    fireEvent.change(input, { target: { files: [new File(['image'], '现场.png', { type: 'image/png' })] } })
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('暂不支持图片')
    expect(fetchMock.mock.calls.every(([input, init]) => requestOf(input, init).method === 'GET')).toBe(true)
  })

  it('retries a failed parse and removes a material after explicit confirmation', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const path = new URL(request.url).pathname
      if (path.endsWith('/materials/material-1/reparse')) return response({ ...material, status: 'processing', version: 2 })
      if (request.method === 'DELETE') return new Response(null, { status: 204 })
      return response({ task_id: 'task-1', items: [{ ...material, status: 'failed', error_code: 'parse_failed' }] })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('confirm', vi.fn(() => true))
    render(<ResearchMaterialsPanel taskId="task-1" onClose={() => undefined} />)
    const dialog = await screen.findByRole('dialog', { name: '研究材料' })
    fireEvent.click(within(dialog).getByRole('button', { name: /^重新解析：/ }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) => new URL(requestOf(input, init).url).pathname.endsWith('/reparse'))).toBe(true))
    fireEvent.click(within(dialog).getByRole('button', { name: /^删除材料：/ }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) => requestOf(input, init).method === 'DELETE')).toBe(true))
  })
  it('runs the shared controls only in the materials sample and preserves search and sidebar semantics', async () => {
    const segments = [
      { segment_id: 'section-1', material_id: 'material-1', parse_id: 'parse-1', ordinal: 0, kind: 'heading', text: '材料第一章', locator: { paragraph: 1 } },
      { segment_id: 'content-1', material_id: 'material-1', parse_id: 'parse-1', ordinal: 1, kind: 'paragraph', text: '主要观察是照护分工。', locator: { paragraph: 2 } },
      { segment_id: 'content-2', material_id: 'material-1', parse_id: 'parse-1', ordinal: 2, kind: 'paragraph', text: '材料中另一条记录。', locator: { paragraph: 3 } },
    ]
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/analysis')) return response({ annotations: [], codes: [], memos: [] })
      if (path.endsWith('/materials/material-1')) return response({ ...material, segments })
      return response({ task_id: 'task-1', items: [material] })
    }))

    render(<ResearchMaterialsPanel taskId="task-1" presentation="workspace" sharedUi={sharedUi} />)
    fireEvent.click(await screen.findByRole('button', { name: '查看材料：社区访谈.docx' }))
    const reader = await screen.findByRole('region', { name: '材料阅读台' })
    const source = within(reader).getByRole('region', { name: '文档阅读器' })
    expect(await within(source).findByText('材料中另一条记录。')).toBeVisible()
    fireEvent.click(within(reader).getByRole('button', { name: '在材料中查找' }))
    const search = within(reader).getByRole('searchbox', { name: '在材料中查找' })
    expect(search).toHaveAttribute('data-slot', 'input')
    fireEvent.change(search, { target: { value: '照护分工' } })
    expect(within(reader).getByText('1 处命中')).toBeVisible()
    expect(within(source).getByText('主要观察是照护分工。')).toBeVisible()
    expect(within(source).queryByText('材料中另一条记录。')).not.toBeInTheDocument()

    const tabs = within(reader).getByRole('tablist', { name: '材料导航视图' })
    const chapters = within(tabs).getByRole('tab', { name: '章节' })
    const codes = within(tabs).getByRole('tab', { name: /代码/ })
    expect(chapters).toHaveAttribute('aria-selected', 'true')
    expect(chapters).toHaveAttribute('data-slot', 'tabs-trigger')
    expect(within(reader).getByRole('tabpanel', { name: '章节' })).toContainElement(within(reader).getByRole('navigation', { name: '章节导航' }))
    fireEvent.keyDown(codes, { key: 'Enter' })
    expect(codes).toHaveAttribute('aria-selected', 'true')
    expect(within(reader).getByRole('tabpanel', { name: /代码/ })).toContainElement(within(reader).getByRole('region', { name: '代码系统' }))
    expect(within(reader).queryByRole('list', { name: '可用代码' })).not.toBeInTheDocument()
    expect(within(reader).getByText('完成第一条片段标记后，代码会出现在这里。')).toBeVisible()
    expect(search).toHaveValue('照护分工')
  })


  it('keeps code actions separate from the named list and the current inspector selection', async () => {
    const segment = {
      segment_id: 'content-1', material_id: 'material-1', parse_id: 'parse-1', ordinal: 0,
      kind: 'paragraph', text: '合成记录用于验证代码操作。', locator: { paragraph: 1 },
    }
    const code = (code_id: string, label: string) => ({
      code_id, label, task_id: 'task-1', definition: label + ' 的定义', rationale: '', annotation_ids: [],
      source: 'researcher', status: 'confirmed', version: 1,
      created_at: '2026-08-30T00:00:00Z', decided_at: null, decision_reason: null,
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const path = new URL(request.url).pathname
      if (path.endsWith('/analysis')) {
        return response({ annotations: [], codes: [code('code-1', '社区互助'), code('code-2', '家庭照护')], memos: [] })
      }
      if (path.endsWith('/materials/material-1')) return response({ ...material, segments: [segment] })
      return response({ task_id: 'task-1', items: [material] })
    }))

    render(<ResearchMaterialsPanel taskId="task-1" presentation="workspace" sharedUi={sharedUi} />)
    fireEvent.click(await screen.findByRole('button', { name: '查看材料：社区访谈.docx' }))
    const reader = await screen.findByRole('region', { name: '材料阅读台' })
    const tabs = within(reader).getByRole('tablist', { name: '材料导航视图' })
    const codes = await within(tabs).findByRole('tab', { name: /代码\s*2/ })
    fireEvent.keyDown(codes, { key: 'Enter' })
    const pane = within(reader).getByRole('region', { name: '代码系统' })
    const clear = within(pane).getByRole('button', { name: '清除激活' })
    const list = within(pane).getByRole('list', { name: '可用代码' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect([...list.children]).toEqual(rows)
    expect(list).not.toContainElement(clear)
    expect(clear).toBeDisabled()
    expect(within(pane).queryByRole('tree')).not.toBeInTheDocument()

    const toggle = within(rows[0]).getByRole('button', { name: '激活代码 社区互助' })
    const open = within(rows[0]).getByRole('button', { name: /社区互助\s*0/ })
    const other = within(rows[1]).getByRole('button', { name: '激活代码 家庭照护' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(open).not.toHaveAttribute('aria-current')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(other).toHaveAttribute('aria-pressed', 'false')
    expect(open).not.toHaveAttribute('aria-current')
    expect(clear).toBeEnabled()

    fireEvent.click(open)
    expect(open).toHaveAttribute('aria-current', 'true')
    expect(within(reader).getByText('社区互助 的定义')).toBeVisible()

    fireEvent.click(clear)
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(clear).toBeDisabled()
    expect(open).toHaveAttribute('aria-current', 'true')
  })

})

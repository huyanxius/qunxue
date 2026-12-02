import { StrictMode, useState, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { KnowledgeEntryPage, KnowledgeExplorerPage } from './index'
import type { KnowledgeUrlState } from './urlState'

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function urlFor(input: RequestInfo | URL) {
  if (typeof input === 'string') return new URL(input)
  if (input instanceof URL) return input
  return new URL(input.url)
}

function summary() {
  return {
    category: '1. 古典社会学奠基',
    category_id: 'D1:I. 古典社会学奠基/1. 古典社会学奠基',
    content_version: 1,
    dimension: '本体论',
    dimension_id: 'D1',
    directory_path: [
      { node_id: 'D1', node_type: 'dimension', title: '本体论' },
      { node_id: 'D1:I. 古典社会学奠基', node_type: 'category', title: 'I. 古典社会学奠基' },
      {
        node_id: 'D1:I. 古典社会学奠基/1. 古典社会学奠基',
        node_type: 'category',
        title: '1. 古典社会学奠基',
      },
    ],
    eligibility: {
      browse_eligible: true,
      match_eligible: false,
      rag_eligible: false,
      review_record_ids: [],
      training_candidate_eligible: false,
    },
    knowledge_id: 'D1:C001',
    review_status: 'pending',
    title: '概念',
  }
}

function page(entries = [summary()]) {
  return {
    entries,
    knowledge_release_id: 'release-a',
    next_cursor: null,
    stable_order: entries.map((entry) => entry.knowledge_id),
    total_count: entries.length,
  }
}

function directory() {
  return {
    knowledge_release_id: 'release-a',
    nodes: [
      { entry_count: 1, node_id: 'D1', node_type: 'dimension', parent_node_id: null, title: '本体论' },
      { entry_count: 1, node_id: 'D1:I. 古典社会学奠基', node_type: 'category', parent_node_id: 'D1', title: 'I. 古典社会学奠基' },
      { entry_count: 1, node_id: 'D1:I. 古典社会学奠基/1. 古典社会学奠基', node_type: 'category', parent_node_id: 'D1:I. 古典社会学奠基', title: '1. 古典社会学奠基' },
      ...['D2', 'D3', 'D4', 'D5', 'D6', 'D7'].map((nodeId, index) => ({
        entry_count: 0,
        node_id: nodeId,
        node_type: 'dimension',
        parent_node_id: null,
        title: ['实践论', '方法论', '价值论', '认识论', '学派传统', '学科史'][index],
      })),
    ],
  }
}

function knowledgeFetch(input: RequestInfo | URL) {
  const request = urlFor(input)
  return request.pathname === '/api/knowledge/directory'
    ? json(directory())
    : json(page())
}

function detail() {
  return {
    ...summary(),
    aliases: ['概念别名'],
    content: '## 正文标题\n\n一段真实条目正文。\n\n> **观点—文献依据（1条）**\n>\n> P1 | [A] 一段真实条目正文。\n>\n> **文献：** 示例文献\n>\n> **支持范围：** 直接支持该观点。\n\n## T4 当代发展\n\n一段当代发展正文。',
    content_version: 2,
    knowledge_release_id: 'release-a',
    relations: [
      {
        content_version: 1,
        description: '概念之间的显式关系。',
        direction: 'directed',
        evidence_grade: 'A',
        evidence_source_ids: ['source-1'],
        relation_id: 'relation-reviewed',
        relation_type: '概念关联',
        review_status: 'reviewed',
        source_knowledge_id: 'D1:C001',
        target_knowledge_id: 'D1:C002',
      },
    ],
    sources: [
      {
        authors_or_institution: ['知识库导入'],
        locator: 'knowledge/D1.md#c001',
        publication: null,
        source_id: 'source-1',
        source_type: 'repository_markdown',
        title: '知识库原始 Markdown',
        url: null,
        use_boundary: '待学术核验',
        verification_status: 'pending',
        year: null,
      },
    ],
    theory_profile: {
      analysis_levels: ['中观'],
      applicable_phenomena: ['社会行动'],
      competing_or_complementary_theory_ids: [],
      content_version: 1,
      core_propositions: ['概念命题'],
      exclusion_signals: [],
      match_eligible: false,
      observable_evidence: [],
      prerequisites: [],
      related_knowledge_ids: ['D1:C001'],
      review_status: 'pending',
      source_ids: ['source-1'],
      theory_id: 'theory-1',
      title: '概念理论',
    },
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('knowledge pages', () => {
  it('opens as a persistent knowledge tree with a focused dimension overview', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => knowledgeFetch(input))
    vi.stubGlobal('fetch', fetch)

    render(
      <KnowledgeExplorerPage
        state={{ releaseId: 'release-a' }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={vi.fn()}
      />,
    )

    const dimensionButton = await screen.findByRole('button', { name: '浏览 本体论 目录' })
    expect(dimensionButton).toBeVisible()
    expect(within(dimensionButton).getByText('D1')).toBeVisible()
    expect(await screen.findByRole('heading', { name: '本体论' })).toBeVisible()
    expect(screen.getByRole('navigation', { name: '知识目录' })).toBeVisible()
    expect(screen.getByRole('button', { name: '收起 本体论' })).toBeVisible()
    expect(screen.getByRole('button', { name: '展开 I. 古典社会学奠基' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /打开 概念/ })).not.toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls.map(([input]) => urlFor(input).pathname)).toEqual([
      '/api/knowledge/directory',
    ])
  })

  it('opens a category from the dimension overview', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => knowledgeFetch(input)))
    const onStateChange = vi.fn()

    render(
      <KnowledgeExplorerPage
        state={{ releaseId: 'release-a' }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={onStateChange}
      />,
    )

    fireEvent.click(within(await screen.findByRole('region', { name: '目录' })).getByRole('button', { name: '浏览 I. 古典社会学奠基' }))

    expect(onStateChange).toHaveBeenCalledWith(expect.objectContaining({
      dimensionId: 'D1',
      categoryId: 'D1:I. 古典社会学奠基',
    }))
  })

  it('keeps the graph shortcut named when its visible label is hidden on narrow screens', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => knowledgeFetch(input)))

    render(
      <KnowledgeExplorerPage
        state={{ releaseId: 'release-a' }}
        onOpenEntry={vi.fn()}
        onOpenGraph={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={vi.fn()}
      />,
    )

    expect(await screen.findByRole('button', { name: '打开知识图谱' })).toBeVisible()
    expect(screen.getByRole('button', { name: '打开知识图谱' })).toHaveAttribute(
      'aria-label',
      '打开知识图谱',
    )
  })

  it('shows loaded and total results while keeping the next page explicit', async () => {
    const entries = Array.from({ length: 20 }, (_, index) => ({
      ...summary(), knowledge_id: `D1:C${index + 1}`, title: `条目 ${index + 1}`,
    }))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = urlFor(input)
      return request.pathname === '/api/knowledge/directory'
        ? json(directory())
        : json({ ...page(entries), next_cursor: 'cursor-20', total_count: 101 })
    }))

    render(
      <KnowledgeExplorerPage
        state={{ releaseId: 'release-a', query: '条目' }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={vi.fn()}
      />,
    )

    expect(await screen.findByText('已显示 20 条，共 101 条')).toBeVisible()
    expect(screen.getByRole('button', { name: '继续加载 81 条未显示' })).toBeVisible()
  })

  it('keeps the knowledge tree visible while a selected category shows results', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => knowledgeFetch(input)))

    render(
      <KnowledgeExplorerPage
        state={{
          releaseId: 'release-a',
          dimensionId: 'D1',
          categoryId: 'D1:I. 古典社会学奠基/1. 古典社会学奠基',
        }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={vi.fn()}
      />,
    )

    expect(await screen.findByRole('heading', { name: '条目' })).toBeVisible()
    expect(screen.getByRole('button', { name: '返回 本体论 目录' })).toBeVisible()
    expect(screen.getByRole('navigation', { name: '知识目录' })).toBeVisible()
    expect(screen.getByRole('button', { name: '浏览 本体论 目录' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('browses a parent directly and expands children separately', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => knowledgeFetch(input)))
    const onStateChange = vi.fn()

    render(
      <KnowledgeExplorerPage
        state={{ releaseId: 'release-a', dimensionId: 'D1' }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={onStateChange}
      />,
    )

    const tree = await screen.findByRole('navigation', { name: '知识目录' })
    fireEvent.click(within(tree).getByRole('button', { name: '浏览 I. 古典社会学奠基' }))
    expect(onStateChange).toHaveBeenCalledWith(expect.objectContaining({ dimensionId: 'D1', categoryId: 'D1:I. 古典社会学奠基' }))
    onStateChange.mockClear()
    fireEvent.click(within(tree).getByRole('button', { name: '展开 I. 古典社会学奠基' }))
    expect(onStateChange).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '浏览 1. 古典社会学奠基' }))
    expect(onStateChange).toHaveBeenCalledWith(expect.objectContaining({
      dimensionId: 'D1',
      categoryId: 'D1:I. 古典社会学奠基/1. 古典社会学奠基',
    }))
  })

  it('keeps the loaded result window when the URL records another page', async () => {
    const firstEntries = Array.from({ length: 20 }, (_, index) => ({
      ...summary(), knowledge_id: `D1:C${index + 1}`, title: `条目 ${index + 1}`,
    }))
    const secondEntries = Array.from({ length: 20 }, (_, index) => ({
      ...summary(), knowledge_id: `D1:C${index + 21}`, title: `条目 ${index + 21}`,
    }))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = urlFor(input)
      if (request.pathname === '/api/knowledge/directory') return json(directory())
      if (request.searchParams.has('cursor')) {
        return json({ ...page(secondEntries), next_cursor: 'cursor-40', total_count: 101 })
      }
      return json({ ...page(firstEntries), next_cursor: 'cursor-20', total_count: 101 })
    }))

    function StatefulExplorer() {
      const [state, setState] = useState<KnowledgeUrlState>({ releaseId: 'release-a', query: '条目' })
      return (
        <KnowledgeExplorerPage
          state={state}
          onOpenEntry={vi.fn()}
          onReleaseResolved={() => undefined}
          onStateChange={setState}
        />
      )
    }

    render(<StatefulExplorer />)
    fireEvent.click(await screen.findByRole('button', { name: '继续加载 81 条未显示' }))

    await waitFor(() => expect(screen.getAllByRole('button', { name: /打开 条目/ })).toHaveLength(40))
    expect(screen.getByText('已显示 40 条，共 101 条')).toBeVisible()
  })

  it('hands a complete search result path to the graph without opening detail', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => knowledgeFetch(input)))
    const onLocateEntry = vi.fn()

    render(
      <KnowledgeExplorerPage
        state={{ releaseId: 'release-a', query: '概念' }}
        onLocateEntry={onLocateEntry}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={vi.fn()}
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: '在图中定位 概念' }))

    expect(onLocateEntry).toHaveBeenCalledWith(expect.objectContaining({
      knowledgeId: 'D1:C001',
      directoryPath: expect.arrayContaining([
        expect.objectContaining({ nodeId: 'D1', nodeType: 'dimension' }),
      ]),
    }))
  })

  it('exposes every active filter as removable state', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => knowledgeFetch(input)))
    const onStateChange = vi.fn()

    render(
      <KnowledgeExplorerPage
        state={{
          releaseId: 'release-a',
          query: '概念',
          dimensionId: 'D1',
          categoryId: 'D1:I. 古典社会学奠基/1. 古典社会学奠基',
        }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={onStateChange}
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: '移除关键词 概念' }))
    expect(onStateChange).toHaveBeenCalledWith(expect.objectContaining({ query: undefined }))
    expect(screen.getByRole('button', { name: '移除维度 本体论' })).toBeVisible()
    expect(screen.getByRole('button', { name: /移除分类 1\. 古典社会学奠基/ })).toBeVisible()
    expect(screen.getByRole('button', { name: '清除全部条件' })).toBeVisible()
  })

  it('resolves the initial release without rewinding newer URL state', async () => {
    let resolveCurrentRelease: ((response: Response) => void) | undefined
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => {
      resolveCurrentRelease = resolve
    })))
    const onReleaseResolved = vi.fn()
    const onStateChange = vi.fn()
    const { rerender } = render(
      <KnowledgeExplorerPage
        state={{ query: '先前查询' }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={onReleaseResolved}
        onStateChange={onStateChange}
      />,
    )

    await waitFor(() => {
      expect(resolveCurrentRelease).toBeTypeOf('function')
    })

    rerender(
      <KnowledgeExplorerPage
        state={{ query: '最新查询' }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={onReleaseResolved}
        onStateChange={onStateChange}
      />,
    )
    if (!resolveCurrentRelease) throw new Error('当前发布请求未发出')
    resolveCurrentRelease(json({
      content_hash: 'sha256:release-a',
      knowledge_release_id: 'release-a',
      level: 'preview',
    }))

    await waitFor(() => {
      expect(onReleaseResolved).toHaveBeenCalledWith('release-a')
    })
    expect(onStateChange).not.toHaveBeenCalled()
  })

  it('shows an unavailable state when the current release cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })))

    render(
      <KnowledgeExplorerPage
        state={{}}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={vi.fn()}
      />,
    )

    expect(await screen.findByRole('alert')).toHaveTextContent('知识服务暂时不可用')
  })

  it('presents published knowledge without exposing internal review state', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = urlFor(input)
      return request.pathname === '/api/knowledge/entries'
        ? json(page())
        : json(detail())
    }))
    const onStartResearch = vi.fn()

    render(
      <KnowledgeEntryPage
        knowledgeId="D1:C001"
        releaseId="release-a"
        onReleaseResolved={vi.fn()}
        onReturnToResearch={vi.fn()}
        onStartResearch={onStartResearch}
      />,
    )

    expect(await screen.findByRole('heading', { name: '概念' })).toBeVisible()
    expect(screen.queryByText('正文节选')).not.toBeInTheDocument()
    expect(screen.getAllByText('一段真实条目正文。')).toHaveLength(1)
    const outline = screen.getByRole('navigation', { name: '本文目录' })
    expect(outline).toBeVisible()
    expect(within(outline).getByRole('link', { name: '正文标题' })).toHaveAttribute('href', '#正文标题')
    expect(screen.getByRole('heading', { name: '正文标题' })).toBeVisible()
    expect(screen.getByRole('heading', { name: '正文标题' })).toHaveAttribute('id', '正文标题')
    expect(screen.getByRole('heading', { name: 'T4 当代发展' })).toHaveAttribute('data-stage', '4')
    const evidenceClaim = screen.getByText('一段真实条目正文。', { selector: 'p' })
    const evidenceNote = screen.getByRole('note', { name: '文献依据，1 条' })
    expect(evidenceClaim).toHaveAttribute('tabindex', '0')
    expect(evidenceClaim).toHaveAttribute('aria-describedby', evidenceNote.id)
    expect(evidenceNote).toHaveAttribute('data-content-role', 'evidence')
    expect(screen.getByText('文献：', { selector: 'strong' })).toBeInTheDocument()
    const articleContent = evidenceClaim.closest('.knowledge-reader__content')
    expect(articleContent).toHaveAttribute('data-evidence-display', 'annotations')
    expect(screen.getByRole('radio', { name: '点击批注显示文献' })).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(screen.getByRole('button', { name: '打开第 1 条文献依据' }))
    expect(screen.getByRole('note', { name: '文献依据，1 条' })).toHaveAttribute('data-open', 'true')

    fireEvent.click(screen.getByRole('radio', { name: '悬浮正文显示文献' }))
    expect(articleContent).toHaveAttribute('data-evidence-display', 'hover')

    fireEvent.click(screen.getByRole('radio', { name: '默认展开全部文献' }))
    expect(articleContent).toHaveAttribute('data-evidence-display', 'expanded')
    expect(screen.getByRole('button', { name: '划线批注（暂未开放）' })).toBeDisabled()
    expect(screen.getByText('知识库原始 Markdown')).toBeVisible()
    expect(screen.getAllByText('待核验')).not.toHaveLength(0)
    expect(screen.queryByText('审核状态')).not.toBeInTheDocument()
    expect(screen.queryByText('已审核')).not.toBeInTheDocument()
    expect(screen.queryByText('预审核完成')).not.toBeInTheDocument()
    expect(screen.queryByText('待审核')).not.toBeInTheDocument()
    expect(screen.getByText('D1:C002')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '以此理论开始研究' }))
    expect(onStartResearch).toHaveBeenCalledWith({
      theoryId: 'theory-1',
      theoryName: '概念理论',
    })
  })

  it('renders a successful detail slot without another request', async () => {
    const fetch = vi.fn(async () => json(detail()))
    vi.stubGlobal('fetch', fetch)

    render(
      <KnowledgeEntryPage
        knowledgeId="D1:C001"
        releaseId="release-a"
        onReleaseResolved={vi.fn()}
        onStartResearch={vi.fn()}
        renderAfterDetail={(entry) => <p>组合条目 {entry.knowledgeId}</p>}
      />,
    )

    expect(await screen.findByText('组合条目 D1:C001')).toBeVisible()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  type ExplorerState = ComponentProps<typeof KnowledgeExplorerPage>['state']
  type Entry = ReturnType<typeof summary>
  type FetchResult = Response | Promise<Response>

  function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void
    let reject!: (reason?: unknown) => void

    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })

    return { promise, resolve, reject }
  }

  function entriesFor(prefix: string, offset = 0): Entry[] {
    return Array.from({ length: 20 }, (_, index) => ({
      ...summary(),
      knowledge_id: `D1:C${String(offset + index + 1).padStart(3, '0')}`,
      title: `${prefix}-${index + 1}`,
    }))
  }

  function resultPage(
    entries: Entry[],
    nextCursor: string | null,
    totalCount: number,
    releaseId = 'release-a',
  ) {
    return {
      ...page(entries),
      knowledge_release_id: releaseId,
      next_cursor: nextCursor,
      total_count: totalCount,
    }
  }

  function installFetch(
    getEntries: (url: URL) => FetchResult,
    getDirectory?: (url: URL) => FetchResult,
  ) {
    const requests: URL[] = []

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = urlFor(input)
        requests.push(url)

        if (url.pathname === '/api/knowledge/directory') {
          return Promise.resolve(
            getDirectory ? getDirectory(url) : json(directory()),
          )
        }

        if (url.pathname === '/api/knowledge/entries') {
          return Promise.resolve(getEntries(url))
        }

        return knowledgeFetch(input)
      }),
    )

    return requests
  }

  function renderControlled(initialState: ExplorerState) {
    let latestState = initialState
    let updateState: (next: ExplorerState) => void = () => {
      throw new Error('受控组件尚未挂载')
    }

    const onStateChange = vi.fn((next: ExplorerState) => {
      updateState(next)
    })
    const onReleaseResolved = vi.fn()
    const onOpenEntry = vi.fn()

    function Harness() {
      const [state, setState] = useState(initialState)
      latestState = state
      updateState = setState

      return (
        <KnowledgeExplorerPage
          state={state}
          onStateChange={onStateChange}
          onReleaseResolved={onReleaseResolved}
          onOpenEntry={onOpenEntry}
        />
      )
    }

    const view = render(<Harness />)

    return {
      ...view,
      onStateChange,
      getState: () => latestState,
      changeState(next: ExplorerState) {
        act(() => {
          updateState(next)
        })
      },
    }
  }

  function expectEntries(expected: Entry[]) {
    expect(
      screen.getAllByRole('button', { name: /^打开 / }),
    ).toHaveLength(expected.length)

    for (const entry of expected) {
      expect(
        screen.getByRole('button', { name: `打开 ${entry.title}` }),
      ).toBeTruthy()
    }
  }

  function expectNoEntries(unexpected: Entry[]) {
    for (const entry of unexpected) {
      expect(
        screen.queryByRole('button', { name: `打开 ${entry.title}` }),
      ).toBeNull()
    }
  }

  async function releaseResponse(
    deferred: ReturnType<typeof createDeferred<Response>>,
    response: Response,
  ) {
    await act(async () => {
      deferred.resolve(response)
      await deferred.promise
    })
  }

  it('A 加载更多时切到 B，先返回 B 再释放 A，不污染列表、总数、URL 和游标', async () => {
    const a1 = entriesFor('社会第一页')
    const a2 = entriesFor('社会第二页', 20)
    const b1 = entriesFor('结构第一页', 100)
    const b2 = entriesFor('结构第二页', 120).slice(0, 15)
    const deferredA2 = createDeferred<Response>()
    const deferredB1 = createDeferred<Response>()
    const deferredB2 = createDeferred<Response>()

    const requests = installFetch((url) => {
      const query = url.searchParams.get('query')
      const cursor = url.searchParams.get('cursor')

      if (query === '社会' && cursor === 'cursor-a-2') {
        return deferredA2.promise
      }
      if (query === '结构' && cursor === 'cursor-b-2') {
        return deferredB2.promise
      }
      if (query === '结构') {
        return deferredB1.promise
      }
      return json(resultPage(a1, 'cursor-a-2', 40))
    })

    const view = renderControlled({
      releaseId: 'release-a',
      query: '社会',
    })

    await screen.findByText('已显示 20 条，共 40 条')
    view.onStateChange.mockClear()

    fireEvent.click(
      screen.getByRole('button', { name: '继续加载 20 条未显示' }),
    )

    await waitFor(() => {
      expect(
        requests.some(
          (url) => url.searchParams.get('cursor') === 'cursor-a-2',
        ),
      ).toBe(true)
    })

    view.changeState({
      releaseId: 'release-a',
      query: '结构',
      loadedPages: undefined,
    })

    await waitFor(() => {
      expect(
        requests.some(
          (url) =>
            url.pathname === '/api/knowledge/entries' &&
            url.searchParams.get('query') === '结构',
        ),
      ).toBe(true)
    })

    await releaseResponse(
      deferredB1,
      json(resultPage(b1, 'cursor-b-2', 35)),
    )
    await screen.findByText('已显示 20 条，共 35 条')
    expectEntries(b1)

    await releaseResponse(deferredA2, json(resultPage(a2, null, 40)))

    expectEntries(b1)
    expectNoEntries([...a1, ...a2])
    expect(screen.getByText('已显示 20 条，共 35 条')).toBeTruthy()
    expect(view.getState().query).toBe('结构')
    expect(
      view.onStateChange.mock.calls.filter(
        ([state]) => state.query === '社会',
      ),
    ).toHaveLength(0)

    const requestCount = requests.length
    fireEvent.click(
      screen.getByRole('button', { name: '继续加载 15 条未显示' }),
    )

    await waitFor(() => {
      const nextRequests = requests
        .slice(requestCount)
        .filter((url) => url.pathname === '/api/knowledge/entries')

      expect(nextRequests).toHaveLength(1)
      expect(nextRequests[0]?.searchParams.get('query')).toBe('结构')
      expect(nextRequests[0]?.searchParams.get('cursor')).toBe('cursor-b-2')
    })

    await releaseResponse(deferredB2, json(resultPage(b2, null, 35)))
    await screen.findByText('已显示 35 条，共 35 条')
    expectEntries([...b1, ...b2])
  })

  it('同一 tick 连续触发加载更多只请求一次并正确合并 40 条', async () => {
    const first = entriesFor('第一页')
    const second = entriesFor('第二页', 20)
    const deferredPage2 = createDeferred<Response>()

    const requests = installFetch((url) =>
      url.searchParams.get('cursor')
        ? deferredPage2.promise
        : json(resultPage(first, 'cursor-20', 40)),
    )

    renderControlled({ releaseId: 'release-a', query: '条目' })
    await screen.findByText('已显示 20 条，共 40 条')

    const button = screen.getByRole('button', {
      name: '继续加载 20 条未显示',
    })

    act(() => {
      fireEvent.click(button)
      fireEvent.click(button)
    })

    await act(async () => {
      await Promise.resolve()
    })

    expect(
      requests.filter(
        (url) =>
          url.pathname === '/api/knowledge/entries' &&
          Boolean(url.searchParams.get('cursor')),
      ),
    ).toHaveLength(1)

    await releaseResponse(
      deferredPage2,
      json(resultPage(second, null, 40)),
    )

    await screen.findByText('已显示 40 条，共 40 条')
    expectEntries([...first, ...second])
  })

  it('加载更多在途时卸载，响应返回后不得回写 URL', async () => {
    const first = entriesFor('社会第一页')
    const second = entriesFor('社会第二页', 20)
    const deferredA2 = createDeferred<Response>()

    const requests = installFetch((url) =>
      url.searchParams.get('cursor') === 'cursor-a-2'
        ? deferredA2.promise
        : json(resultPage(first, 'cursor-a-2', 40)),
    )

    const view = renderControlled({
      releaseId: 'release-a',
      query: '社会',
    })

    await screen.findByText('已显示 20 条，共 40 条')
    view.onStateChange.mockClear()

    fireEvent.click(
      screen.getByRole('button', { name: '继续加载 20 条未显示' }),
    )

    await waitFor(() => {
      expect(
        requests.some(
          (url) => url.searchParams.get('cursor') === 'cursor-a-2',
        ),
      ).toBe(true)
    })

    view.unmount()
    await releaseResponse(deferredA2, json(resultPage(second, null, 40)))

    expect(view.onStateChange).not.toHaveBeenCalled()
  })

  it('多页恢复中途切换查询后终止旧链路的后续分页请求', async () => {
    const a1 = entriesFor('社会第一页')
    const a2 = entriesFor('社会第二页', 20)
    const a3 = entriesFor('社会第三页', 40)
    const b1 = entriesFor('结构第一页', 100)
    const deferredA1 = createDeferred<Response>()
    const deferredB1 = createDeferred<Response>()

    const requests = installFetch((url) => {
      if (url.searchParams.get('query') === '结构') {
        return deferredB1.promise
      }

      const cursor = url.searchParams.get('cursor')
      if (cursor === 'cursor-a-2') {
        return json(resultPage(a2, 'cursor-a-3', 60))
      }
      if (cursor === 'cursor-a-3') {
        return json(resultPage(a3, null, 60))
      }

      return deferredA1.promise
    })

    const view = renderControlled({
      releaseId: 'release-a',
      query: '社会',
      loadedPages: 3,
    })

    await waitFor(() => {
      expect(
        requests.some(
          (url) =>
            url.pathname === '/api/knowledge/entries' &&
            url.searchParams.get('query') === '社会',
        ),
      ).toBe(true)
    })

    view.changeState({
      releaseId: 'release-a',
      query: '结构',
      loadedPages: undefined,
    })

    await waitFor(() => {
      expect(
        requests.some(
          (url) =>
            url.pathname === '/api/knowledge/entries' &&
            url.searchParams.get('query') === '结构',
        ),
      ).toBe(true)
    })

    await releaseResponse(deferredB1, json(resultPage(b1, null, 20)))
    await screen.findByText('已显示 20 条，共 20 条')

    await releaseResponse(
      deferredA1,
      json(resultPage(a1, 'cursor-a-2', 60)),
    )

    expect(
      requests.filter(
        (url) =>
          url.pathname === '/api/knowledge/entries' &&
          url.searchParams.get('query') === '社会' &&
          Boolean(url.searchParams.get('cursor')),
      ),
    ).toHaveLength(0)

    expectEntries(b1)
    expectNoEntries([...a1, ...a2, ...a3])
    expect(view.getState().query).toBe('结构')
  })

  it('追加下一页失败后保留已有列表，并可使用原游标原位重试', async () => {
    const first = entriesFor('已加载')
    const second = entriesFor('重试成功', 20)
    const deferredFailure = createDeferred<Response>()
    const deferredRetry = createDeferred<Response>()
    let appendAttempts = 0

    const requests = installFetch((url) => {
      if (!url.searchParams.get('cursor')) {
        return json(resultPage(first, 'cursor-20', 40))
      }

      appendAttempts += 1
      return appendAttempts === 1
        ? deferredFailure.promise
        : deferredRetry.promise
    })

    renderControlled({ releaseId: 'release-a', query: '条目' })
    await screen.findByText('已显示 20 条，共 40 条')

    fireEvent.click(
      screen.getByRole('button', { name: '继续加载 20 条未显示' }),
    )

    await waitFor(() => {
      expect(appendAttempts).toBe(1)
    })

    await releaseResponse(
      deferredFailure,
      new Response(JSON.stringify({ detail: '分页暂时不可用' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    await screen.findByRole('alert')
    expectEntries(first)

    const retryButton =
      screen.queryByRole('button', { name: /重新读取|重试/ }) ??
      screen.getByRole('button', { name: '继续加载 20 条未显示' })

    fireEvent.click(retryButton)

    await waitFor(() => {
      expect(appendAttempts).toBe(2)
    })

    const cursorRequests = requests.filter(
      (url) =>
        url.pathname === '/api/knowledge/entries' &&
        Boolean(url.searchParams.get('cursor')),
    )
    expect(
      cursorRequests.map((url) => url.searchParams.get('cursor')),
    ).toEqual(['cursor-20', 'cursor-20'])

    await releaseResponse(
      deferredRetry,
      json(resultPage(second, null, 40)),
    )

    await screen.findByText('已显示 40 条，共 40 条')
    expectEntries([...first, ...second])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('空结果显示空态且无加载更多，最后一页合并后加载更多消失', async () => {
    const emptyView = (() => {
      installFetch(() => json(resultPage([], null, 0)))
      return renderControlled({
        releaseId: 'release-a',
        query: '不存在',
      })
    })()

    await screen.findByText('没有找到符合条件的条目')
    expect(
      screen.queryByRole('button', { name: /^继续加载 / }),
    ).toBeNull()
    expect(
      screen.queryAllByRole('button', { name: /^打开 / }),
    ).toHaveLength(0)

    emptyView.unmount()

    const first = entriesFor('第一页')
    const second = entriesFor('最后一页', 20)
    const deferredLastPage = createDeferred<Response>()

    const requests = installFetch((url) =>
      url.searchParams.get('cursor')
        ? deferredLastPage.promise
        : json(resultPage(first, 'cursor-20', 40)),
    )

    renderControlled({ releaseId: 'release-a', query: '条目' })
    await screen.findByText('已显示 20 条，共 40 条')

    fireEvent.click(
      screen.getByRole('button', { name: '继续加载 20 条未显示' }),
    )

    await waitFor(() => {
      expect(
        requests.some(
          (url) => url.searchParams.get('cursor') === 'cursor-20',
        ),
      ).toBe(true)
    })

    await releaseResponse(
      deferredLastPage,
      json(resultPage(second, null, 40)),
    )

    await screen.findByText('已显示 40 条，共 40 条')
    expectEntries([...first, ...second])
    expect(
      screen.queryByRole('button', { name: /^继续加载 / }),
    ).toBeNull()
  })

  it('切换发布版本时等待新目录返回，并隔离旧版本条目', async () => {
    const releaseAEntries = entriesFor('版本 A')
    const releaseBEntries = entriesFor('版本 B', 100)
    const deferredDirectoryB = createDeferred<Response>()
    const deferredEntriesB = createDeferred<Response>()

    const requests = installFetch(
      (url) =>
        url.searchParams.get('knowledge_release_id') === 'release-b'
          ? deferredEntriesB.promise
          : json(resultPage(releaseAEntries, null, 20)),
      (url) =>
        url.searchParams.get('knowledge_release_id') === 'release-b'
          ? deferredDirectoryB.promise
          : json(directory()),
    )

    const callbacks = {
      onStateChange: vi.fn(),
      onReleaseResolved: vi.fn(),
      onOpenEntry: vi.fn(),
    }

    const view = render(
      <KnowledgeExplorerPage
        {...callbacks}
        state={{ releaseId: 'release-a', query: '社会' }}
      />,
    )

    await screen.findByRole('button', { name: '打开 版本 A-1' })
    expectEntries(releaseAEntries)

    view.rerender(
      <KnowledgeExplorerPage
        {...callbacks}
        state={{ releaseId: 'release-b', query: '社会' }}
      />,
    )

    await waitFor(() => {
      expect(
        requests.some(
          (url) =>
            url.pathname === '/api/knowledge/directory' &&
            url.searchParams.get('knowledge_release_id') === 'release-b',
        ),
      ).toBe(true)
    })

    await act(async () => {
      await Promise.resolve()
    })

    expect(
      requests.filter(
        (url) =>
          url.pathname === '/api/knowledge/entries' &&
          url.searchParams.get('knowledge_release_id') === 'release-b',
      ),
    ).toHaveLength(0)

    await releaseResponse(
      deferredDirectoryB,
      json({
        ...directory(),
        knowledge_release_id: 'release-b',
      }),
    )

    await waitFor(() => {
      expect(
        requests.some(
          (url) =>
            url.pathname === '/api/knowledge/entries' &&
            url.searchParams.get('knowledge_release_id') === 'release-b',
        ),
      ).toBe(true)
    })

    await releaseResponse(
      deferredEntriesB,
      json(resultPage(releaseBEntries, null, 20, 'release-b')),
    )

    await screen.findByRole('button', { name: '打开 版本 B-1' })
    expectEntries(releaseBEntries)
    expectNoEntries(releaseAEntries)
    expect(screen.getByText('已显示 20 条，共 20 条')).toBeTruthy()
  })

  it('StrictMode 双跑下恢复两页只展示 40 条且无重复或异常状态', async () => {
    const first = entriesFor('首屏')
    const second = entriesFor('恢复第二页', 20)
    const deferredFirst = createDeferred<Response>()
    const deferredSecond = createDeferred<Response>()

    const requests = installFetch((url) =>
      url.searchParams.get('cursor') === 'cursor-20'
        ? deferredSecond.promise.then((response) => response.clone())
        : deferredFirst.promise.then((response) => response.clone()),
    )

    render(
      <StrictMode>
        <KnowledgeExplorerPage
          state={{
            releaseId: 'release-a',
            query: '条目',
            loadedPages: 2,
          }}
          onStateChange={vi.fn()}
          onReleaseResolved={vi.fn()}
          onOpenEntry={vi.fn()}
        />
      </StrictMode>,
    )

    await waitFor(() => {
      expect(
        requests.some(
          (url) => url.pathname === '/api/knowledge/entries',
        ),
      ).toBe(true)
    })

    await releaseResponse(
      deferredFirst,
      json(resultPage(first, 'cursor-20', 40)),
    )

    await waitFor(() => {
      expect(
        requests.some(
          (url) => url.searchParams.get('cursor') === 'cursor-20',
        ),
      ).toBe(true)
    })

    await releaseResponse(
      deferredSecond,
      json(resultPage(second, null, 40)),
    )

    await screen.findByText('已显示 40 条，共 40 条')
    expectEntries([...first, ...second])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(
      screen.queryByRole('button', { name: /^继续加载 / }),
    ).toBeNull()
  })

  it('中文 IME 组合输入期间不被外部 query 变化覆盖，结束后恢复同步', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => knowledgeFetch(input))
    vi.stubGlobal('fetch', fetch)
    const onStateChange = vi.fn()

    const { rerender } = render(
      <KnowledgeExplorerPage
        state={{ releaseId: 'release-a', query: '原查询' }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={onStateChange}
        shouldRestoreScroll={false}
      />,
    )

    await screen.findByRole('heading', { name: '条目' })

    const queryInput = screen.getByRole('searchbox', {
      name: '搜索理论、概念或方法',
    })

    fireEvent.compositionStart(queryInput)
    fireEvent.change(queryInput, { target: { value: '正在输入中文' } })

    rerender(
      <KnowledgeExplorerPage
        state={{ releaseId: 'release-a', query: '外部查询' }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={onStateChange}
        shouldRestoreScroll={false}
      />,
    )

    expect(queryInput).toHaveValue('正在输入中文')

    fireEvent.submit(screen.getByRole('form', { name: '搜索知识库' }))
    expect(onStateChange).not.toHaveBeenCalled()

    fireEvent.compositionEnd(queryInput, { target: { value: '中文草稿' } })
    expect(queryInput).toHaveValue('中文草稿')

    fireEvent.submit(screen.getByRole('form', { name: '搜索知识库' }))
    expect(onStateChange).toHaveBeenCalledWith(
      expect.objectContaining({
        releaseId: 'release-a',
        query: '中文草稿',
      }),
    )

    rerender(
      <KnowledgeExplorerPage
        state={{ releaseId: 'release-a', query: '再次外部同步' }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={onStateChange}
        shouldRestoreScroll={false}
      />,
    )

    expect(queryInput).toHaveValue('再次外部同步')
  })

  it('手动加载更多更新 loadedPages 时传递 replace: true', async () => {
    const first = entriesFor('第一页')
    const second = entriesFor('第二页', 20)
    installFetch((url) =>
      url.searchParams.get('cursor') === 'cursor-20'
        ? Promise.resolve(json(resultPage(second, null, 40)))
        : Promise.resolve(json(resultPage(first, 'cursor-20', 40))),
    )
    const onStateChange = vi.fn()

    render(
      <KnowledgeExplorerPage
        state={{ releaseId: 'release-a', query: '概念' }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={onStateChange}
        shouldRestoreScroll={false}
      />,
    )

    fireEvent.click(
      await screen.findByRole('button', { name: '继续加载 20 条未显示' }),
    )

    await waitFor(() => {
      expect(onStateChange).toHaveBeenCalledWith(
        expect.objectContaining({
          releaseId: 'release-a',
          query: '概念',
          loadedPages: 2,
        }),
        { replace: true },
      )
    })
  })

  it('多页恢复第 2 页失败后手动重试，不降级 URL loaded_pages 并继续补齐目标第 3 页', async () => {
    const page1 = entriesFor('第1页', 0)
    const page2 = entriesFor('第2页', 20)
    const page3 = entriesFor('第3页', 40)
    let page2Attempts = 0

    installFetch((url) => {
      const cursor = url.searchParams.get('cursor')
      if (!cursor) {
        return Promise.resolve(json(resultPage(page1, 'cursor-20', 60)))
      }
      if (cursor === 'cursor-20') {
        page2Attempts += 1
        if (page2Attempts === 1) {
          return Promise.resolve(
            new Response(JSON.stringify({ detail: '第2页网络抖动' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            }),
          )
        }
        return Promise.resolve(json(resultPage(page2, 'cursor-40', 60)))
      }
      return Promise.resolve(json(resultPage(page3, null, 60)))
    })

    const onStateChange = vi.fn()

    render(
      <KnowledgeExplorerPage
        state={{ releaseId: 'release-a', query: '概念', loadedPages: 3 }}
        onOpenEntry={vi.fn()}
        onReleaseResolved={vi.fn()}
        onStateChange={onStateChange}
        shouldRestoreScroll={false}
      />,
    )

    expect(await screen.findByText('下一批条目没有成功载入')).toBeVisible()
    expect(screen.getByText('已显示 20 条，共 60 条')).toBeVisible()
    expect(onStateChange).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '重试加载' }))

    await screen.findByText('已显示 60 条，共 60 条')
    expectEntries([...page1, ...page2, ...page3])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onStateChange).not.toHaveBeenCalled()
  })

})

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { FullscreenKnowledgeGraphPage, type FullscreenKnowledgeGraphState } from './FullscreenKnowledgeGraphPage'
import type { KnowledgeGraphProjection } from './types'

// Keep the real page, generated SDK and projection. Expose the data that
// would be sent to the renderer so a disabled layer cannot hide stray edges.
vi.mock('./LazyGraphRenderers', () => ({
  ObsidianKnowledgeGraph: ({ projection, onSelectEdge }: {
    projection: KnowledgeGraphProjection
    onSelectEdge: (id: string) => void
  }) => <div data-testid="projection">
    {projection.nodes.map((node) => <span key={node.id}>{node.label}</span>)}
    {projection.edges.map((edge) => (
      <button type="button" key={edge.id} onClick={() => onSelectEdge(edge.id)}>{edge.id}</button>
    ))}
  </div>,
}))

function entry(id: string, title = id + ' 原文', release = 'first') {
  return { knowledge_release_id: release, knowledge_id: id, title, directory_path: [], review_status: 'reviewed' }
}
function candidatePage(id: string, cursor: string | null = null) {
  return {
    knowledge_release_id: 'first', total_count: 2, next_cursor: cursor,
    candidates: [{
      candidate_id: id, source_knowledge_id: 'A', target_knowledge_id: 'B', suggested_relation_type: 'extends',
      direction: 'outbound', evidence_excerpt: '受访者：不要翻译这句原话。', evidence_locator: '录音一 #3',
      trigger_reason: '规则原文', review_status: 'pending', score: 1,
    }],
  }
}

function workspace(initial: FullscreenKnowledgeGraphState) {
  const calls: URL[] = []
  const held = new Map<string, (response: Response) => void>()
  function count(path: string) {
    return calls.filter((url) => url.pathname === '/api/knowledge/' + path).length
  }
  vi.stubGlobal('fetch', (request: Request) => {
    const url = new URL(request.url)
    expect(request.method).toBe('GET')
    calls.push(url)
    const path = url.pathname.replace('/api/knowledge/', '')
    const release = url.searchParams.get('knowledge_release_id')!
    const key = path + ':' + count(path)
    if (path === 'connections') return Promise.resolve(Response.json({ knowledge_release_id: release, connections: [] }))
    if (path === 'relations') return Promise.resolve(Response.json({ knowledge_release_id: release, relations: [], total_count: 0 }))
    if (path === 'entries/A') return Promise.resolve(Response.json(entry('A', '甲：' + release, release)))
    return new Promise<Response>((resolve) => held.set(key, resolve))
  })
  async function respond(key: string, body: object, status = 200) {
    await waitFor(() => expect(held.has(key)).toBe(true))
    await act(async () => {
      held.get(key)!(Response.json(body, { status }))
      held.delete(key)
    })
  }

  let state = { releaseId: 'first', ...initial }
  function page(locale: AppLocale) {
    return (
      <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'zh-CN' ? zh : en }}>
        <FullscreenKnowledgeGraphPage state={state} onStateChange={navigate} entryHref={(id) => '/knowledge/' + id} />
      </AppLocaleContext.Provider>
    )
  }
  const view = render(page('zh-CN'))
  function navigate(changes: Partial<FullscreenKnowledgeGraphState>, locale: AppLocale = 'zh-CN') {
    state = { ...state, ...changes }
    view.rerender(page(locale))
  }
  return { navigate, calls, count, respond }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('invalidates a cleared query, including a later visit with the same text and an out-of-order page', async () => {
  const { navigate, respond, count } = workspace({ query: '访谈' })
  await waitFor(() => expect(count('entries')).toBe(1))
  navigate({ query: undefined })
  expect(screen.getByRole('searchbox')).toHaveValue('')
  expect(screen.queryByText('正在搜索知识条目…')).toBeNull()
  navigate({ query: '访谈' })
  await respond('entries:2', { knowledge_release_id: 'first', entries: [entry('N', '新结果')], next_cursor: 'next' })
  await respond('entries:1', { knowledge_release_id: 'first', entries: [entry('S', '过期结果')] })
  expect(screen.getByText('新结果')).toBeVisible()
  expect(screen.queryByText('过期结果')).toBeNull()
  const more = screen.getByRole('button', { name: '加载更多搜索结果' })
  fireEvent.click(more)
  fireEvent.click(more)
  await respond('entries:3', {}, 503)
  expect(count('entries')).toBe(3)
  expect(screen.getByRole('alert')).toHaveTextContent('知识搜索暂时不可用')
  navigate({}, 'en-US')
  expect(screen.getByRole('alert')).toHaveTextContent('Knowledge search is temporarily unavailable.')
  navigate({})
  expect(count('entries')).toBe(3)
  expect(screen.getByText('新结果')).toBeVisible()
  fireEvent.click(more)
  await respond('entries:4', { knowledge_release_id: 'first', entries: [entry('P', '下一页')] })
  expect(screen.getByText('下一页')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('does not fetch endpoints after hiding candidates, even when the same layer is opened again', async () => {
  const { respond, count } = workspace({ centerId: 'A' })
  await screen.findByRole('heading', { name: '甲：first' })
  fireEvent.click(screen.getByRole('button', { name: '显示候选关系' }))
  await waitFor(() => expect(count('relation-candidates')).toBe(1))
  expect(screen.queryByText('当前中心没有候选关系。')).toBeNull()
  fireEvent.click(screen.getByText('隐藏候选关系'))
  fireEvent.click(screen.getByText('显示候选关系'))
  await respond('relation-candidates:1', candidatePage('obsolete'))
  expect(count('entries/B')).toBe(0)
  await respond('relation-candidates:2', candidatePage('current'))
  await respond('entries/B:1', entry('B'))
  expect(screen.getByTestId('projection')).toHaveTextContent('current')
  expect(screen.queryByText('obsolete')).toBeNull()
  expect(count('entries/B')).toBe(1)
})

it('retains reviewed data but drops a delayed endpoint or candidate page after closing the layer', async () => {
  const { respond, count } = workspace({ centerId: 'A', pendingEnabled: true })
  await respond('relation-candidates:1', candidatePage('stale-hydration'))
  await waitFor(() => expect(count('entries/B')).toBe(1))
  fireEvent.click(screen.getByText('隐藏候选关系'))
  await respond('entries/B:1', entry('B'))
  expect(screen.getByTestId('projection')).toHaveTextContent('甲：first')
  expect(screen.getByTestId('projection')).not.toHaveTextContent('B 原文')
  fireEvent.click(screen.getByText('显示候选关系'))
  await respond('relation-candidates:2', candidatePage('fresh', 'cursor-2'))
  await respond('entries/B:2', entry('B'))
  const more = screen.getByText('加载更多候选关系')
  fireEvent.click(more)
  fireEvent.click(more)
  await waitFor(() => expect(count('relation-candidates')).toBe(3))
  fireEvent.click(screen.getByText('隐藏候选关系'))
  await respond('relation-candidates:3', {}, 503)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText('fresh')).toBeNull()
  expect(screen.getByTestId('projection')).not.toHaveTextContent('B 原文')
  expect(count('relation-candidates')).toBe(3)
})

it('keeps the new release on the same node ID and ignores a stale failure or cursor from an earlier release', async () => {
  const { respond, navigate, count } = workspace({ centerId: 'A', pendingEnabled: true })
  await waitFor(() => expect(count('relation-candidates')).toBe(1))
  navigate({ releaseId: 'second' })
  await respond('relation-candidates:2', { knowledge_release_id: 'second', candidates: [], total_count: 0 })
  await respond('relation-candidates:1', candidatePage('old', 'old-cursor'))
  expect(screen.getByRole('heading', { name: '甲：second' })).toBeVisible()
  expect(screen.getByText('当前中心没有候选关系。')).toBeVisible()
  expect(screen.queryByText('加载更多候选关系')).toBeNull()
  expect(count('entries/B')).toBe(0)
})

it('does not close a new search when a slower center finishes and changes language without another read', async () => {
  const { calls, respond, navigate } = workspace({ centerId: 'B' })
  navigate({ query: '另一组' })
  await respond('entries:1', { knowledge_release_id: 'first', entries: [entry('C', '另一组访谈')] })
  await respond('entries/B:1', entry('B'))
  expect(screen.getByText('另一组访谈')).toBeVisible()
  const total = calls.length
  navigate({}, 'en-US')
  expect(screen.getByRole('searchbox', { name: 'Search knowledge entries' })).toHaveValue('另一组')
  expect(screen.getByRole('link', { name: 'View full entry' })).toHaveAttribute('href', '/knowledge/B')
  expect(screen.getByText('另一组访谈')).toBeVisible()
  expect(calls).toHaveLength(total)
})

it('switches evidence labels, not quoted material, candidate status or rule scores', async () => {
  const { calls, respond, navigate } = workspace({ centerId: 'A', pendingEnabled: true })
  await respond('relation-candidates:1', candidatePage('candidate-01'))
  await respond('entries/B:1', entry('B'))
  fireEvent.click(screen.getByText('candidate-01'))
  expect(screen.getByLabelText('候选关系证据')).toHaveTextContent('受访者：不要翻译这句原话。')
  const total = calls.length
  navigate({}, 'en-US')
  const evidence = screen.getByLabelText('Candidate evidence')
  expect(evidence).toHaveTextContent('candidate · Unreviewed relation')
  expect(evidence).toHaveTextContent('受访者：不要翻译这句原话。')
  expect(evidence).toHaveTextContent('录音一 #3')
  expect(evidence).toHaveTextContent('1.0: deterministic rule match, not a calibrated confidence score.')
  expect(calls).toHaveLength(total)
})

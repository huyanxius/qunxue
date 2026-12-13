import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { KnowledgeGraphWorkspace } from './KnowledgeGraphWorkspace'
import type { KnowledgeGraphFocusEntry, KnowledgeGraphProjection } from './types'

vi.mock('./LazyGraphRenderers', () => ({
  KnowledgeGraph: ({ projection, onExpandNode, onSelectEdge }: {
    projection: KnowledgeGraphProjection
    onExpandNode: (id: string) => void
    onSelectEdge: (id: string) => void
  }) => <div data-testid="renderer">
    <button type="button" onClick={() => onExpandNode('D1')}>Expand D1</button>
    {projection.nodes.map((node) => <span key={node.id}>{node.label}</span>)}
    {projection.edges.map((edge) => (
      <button type="button" key={edge.id} onClick={() => onSelectEdge(edge.id)}>{edge.id}</button>
    ))}
  </div>,
}))

function setup() {
  const calls: URL[] = []
  const held = new Map<string, (value: Response) => void>()
  function count(path: string) {
    return calls.filter((url) => url.pathname === '/api/knowledge/' + path).length
  }
  vi.stubGlobal('fetch', (request: Request) => {
    const url = new URL(request.url)
    expect(request.method).toBe('GET')
    calls.push(url)
    const path = url.pathname.replace('/api/knowledge/', '')
    if (path === 'relations') return Promise.resolve(Response.json({
      knowledge_release_id: url.searchParams.get('knowledge_release_id'), relations: [], total_count: 0,
    }))
    return new Promise<Response>((resolve) => held.set(path + ':' + count(path), resolve))
  })
  async function answer(key: string, body: object, status = 200) {
    await waitFor(() => expect(held.has(key)).toBe(true))
    await act(async () => {
      held.get(key)!(Response.json({ knowledge_release_id: 'first', ...body }, { status }))
      held.delete(key)
    })
  }
  function focus(id: string): KnowledgeGraphFocusEntry {
    return { knowledgeId: id, title: '原文 ' + id, reviewStatus: 'reviewed', directoryPath: [] }
  }
  const a = focus('A')
  const b = focus('B')
  function page(entry: KnowledgeGraphFocusEntry, locale: AppLocale = 'zh-CN', release = 'first') {
    return <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'zh-CN' ? zh : en }}>
      <KnowledgeGraphWorkspace releaseId={release} focusEntry={entry} onSelectKnowledge={() => {}} />
    </AppLocaleContext.Provider>
  }
  const view = render(page(a))
  const visit = (...args: Parameters<typeof page>) => view.rerender(page(...args))
  const enable = () => fireEvent.click(screen.getByRole('button', { name: '开启候选关系' }))
  return { a, b, count, calls, answer, visit, enable }
}

const pending = {
  candidates: [{
    candidate_id: 'candidate-A-C', source_knowledge_id: 'A', target_knowledge_id: 'C',
    evidence_excerpt: '访谈记录原文', suggested_relation_type: 'extends', score: 1,
    evidence_locator: '来源 #3', trigger_reason: '规则原文', producer: 'source-rule', producer_config_version: 'v1',
  }], total_count: 1,
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('stops collecting old candidate pages and ignores a late error, including a return to the same entry', async () => {
  const { a, b, count, answer, visit, enable } = setup()
  enable()
  await waitFor(() => expect(count('relation-candidates')).toBe(1))
  visit(b)
  await answer('relation-candidates:1', { ...pending, next_cursor: 'old' })
  expect(count('relation-candidates')).toBe(1)
  expect(count('entries/C')).toBe(0)
  expect(screen.getByText('当前条目：原文 B')).toBeVisible()
  enable()
  await waitFor(() => expect(count('relation-candidates')).toBe(2))
  visit(a)
  visit(b)
  await answer('relation-candidates:2', {}, 503)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('开启候选关系')).toHaveAttribute('aria-pressed', 'false')
})

it('does not paint an old endpoint on another release or carry directory loading and cursors into it', async () => {
  const { a, calls, count, answer, visit, enable } = setup()
  enable()
  await answer('relation-candidates:1', pending)
  await waitFor(() => expect(count('entries/C')).toBe(1))
  fireEvent.click(screen.getByText('Expand D1'))
  await waitFor(() => expect(count('connections')).toBe(1))
  visit(a, 'zh-CN', 'second')
  await answer('entries/C:1', { knowledge_id: 'C', title: '过期端点' })
  await answer('connections:1', { connections: [], next_cursor: 'old-cursor' })
  expect(screen.getByTestId('renderer')).not.toHaveTextContent('过期端点')
  expect(screen.queryByText('candidate-A-C')).toBeNull()
  fireEvent.click(screen.getByText('Expand D1'))
  await answer('connections:2', { knowledge_release_id: 'second', connections: [] })
  const last = calls.filter((url) => url.pathname.endsWith('/connections')).at(-1)!
  expect(last.searchParams.get('knowledge_release_id')).toBe('second')
  expect(last.searchParams.has('cursor')).toBe(false)
  expect(screen.queryByText(/正在展开/)).toBeNull()
})

it('coalesces attempts, retries an active error, removes hidden endpoints and preserves the original evidence', async () => {
  const { a, calls, count, answer, visit, enable } = setup()
  enable()
  enable()
  await answer('relation-candidates:1', {}, 503)
  expect(count('relation-candidates')).toBe(1)
  expect(screen.getByRole('alert')).toHaveTextContent('候选关系暂时不可用')
  visit(a, 'en-US')
  expect(screen.getByRole('alert')).toHaveTextContent('Candidates are temporarily unavailable.')
  fireEvent.click(screen.getByText('Show candidates'))
  await answer('relation-candidates:2', { ...pending, next_cursor: 'second-page' })
  await answer('relation-candidates:3', { candidates: [], total_count: 1 })
  await answer('entries/C:1', { knowledge_id: 'C', title: '正确端点' })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByText('candidate-A-C'))
  const details = screen.getByLabelText('Candidate details')
  expect(details).toHaveTextContent('访谈记录原文')
  expect(details).toHaveTextContent('来源 #3')
  expect(details).toHaveTextContent('source-rule · v1')
  const reads = calls.length
  visit(a)
  expect(screen.getByLabelText('候选关系详情')).toHaveTextContent('访谈记录原文')
  expect(calls).toHaveLength(reads)
  fireEvent.click(screen.getByText('关闭候选关系'))
  expect(screen.queryByText('candidate-A-C')).toBeNull()
  expect(screen.getByTestId('renderer')).not.toHaveTextContent('正确端点')
  enable()
  await answer('relation-candidates:4', pending)
  expect(screen.getByTestId('renderer')).toHaveTextContent('正确端点')
  expect(count('entries/C')).toBe(1)
  fireEvent.click(screen.getByText('关闭候选关系'))
  enable()
  await answer('relation-candidates:5', { candidates: [], total_count: 0 })
  expect(screen.getByText('候选关系：0 条。它们不是正式知识。')).toBeVisible()
})

it('reports a missing directory path in the active language without inventing a reviewed count', async () => {
  const { b, answer, visit } = setup()
  const entry = { ...b, directoryPath: [{ nodeType: 'dimension' as const, nodeId: 'D1', title: '本体论' }] }
  visit(entry)
  await answer('connections:1', { connections: [] })
  expect(screen.getByRole('alert')).toHaveTextContent('知识结构中缺少 原文 B 的目录路径')
  expect(screen.queryByText('当前条目没有知识关系。')).toBeNull()
  visit(entry, 'en-US')
  expect(screen.getByRole('alert')).toHaveTextContent('Directory path not found for 原文 B.')
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { Fragment, type ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { ResearchDocumentWorkbench } from './ResearchDocumentWorkbench'

vi.mock('./ResearchMapCanvas', () => ({
  ResearchMapCanvas: ({ expandedNodeContent }: { expandedNodeContent: Record<string, ReactNode> }) => (
    <>{Object.entries(expandedNodeContent).map(([id, child]) => <Fragment key={id}>{child}</Fragment>)}</>
  ),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function document(id: string, version: number, actor: 'agent' | 'user' = 'user') {
  return {
    document_id: id, task_id: 'fixture-task', theory_plan_id: 'fixture-plan', knowledge_release_id: 'fixture-release',
    revision_id: id + '-' + version, version, title: id, status: 'draft', actor,
    change_summary: '合成文稿', restored_from_version: null, confirmed_at: null, research_analysis: null,
    created_at: '2026-01-01T00:00:00Z',
    sections: [{ section_id: 'research_question', key: 'research_question', title: '研究问题',
      content: id + ' 合成正文', status: 'reviewed', evidence_refs: [], citation_refs: [] }],
    formatting: { template_id: 'chinese-social-science', csl_style_id: 'china-national-standard-gb-t-7714-2015-author-date', locale: 'zh-CN' },
  }
}

function setup() {
  const a = document('fixture-a', 3)
  const b = document('fixture-b', 3)
  const requestHistory: Array<{ id: string; request: Request; respond: (response: Response) => void }> = []
  const unexpectedWrites: string[] = []
  // Real generated SDK Request with passive synthetic transport. It intentionally
  // ignores abort so the UI guard is exercised even on a late successful reply.
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(input)
    const path = new URL(request.url).pathname
    if (request.method !== 'GET') {
      unexpectedWrites.push(request.method + ' ' + path)
      return Promise.resolve(Response.json({ error: { code: 'fixture_read_only' } }, { status: 405 }))
    }
    if (path === '/api/research-tasks/fixture-task/navigation') return Promise.resolve(Response.json({
      task_id: 'fixture-task', allowed_actions: [], current_match_run_id: null, current_theory_plan_id: null,
      current_framework_id: null, knowledge_release_id: 'fixture-release', resume_path: '/research/fixture-task/framework',
    }))
    if (path === '/api/research-tasks/fixture-task/research-documents') return Promise.resolve(Response.json({ items: [a, b] }))
    const history = /^\/api\/research-documents\/(fixture-[ab])\/versions$/.exec(path)
    if (history) return new Promise<Response>(respond => requestHistory.push({ id: history[1], request, respond }))
    return Promise.resolve(Response.json({ items: [] }))
  }))
  const context = vi.fn()
  const view = (id: string, refreshKey = 0, sessionId = 'fixture-session-a', locale: AppLocale = 'zh-CN') => (
    <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
      <PrivateQuerySessionContext.Provider value={{ sessionId, user: { userId: 'fixture-user' } }}>
        <MemoryRouter initialEntries={['/research/fixture-task/workspace/writing']}>
          <Routes><Route path="/research/:task_id/workspace/writing" element={<ResearchDocumentWorkbench
            embedded workspaceMode="framework" focusDocument initialDocumentId={id} refreshKey={refreshKey}
            onWorkspaceContextChange={context}
          />} /></Routes>
        </MemoryRouter>
      </PrivateQuerySessionContext.Provider>
    </AppLocaleContext.Provider>
  )
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = render(view(a.document_id), {
    wrapper: ({ children }) => <QueryClientProvider client={query}>{children}</QueryClientProvider>,
  })
  async function request(id: string, index: number) {
    await waitFor(() => expect(requestHistory.filter(item => item.id === id)[index]).toBeDefined())
    return requestHistory.filter(item => item.id === id)[index]
  }
  async function complete(pending: Awaited<ReturnType<typeof request>>, items: Array<ReturnType<typeof document>>) {
    await act(async () => pending.respond(Response.json({ items })))
  }
  function visibleRows() {
    const panel = ui.container.querySelector<HTMLDetailsElement>('.document-versions')
    if (!panel) throw new Error('Missing document history control')
    panel.open = true
    return [...panel.querySelectorAll('li')].map((row) =>
      row.querySelector('span')?.textContent + ' | ' + row.querySelector('button')?.textContent)
  }
  return { a, b, ui, view, request, complete, visibleRows, context, requestHistory, unexpectedWrites }
}

it('never renders or offers to restore another document’s history while switching equal numbered revisions', async () => {
  const f = setup()
  const aInitial = await f.request(f.a.document_id, 0)
  await f.complete(aInitial, [f.a, document(f.a.document_id, 1, 'agent')])
  expect(f.visibleRows()).toEqual(['v3 · user | 当前版本', 'v1 · agent | 恢复'])
  f.ui.rerender(f.view(f.a.document_id, 1))
  const aLate = await f.request(f.a.document_id, 1)
  f.ui.rerender(f.view(f.b.document_id, 1))
  const bPending = await f.request(f.b.document_id, 0)
  expect(await screen.findByText('fixture-b 合成正文')).toBeVisible()
  expect(f.context).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: f.b.document_id, documentVersion: 3 }))
  const pending = f.visibleRows()
  const pendingLabel = f.ui.container.querySelector('.document-versions summary')?.textContent
  await f.complete(bPending, [f.b, document(f.b.document_id, 2)])
  const beforeLate = f.visibleRows()
  await f.complete(aLate, [f.a, document(f.a.document_id, 1, 'agent')])
  expect(f.context).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: f.b.document_id, documentVersion: 3 }))
  expect({ pending, pendingLabel, beforeLate, afterLate: f.visibleRows(), transportAborted: aLate.request.signal.aborted, writes: f.unexpectedWrites })
    .toEqual({
      pending: ['v3 · user | 当前版本'],
      pendingLabel: '版本与恢复',
      beforeLate: ['v3 · user | 当前版本', 'v2 · user | 恢复'],
      afterLate: ['v3 · user | 当前版本', 'v2 · user | 恢复'],
      transportAborted: true,
      writes: [],
    })
})

it('discards the earlier generation even when document ID and revision number stay the same', async () => {
  const f = setup()
  const older = await f.request(f.a.document_id, 0)
  f.ui.rerender(f.view(f.a.document_id, 1))
  const newer = await f.request(f.a.document_id, 1)
  await f.complete(newer, [f.a, document(f.a.document_id, 2)])
  const afterNew = f.visibleRows()
  await f.complete(older, [f.a, document(f.a.document_id, 1, 'agent')])
  expect({ afterNew, afterOld: f.visibleRows(), transportAborted: older.request.signal.aborted, writes: f.unexpectedWrites })
    .toEqual({
      afterNew: ['v3 · user | 当前版本', 'v2 · user | 恢复'],
      afterOld: ['v3 · user | 当前版本', 'v2 · user | 恢复'],
      transportAborted: true,
      writes: [],
    })
})

it('scopes reads to the actual account session, even with the same user and selected revision', async () => {
  const f = setup()
  const previous = await f.request(f.a.document_id, 0)
  f.ui.rerender(f.view(f.a.document_id, 0, 'fixture-session-b'))
  const next = await f.request(f.a.document_id, 1)
  expect(f.visibleRows()).toEqual(['v3 · user | 当前版本'])
  await f.complete(next, [f.a, document(f.a.document_id, 2)])
  await f.complete(previous, [f.a, document(f.a.document_id, 1, 'agent')])
  expect(previous.request.signal.aborted).toBe(true)
  expect(f.visibleRows()).toEqual(['v3 · user | 当前版本', 'v2 · user | 恢复'])
  expect(f.unexpectedWrites).toEqual([])
})

it('changes toolbar and history copy with the interface locale without changing the document or its requests', async () => {
  const f = setup()
  const pending = await f.request(f.a.document_id, 0)
  const history = f.ui.container.querySelector<HTMLDetailsElement>('.document-versions')!
  history.open = true
  expect(within(history).getByRole('status')).toHaveTextContent('正在读取历史版本…')

  f.ui.rerender(f.view(f.a.document_id, 0, 'fixture-session-a', 'en-US'))
  const doc = screen.getByRole('region', { name: 'Research document' })
  const toolbar = doc.querySelector('.research-document-node__topbar') as HTMLElement
  const menu = toolbar.querySelector<HTMLDetailsElement>('.document-export-menu')!
  expect(menu.querySelector('summary')).toHaveAccessibleName('Export research document')
  menu.open = true
  expect(within(menu).getAllByRole('button').map(button => button.textContent)).toEqual([
    'Download Markdown', 'Download DOCX', 'Print or save as PDF', 'Download audit JSON',
  ])
  expect(within(toolbar).getByRole('button', { name: 'Confirm version' })).toBeEnabled()
  expect(within(doc).getByRole('combobox', { name: '引用语言' })).toHaveValue('zh-CN')
  expect(within(doc).getByText('fixture-a 合成正文')).toBeVisible()
  expect(within(history).getByRole('status')).toHaveTextContent('Loading version history…')
  expect(f.visibleRows()).toEqual(['v3 · user | Current version'])

  await f.complete(pending, [f.a, document(f.a.document_id, 2, 'agent')])
  expect(within(history).getByText('Version history (2)')).toBeVisible()
  expect(within(history).getByRole('button', { name: 'Current version' })).toBeDisabled()
  expect(within(history).getByRole('button', { name: 'Restore' })).toBeEnabled()
  expect(f.visibleRows()).toEqual(['v3 · user | Current version', 'v2 · agent | Restore'])
  expect(f.requestHistory).toHaveLength(1)
  expect(f.unexpectedWrites).toEqual([])
})

it('localizes unavailable history without offering a restore that was never loaded', async () => {
  const f = setup()
  const pending = await f.request(f.a.document_id, 0)
  f.ui.rerender(f.view(f.a.document_id, 0, 'fixture-session-a', 'en-US'))
  await act(async () => pending.respond(Response.json({ error: { code: 'UNAVAILABLE' } }, { status: 503 })))
  expect(f.visibleRows()).toEqual(['v3 · user | Current version'])
  const history = f.ui.container.querySelector<HTMLDetailsElement>('.document-versions')!
  expect(within(history).getByRole('status')).toHaveTextContent('Could not load version history.')
  expect(within(history).queryByRole('button', { name: 'Restore' })).not.toBeInTheDocument()
  expect(f.unexpectedWrites).toEqual([])
})

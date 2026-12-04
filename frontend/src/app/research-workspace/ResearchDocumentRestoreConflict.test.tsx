import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

function documentSnapshot(id: string, version: number, content = id + ' 现行正文') {
  return {
    document_id: id, task_id: 'restore-task', theory_plan_id: 'fixture-plan', knowledge_release_id: 'fixture-release',
    revision_id: id + '-' + version, version, title: id, status: 'draft', actor: 'user',
    change_summary: '合成版本', restored_from_version: null, confirmed_at: null, research_analysis: null,
    created_at: '2026-01-01T00:00:00Z',
    sections: [{
      section_id: 'research_question', key: 'research_question', title: '研究问题', content,
      status: 'reviewed', evidence_refs: [], citation_refs: [],
    }],
    formatting: {
      template_id: 'chinese-social-science', csl_style_id: 'china-national-standard-gb-t-7714-2015-author-date', locale: 'zh-CN',
    },
  }
}

function refusal(status: 404 | 409) {
  return Response.json({
    error: { code: status === 409 ? 'validation_error' : 'not_found', message: 'private raw fixture diagnostics' },
  }, { status })
}

function setup(locale: AppLocale = 'zh-CN') {
  const a = documentSnapshot('restore-a', 3)
  const b = documentSnapshot('restore-b', 3)
  const writes: Request[] = []
  let handle: { resolve: (value: Response) => void; reject: (error: Error) => void } | undefined
  let docsRead: Promise<Response> | undefined
  let readCount = 0
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(input)
    const path = new URL(request.url).pathname
    if (request.method !== 'GET') {
      writes.push(request)
      return new Promise<Response>((resolve, reject) => { handle = { resolve, reject } })
    }
    if (path === '/api/research-tasks/restore-task/navigation') return Promise.resolve(Response.json({
      task_id: 'restore-task', allowed_actions: [], current_match_run_id: null, current_theory_plan_id: null,
      knowledge_release_id: 'fixture-release', resume_path: '/research/restore-task/framework',
    }))
    if (path === '/api/research-tasks/restore-task/research-documents') {
      readCount += 1
      return docsRead ?? Promise.resolve(Response.json({ items: [a, b] }))
    }
    const history = /^\/api\/research-documents\/(restore-[ab])\/versions$/.exec(path)
    if (history) return Promise.resolve(Response.json({
      items: [documentSnapshot(history[1], 3), documentSnapshot(history[1], 1, '先前正文')],
    }))
    if (path.endsWith('/completion-gate')) return Promise.resolve(Response.json({
      checks: [], blockers: [], ready: false, pending_proposal_count: 0,
    }))
    return Promise.resolve(Response.json({ items: [] }))
  }))
  const view = (documentId = a.document_id, sessionId = 'local-session-a', userId = 'local-user-a') => (
    <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
      <PrivateQuerySessionContext.Provider value={{ sessionId, user: { userId } }}>
        <MemoryRouter initialEntries={['/research/restore-task/workspace/writing']}>
          <Routes><Route path="/research/:task_id/workspace/writing" element={<ResearchDocumentWorkbench
            embedded workspaceMode="framework" focusDocument initialDocumentId={documentId}
          />} /></Routes>
        </MemoryRouter>
      </PrivateQuerySessionContext.Provider>
    </AppLocaleContext.Provider>
  )
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = render(view(), {
    wrapper: ({ children }) => <QueryClientProvider client={query}>{children}</QueryClientProvider>,
  })
  const history = () => ui.container.querySelector<HTMLDetailsElement>('.document-versions')!
  const alerts = () => ui.container.querySelectorAll('.research-document-node p[role="alert"]')
  async function restore() {
    await waitFor(() => expect(history()).toBeInTheDocument())
    history().open = true
    fireEvent.click(await within(history()).findByRole('button', { name: locale === 'en-US' ? 'Restore' : '恢复' }))
    await waitFor(() => expect(handle).toBeDefined())
    const current = handle!
    handle = undefined
    return current
  }
  function holdReads() {
    let release!: (value: Response) => void
    docsRead = new Promise<Response>(resolve => { release = resolve })
    return () => {
      docsRead = undefined
      release(Response.json({ items: [a, b] }))
    }
  }
  return { a, b, writes, ui, view, history, alerts, restore, holdReads, reads: () => readCount }
}

it.each([
  ['zh-CN', '未恢复：文稿已更新。请查看最新版本后再试。'],
  ['en-US', 'Version not restored: the document has been updated. Review the latest version before retrying.'],
] as const)('reports a real 409 on the originating view in %s without sending another operation', async (locale, expected) => {
  const f = setup(locale)
  const pending = await f.restore()
  const write = f.writes[0]
  expect(new URL(write.url).pathname).toBe('/api/research-documents/restore-a/restore')
  expect(write.method).toBe('POST')
  expect(write.headers.get('Idempotency-Key')).toBeTruthy()
  expect(await write.text()).toBe('{"source_version":1,"expected_version":3,"reason":"恢复到第 1 版"}')
  await act(async () => pending.resolve(refusal(409)))
  expect(f.alerts()).toHaveLength(1)
  expect(f.alerts()[0]).toHaveTextContent(expected)
  expect(screen.queryByText('private raw fixture diagnostics')).not.toBeInTheDocument()
  expect(within(f.history()).getByRole('button', { name: locale === 'en-US' ? 'Current version' : '当前版本' })).toBeDisabled()
  expect(f.writes).toHaveLength(1)
  expect(f.reads()).toBe(1)

  const retry = await f.restore()
  await act(async () => retry.resolve(Response.json(documentSnapshot(f.a.document_id, 4, '确实恢复的正文'))))
  expect(f.alerts()).toHaveLength(0)
  expect(await screen.findByText('确实恢复的正文')).toBeVisible()
  expect(f.writes).toHaveLength(2)
})

it.each(['unowned', 'network'] as const)('does not imply a stale-version conflict for %s failures', async (outcome) => {
  const f = setup()
  const pending = await f.restore()
  await act(async () => outcome === 'unowned' ? pending.resolve(refusal(404)) : pending.reject(new TypeError('private transport diagnostics')))
  expect(f.alerts()).toHaveLength(1)
  expect(f.alerts()[0]).toHaveTextContent('未能恢复该版本。请检查访问权限或稍后再试。')
  expect(screen.queryByText(/private (raw fixture|transport) diagnostics/)).not.toBeInTheDocument()
  expect(f.writes).toHaveLength(1)
})

it.each([
  ['other document', 'restore-b', 'local-session-a', 'local-user-a'],
  ['same user new session', 'restore-a', 'local-session-b', 'local-user-a'],
  ['different account', 'restore-a', 'local-session-b', 'local-user-b'],
] as const)('does not show a late failed action after changing to %s', async (_scope, documentId, sessionId, userId) => {
  const f = setup()
  const pending = await f.restore()
  f.ui.rerender(f.view(documentId, sessionId, userId))
  await waitFor(() => expect(f.reads()).toBeGreaterThan(1))
  expect(await screen.findByText(documentId + ' 现行正文')).toBeVisible()
  await act(async () => pending.resolve(refusal(409)))
  expect(f.alerts()).toHaveLength(0)
  expect(f.writes).toHaveLength(1)
})

it('drops already-visible feedback on a new session and does not revive it on return', async () => {
  const f = setup()
  const pending = await f.restore()
  await act(async () => pending.resolve(refusal(409)))
  expect(f.alerts()).toHaveLength(1)
  f.ui.rerender(f.view(f.a.document_id, 'local-session-b'))
  expect(f.alerts()).toHaveLength(0)
  f.ui.rerender(f.view())
  expect(await screen.findByText(f.a.document_id + ' 现行正文')).toBeVisible()
  expect(f.alerts()).toHaveLength(0)
  expect(f.writes).toHaveLength(1)
})

it('does not revive a reply after A → B → A before B has loaded', async () => {
  const f = setup()
  const pending = await f.restore()
  const release = f.holdReads()
  f.ui.rerender(f.view(f.b.document_id))
  await waitFor(() => expect(f.reads()).toBeGreaterThan(1))
  f.ui.rerender(f.view())
  await act(async () => release())
  expect(await screen.findByText(f.a.document_id + ' 现行正文')).toBeVisible()
  await act(async () => pending.resolve(refusal(409)))
  expect(f.alerts()).toHaveLength(0)
  expect(f.writes).toHaveLength(1)
})

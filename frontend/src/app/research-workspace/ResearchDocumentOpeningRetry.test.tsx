import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Fragment, type ReactNode } from 'react'
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { createDocumentDraftRuntime, draftPrincipal } from './documentDraftRuntime'
import { ResearchDocumentDraftContext } from './researchDocumentDraftContext'
import { ResearchDocumentWorkbench } from './ResearchDocumentWorkbench'

vi.mock('./M5ResearchDeliveryController', () => ({ M5ResearchDeliveryController: () => null }))
vi.mock('./ResearchMapCanvas', () => ({
  ResearchMapCanvas: ({ expandedNodeContent }: { expandedNodeContent: Record<string, ReactNode> }) => (
    <>{Object.entries(expandedNodeContent).map(([id, child]) => <Fragment key={id}>{child}</Fragment>)}</>
  ),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const taskA = 'opening-a'
const taskB = 'opening-b'
const route = (taskId: string) => '/research/' + taskId + '/workspace/writing?document_id=' + taskId + '-doc&section_id=research_question&version=3#keep-anchor'
const initialFailure = () => Response.json({ error: { code: 'fixture_failure', message: 'private-fixture-failure-detail' } }, { status: 503 })
const userId = 'retry-user'
const sessionId = 'retry-session'
const sectionId = 'research_question'
const principal = draftPrincipal(userId, sessionId)

function gate<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const fixtureDocument = (taskId: string) => ({
  task_id: taskId, document_id: taskId + '-doc', theory_plan_id: taskId + '-theory', knowledge_release_id: 'fixture-release',
  version: 3, revision_id: taskId + '-revision-3', title: taskId, status: 'draft', actor: 'user',
  change_summary: '合成正文', restored_from_version: null, confirmed_at: null, research_analysis: null,
  created_at: '2026-01-01T00:00:00Z',
  formatting: { template_id: 'chinese-social-science', csl_style_id: 'china-national-standard-gb-t-7714-2015-author-date', locale: 'zh-CN' },
  sections: [{ section_id: sectionId, key: sectionId, title: taskId === taskA ? '项目 A 正文' : '项目 B 正文',
    content: taskId + ' 固定版本正文', status: 'reviewed', evidence_refs: [], citation_refs: [] }],
})

function RouteProbe() {
  const { pathname, search, hash } = useLocation()
  return <output aria-label="当前地址">{pathname}{search}{hash}</output>
}

function setup({ locale = 'zh-CN', stagedRetry, optionalProposals, seedDraft = false }: {
  locale?: AppLocale
  stagedRetry?: Promise<Response>
  optionalProposals?: Promise<Response>
  seedDraft?: boolean
} = {}) {
  const actualReads: Request[] = []
  const writes: string[] = []
  const a = fixtureDocument(taskA)
  const b = fixtureDocument(taskB)
  const localDrafts = createDocumentDraftRuntime()
  const scope = { principal, taskId: taskA, documentId: a.document_id, sectionId }
  localDrafts.activate(principal)
  if (seedDraft) localDrafts.capture(scope, { version: a.version, revisionId: a.revision_id }, '本地草稿原文保持', Symbol('earlier editor'))
  vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const path = new URL(request.url).pathname
    if (request.method !== 'GET') {
      writes.push(path)
      return Response.json({ error: { code: 'fixture_read_only' } }, { status: 405 })
    }
    const matched = /^\/api\/research-tasks\/(opening-[ab])\/(.+)$/.exec(path)
    if (matched) {
      const [, taskId, endpoint] = matched
      const doc = taskId === taskA ? a : b
      if (endpoint === 'navigation') return Response.json({
        task_id: taskId, current_framework_id: doc.document_id, current_theory_plan_id: doc.theory_plan_id,
        knowledge_release_id: doc.knowledge_release_id, resume_path: route(taskId), allowed_actions: [],
      })
      if (endpoint === 'research-documents') {
        actualReads.push(request)
        if (taskId === taskA) {
          const count = actualReads.filter(read => new URL(read.url).pathname.includes(taskA)).length
          if (count === 1) return initialFailure()
          if (count === 2 && stagedRetry) return stagedRetry
        }
        return Response.json({ items: [doc] })
      }
      if (endpoint === 'research-document-proposals' && taskId === taskA && optionalProposals) return optionalProposals
    }
    if (path.endsWith('/versions')) return Response.json({ items: [path.includes(taskA) ? a : b] })
    return Response.json({ items: [] })
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
      <QueryClientProvider client={client}>
        <PrivateQuerySessionContext.Provider value={{ sessionId, user: { userId } }}>
          <ResearchDocumentDraftContext.Provider value={localDrafts}>
            <MemoryRouter initialEntries={[route(taskA)]}>
              <Link to={route(taskB)}>切换项目</Link>
              <RouteProbe />
              <Routes>
                <Route path="/research/:task_id/workspace/writing" element={<ResearchDocumentWorkbench embedded workspaceMode="framework" focusDocument />} />
              </Routes>
            </MemoryRouter>
          </ResearchDocumentDraftContext.Provider>
        </PrivateQuerySessionContext.Provider>
      </QueryClientProvider>
    </AppLocaleContext.Provider>,
  )
  return { actualReads, writes, localDrafts, scope }
}

it('retries exactly one read per focused activation, restores focus on another failure, and keeps the address', async () => {
  const secondRead = gate<Response>()
  const { actualReads, writes } = setup({ stagedRetry: secondRead.promise })
  const button = await screen.findByRole('button', { name: '重试打开文稿' })
  expect(button).toHaveFocus()
  expect(screen.queryByText('private-fixture-failure-detail')).not.toBeInTheDocument()
  act(() => { button.click(); button.click() })
  await waitFor(() => expect(actualReads).toHaveLength(2))
  expect(screen.queryByRole('button', { name: '重试打开文稿' })).not.toBeInTheDocument()
  await act(async () => { secondRead.resolve(initialFailure()) })
  const currentRetry = await screen.findByRole('button', { name: '重试打开文稿' })
  expect(currentRetry).toHaveFocus()
  fireEvent.click(currentRetry)
  await screen.findByRole('button', { name: '研究章节：项目 A 正文' })
  await waitFor(() => expect(screen.queryByRole('button', { name: '重试打开文稿' })).not.toBeInTheDocument())
  expect(actualReads).toHaveLength(3)
  expect(screen.getByLabelText('当前地址').textContent).toBe(route(taskA))
  expect(writes).toEqual([])
})

it('aborts a held opening retry when its route changes and ignores its stale completion', async () => {
  const old = gate<Response>()
  const { actualReads, writes } = setup({ locale: 'en-US', stagedRetry: old.promise })
  const button = await screen.findByRole('button', { name: 'Retry opening the document' })
  fireEvent.click(button)
  await waitFor(() => expect(actualReads).toHaveLength(2))
  const previousRequest = actualReads[1]
  expect(previousRequest.signal.aborted).toBe(false)
  fireEvent.click(screen.getByRole('link', { name: '切换项目' }))
  await screen.findByRole('button', { name: '研究章节：项目 B 正文' })
  expect(previousRequest.signal.aborted).toBe(true)
  await act(async () => { old.resolve(initialFailure()) })
  expect(screen.getByRole('button', { name: '研究章节：项目 B 正文' })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Retry opening the document' })).not.toBeInTheDocument()
  expect(screen.getByLabelText('当前地址').textContent).toBe(route(taskB))
  expect(actualReads).toHaveLength(3)
  expect(writes).toEqual([])
})

it('keeps the exact local draft when required reads recover and optional suggestions fail afterwards', async () => {
  const proposals = gate<Response>()
  const fixture = setup({ optionalProposals: proposals.promise, seedDraft: true })
  const original = fixture.localDrafts.read(fixture.scope)
  fireEvent.click(await screen.findByRole('button', { name: '重试打开文稿' }))
  const recover = await screen.findByRole('button', { name: '恢复本节草稿' })
  expect(fixture.localDrafts.read(fixture.scope)).toBe(original)
  await act(async () => { proposals.resolve(new Response('invalid fixture JSON', { headers: { 'content-type': 'application/json' } })) })
  expect(recover).toBeVisible()
  expect(screen.queryByRole('button', { name: '重试打开文稿' })).not.toBeInTheDocument()
  expect(fixture.localDrafts.read(fixture.scope)).toBe(original)
  expect(original?.content).toBe('本地草稿原文保持')
  expect(fixture.writes).toEqual([])
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { apiClient } from '../api/client'
import { subscribeToSessionRejected } from '../api/sessionEvents'
import { ResearchDocumentWorkbench } from '../app/research-workspace/ResearchDocumentWorkbench'
import { AccountProvider, useAccount } from '../modules/account'

const task = 'confirmation-scope'
const path = '/api/research-tasks/' + task
const documentPath = '/api/research-documents/owned-document'
const confirmation = documentPath + '/confirm'
const workspace = '/research/' + task + '/workspace/writing'
const a = 'first-confirmation-session'
const b = 'second-confirmation-session'
const date = '2026-12-01T00:00:00Z'
const draft = {
  document_id: 'owned-document', task_id: task, theory_plan_id: 'theory-a',
  knowledge_release_id: 'fixture-release', revision_id: 'draft-7', version: 7,
  title: '合成文稿', status: 'draft', actor: 'user', change_summary: '合成稿',
  restored_from_version: null, confirmed_at: null, research_analysis: null, created_at: date,
  sections: [{ section_id: 'research_question', key: 'research_question', title: '研究问题',
    content: '合成正文，仅用于审批测试。', status: 'reviewed', evidence_refs: [], citation_refs: [] }],
  formatting: { template_id: 'chinese-social-science', csl_style_id: 'china-national-standard-gb-t-7714-2015-author-date', locale: 'zh-CN' },
}
const confirmed = { ...draft, status: 'confirmed', version: 8, revision_id: 'confirmed-8', confirmed_at: date }
const navigation = {
  task_id: task, current_theory_plan_id: draft.theory_plan_id, current_framework_id: draft.document_id,
  current_match_run_id: null, allowed_actions: [], knowledge_release_id: draft.knowledge_release_id,
  resume_path: workspace, conversation_id: null,
}
const uuid = '41111111-1111-4111-8111-111111111111'
const validResponse = () => Response.json(confirmed, { headers: { 'X-Request-ID': uuid } })
const expiredResponse = () => Response.json({ error: { code: 'unauthenticated' } }, {
  status: 401, headers: { 'X-Request-ID': uuid },
})

function deferred<T>() {
  let release!: (value: T) => void
  const value = new Promise<T>((done) => { release = done })
  return { value, release }
}

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanup()
  for (const stop of cleanups.splice(0).reverse()) stop()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

const entries = ['确认版本', '完成研究'] as const
type Entry = typeof entries[number]

function setup({ pauseBeforeDispatch = false }: { pauseBeforeDispatch?: boolean } = {}) {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const pending = deferred<Response>()
  const beforeDispatch = deferred<void>()
  const writes: { request: Request; body: unknown; key: string | null }[] = []
  const built: Request[] = []
  const receipts: string[] = []
  const navigations: string[] = []
  let session = a
  let latest = draft

  const interceptor = apiClient.interceptors.request.use(async (request) => {
    if (new URL(request.url).pathname === confirmation && request.method === 'POST') {
      built.push(request)
      if (pauseBeforeDispatch) await beforeDispatch.value
    }
    return request
  })
  const logResponse = apiClient.interceptors.response.use((response, request) => {
    if (new URL(request.url).pathname === confirmation && request.method === 'POST') {
      receipts.push(response.headers.get('X-Request-ID') ?? '')
    }
    return response
  })
  cleanups.push(() => {
    beforeDispatch.release()
    pending.release(expiredResponse())
    apiClient.interceptors.request.eject(interceptor)
    apiClient.interceptors.response.eject(logResponse)
    query.clear()
  })
  const notify = vi.fn()
  cleanups.push(subscribeToSessionRejected(notify))

  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url).pathname
    if (request.method === 'POST' && url === confirmation) {
      writes.push({ request, body: await request.json(), key: request.headers.get('Idempotency-Key') })
      return pending.value
    }
    if (request.method !== 'GET') throw new Error('Unexpected fixture mutation: ' + url)
    if (url === '/api/session') return Response.json({
      session_id: session, expires_at: '2030-01-01T00:00:00Z', version: 1, status: 'active',
      user: { user_id: session === a ? 'synthetic-owner' : 'other-user',
        email: 'test@example.invalid', display_name: '合成用户' },
    })
    if (url === path + '/navigation') {
      navigations.push(session)
      if (session !== a) return Response.json({ error: { code: 'not_found' } }, { status: 404 })
      return Response.json(navigation)
    }
    if (url === path + '/research-documents') return Response.json({ items: [latest] })
    if (url === documentPath + '/versions') return Response.json({
      items: latest.version === draft.version ? [draft] : [latest, draft],
    })
    if (url === documentPath + '/completion-gate') return Response.json({
      document_id: draft.document_id, version: latest.version, ready: true,
      pending_proposal_count: 0, blockers: [], checks: [],
    })
    return Response.json({ items: [] })
  })

  function Host() {
    const { sessionState, retrySession } = useAccount()
    return <>
      <output aria-label="当前测试会话">{sessionState.status === 'authenticated'
        ? sessionState.session.sessionId : sessionState.status}</output>
      <button type="button" onClick={() => { session = b; retrySession() }}>接续另一会话</button>
      {sessionState.status === 'authenticated' && sessionState.session.sessionId === a
        ? <ResearchDocumentWorkbench embedded workspaceMode="framework" focusDocument
            initialDocumentId={draft.document_id} />
        : null}
    </>
  }

  render(<QueryClientProvider client={query}><AccountProvider><MemoryRouter initialEntries={[workspace]}>
    <Routes><Route path="/research/:task_id/workspace/:tool" element={<Host />} /></Routes>
  </MemoryRouter></AccountProvider></QueryClientProvider>)

  const visible = () => screen.getByLabelText('当前测试会话').textContent
  const switchAccount = () => fireEvent.click(screen.getByRole('button', { name: '接续另一会话' }))

  async function start(entry: Entry, wire = true) {
    // Opening/history reads settle before either button is exercised.
    await waitFor(() => expect(screen.getByRole('button', { name: '完成研究' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: entry }))
    await waitFor(() => expect(built).toHaveLength(1))
    if (wire) {
      await waitFor(() => expect(writes).toHaveLength(1))
      expect(writes[0].body).toEqual({ expected_version: 7 })
      expect(writes[0].key).toBeTruthy()
      expect(writes[0].request.credentials).toBe('include')
    }
  }

  function releaseWhenCachePublishesReplacement(status: 200 | 401) {
    const observed: { stillShowingOld: boolean; sdkRetired: boolean; wireAborted: boolean }[] = []
    const stop = query.getQueryCache().subscribe(event => {
      if (observed.length || event.type !== 'updated' || event.query.queryKey.join('/') !== 'account/session'
        || (event.query.state.data as { sessionId?: string } | undefined)?.sessionId !== b) return
      observed.push({
        stillShowingOld: visible() === a, sdkRetired: built[0].signal.aborted,
        wireAborted: writes[0].request.signal.aborted,
      })
      if (status === 200) latest = confirmed
      pending.release(status === 401 ? expiredResponse() : validResponse())
    })
    cleanups.push(stop)
    return observed
  }

  return { beforeDispatch, built, receipts, notify, navigations, writes, visible, start, switchAccount, pending,
    releaseWhenCachePublishesReplacement, completeCurrent() { latest = confirmed; pending.release(validResponse()) } }
}

it.each(entries)('ignores a 401 from the retired %s response before the new session reaches the view', async (entry) => {
  const f = setup()
  await f.start(entry)
  const observed = f.releaseWhenCachePublishesReplacement(401)
  await act(async () => { f.switchAccount() })
  await waitFor(() => expect(f.receipts).toEqual([uuid]))
  expect(observed).toEqual([{ stillShowingOld: true, sdkRetired: true, wireAborted: false }])
  expect(f.visible()).toBe(b)
  expect(f.notify).not.toHaveBeenCalled()
  expect(f.writes).toHaveLength(1)
})

it.each(entries)('does not dispatch a %s prepared before its owner retires', async (entry) => {
  const f = setup({ pauseBeforeDispatch: true })
  await f.start(entry, false)
  expect(f.writes).toEqual([])
  expect(f.built[0].signal.aborted).toBe(false)
  await act(async () => { f.switchAccount() })
  await waitFor(() => expect(f.visible()).toBe(b))
  expect(f.built[0].signal.aborted).toBe(true)
  await act(async () => { f.beforeDispatch.release() })
  expect(f.writes).toEqual([])
  expect(f.receipts).toEqual([])
  expect(f.notify).not.toHaveBeenCalled()
})

it.each(entries)('does not consume a late successful %s in the replacement view', async (entry) => {
  const f = setup()
  await f.start(entry)
  const observations = f.releaseWhenCachePublishesReplacement(200)
  await act(async () => { f.switchAccount() })
  await waitFor(() => expect(f.receipts).toEqual([uuid]))
  expect(observations).toEqual([{ stillShowingOld: true, sdkRetired: true, wireAborted: false }])
  expect(f.visible()).toBe(b)
  expect(f.navigations).not.toContain(b)
  expect(f.writes).toHaveLength(1)
})

it.each(entries)('preserves a genuinely current 401 from %s', async (entry) => {
  const f = setup()
  await f.start(entry)
  await act(async () => { f.pending.release(expiredResponse()) })
  await waitFor(() => expect(f.visible()).toBe('expired'))
  expect(f.notify).toHaveBeenCalledTimes(1)
  expect(f.receipts).toEqual([uuid])
  expect(f.writes).toHaveLength(1)
})

it('still resumes the original workspace after a current toolbar confirmation', async () => {
  const f = setup()
  await f.start('确认版本')
  const before = f.navigations.length
  await act(async () => { f.completeCurrent() })
  await waitFor(() => expect(f.navigations.length - before).toBe(1))
  expect(f.navigations.at(-1)).toBe(a)
  expect(f.visible()).toBe(a)
  expect(f.writes).toHaveLength(1)
  expect(f.receipts).toEqual([uuid])
})

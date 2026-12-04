import type { Editor } from '@tiptap/core'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Fragment, type ReactNode } from 'react'
import { Link, MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { AccountProvider, useAccount } from '../../modules/account'
import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { ResearchDocumentDraftProvider } from './ResearchDocumentDraftProvider'
import { ResearchDocumentWorkbench } from './ResearchDocumentWorkbench'
import { ResearchProjectWorkspacePage } from './ResearchProjectWorkspacePage'
import type { M5RevisionReceipt } from './useM5DeliveryReads'

vi.mock('../agent/ResearchAgentConversationPage', () => ({ ResearchAgentConversationPage: () => null }))
vi.mock('./M5ResearchDeliveryController', () => ({
  M5ResearchDeliveryController: ({ receipt, scope, displayed }: {
    receipt: M5RevisionReceipt | null; scope: M5RevisionReceipt['scope']; displayed: { revisionId: string; version: number } | null
  }) => (
    receipt?.scope === scope && displayed?.revisionId === receipt.document.revisionId && displayed.version === receipt.document.version ? <output aria-label="交付确认凭据">{receipt.document.documentId}:{receipt.document.version}</output> : null
  ),
}))
vi.mock('./ResearchMapCanvas', () => ({
  ResearchMapCanvas: ({ expandedNodeContent }: { expandedNodeContent: Record<string, ReactNode> }) => (
    <>{Object.entries(expandedNodeContent).map(([id, child]) => <Fragment key={id}>{child}</Fragment>)}</>
  ),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

const taskId = 'two-documents'
const workspace = '/research/' + taskId + '/workspace/'
const taskPath = '/api/research-tasks/' + taskId

function LocationProbe() {
  const { pathname, search } = useLocation()
  return <output aria-label="当前地址">{pathname}{search}</output>
}

function document(id: string, plan: string) {
  return {
    document_id: id, task_id: taskId, theory_plan_id: plan, knowledge_release_id: 'fixture-release',
    revision_id: id + '-3', version: 3, title: id, status: 'draft', actor: 'user',
    change_summary: '合成稿', restored_from_version: null, confirmed_at: null, research_analysis: null,
    created_at: '2026-01-01T00:00:00Z',
    sections: [{ section_id: 'research_question', key: 'research_question', title: '研究问题',
      content: id + ' 合成正文', status: 'reviewed', evidence_refs: [], citation_refs: [] }],
    formatting: { template_id: 'chinese-social-science', csl_style_id: 'china-national-standard-gb-t-7714-2015-author-date', locale: 'zh-CN' },
  }
}

const privateFailureDetails = 'Fixture-only document and source identifiers'
const citationGuidance = /请检查关键判断的引用/
const neutralFailure = '未能确认此版本。请查看当前文稿和完成检查后再试。'
const inaccessibleFailure = '无法确认此版本。请检查登录状态或访问权限后再试。'

type ConfirmationFixture = 'matching' | 'wrong-theory' | 'wrong-version' | {
  rejection: { status: number; code: string }
  diagnostic?: 'matching' | 'newer' | 'foreign' | 'failed' | 'not-provenance' | 'held'
}

// Draft recovery is only mounted after authentication in the application.
function AuthenticatedDraftWorkspace({ children }: { children: ReactNode }) {
  const { sessionState } = useAccount()
  return sessionState.status === 'authenticated' ? children : null
}

function setup(initialTool: 'writing' | 'theory', standalone = false, holdInitialProposals = false, withDraftRecovery = false,
  confirmAs?: ConfirmationFixture, draftRace = false) {
  const a = document('draft-a', 'theory-a')
  const b = document('draft-b', 'theory-b')
  const task = {
    task_id: taskId, entry_mode: 'existing_research', entry_type: 'direct_input', last_central_tool: 'framework',
    lifecycle_status: 'active', project_title: '合成项目', status: 'framework_draft', version: 1, allowed_actions: [],
  }
  const nav = {
    ...task, allowed_actions: [], current_match_run_id: null, current_theory_plan_id: confirmAs || draftRace ? a.theory_plan_id : b.theory_plan_id,
    current_framework_id: a.document_id, knowledge_release_id: a.knowledge_release_id, resume_path: '/research/' + taskId + '/framework',
  }
  const items = { items: [a, b] }
  let saved = a
  let currentAvailable = true
  let refreshKey = 0
  let reads = 0
  let held = 0
  let gate: Promise<void> | null = null
  const mutations: string[] = []
  const confirmationVersions: number[] = []
  const diagnosticRequests: Request[] = []
  const diagnosticDocument = (result: Exclude<Exclude<ConfirmationFixture, string>['diagnostic'], 'held'>) => Response.json({
    document_id: result === 'foreign' ? b.document_id : a.document_id, version: result === 'newer' ? 4 : 3,
    ready: false, blockers: [privateFailureDetails], pending_proposal_count: 0,
    checks: [{ code: result === 'not-provenance' ? 'delivery_package' : 'critical_provenance', label: 'Fixture',
      passed: false, detail: privateFailureDetails }],
  })
  let finishDiagnostic!: (response: Response) => void
  const pendingDiagnostic = new Promise<Response>(resolve => { finishDiagnostic = resolve })
  const sessionReads: RequestCache[] = []
  let authenticatedSessionId = 'fixture-session'
  let heldProposalRequest: Request | null = null
  let releaseProposals!: (value: Response) => void
  const pendingProposals = new Promise<Response>(resolve => { releaseProposals = resolve })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(input)
    const path = new URL(request.url).pathname
    if (request.method !== 'GET') {
      mutations.push(request.method + ' ' + path)
      if (draftRace && request.method === 'PATCH' && path === '/api/research-documents/draft-a') {
        const body = await request.json()
        expect(body.expected_version).toBe(saved.version)
        saved = { ...saved, version: saved.version + 1, revision_id: 'draft-a-' + (saved.version + 1), sections: body.sections }
        return Response.json(saved)
      }
      if (confirmAs && request.method === 'POST' && path === '/api/research-documents/draft-a/confirm') {
        confirmationVersions.push((await request.json()).expected_version)
        if (typeof confirmAs === 'object') {
          return Response.json({ error: { code: confirmAs.rejection.code, message: privateFailureDetails } },
            { status: confirmAs.rejection.status })
        }
        return Response.json({
          ...a, status: 'confirmed', revision_id: 'draft-a-4',
          theory_plan_id: confirmAs === 'wrong-theory' ? b.theory_plan_id : a.theory_plan_id,
          version: confirmAs === 'wrong-version' ? 5 : 4,
        })
      }
      return Response.json({ error: { code: 'fixture_read_only' } }, { status: 405 })
    }
    if (path === '/api/research-documents/draft-a/completion-gate' && typeof confirmAs === 'object') {
      diagnosticRequests.push(request)
      if (confirmAs.diagnostic === 'held') return pendingDiagnostic
      if (confirmAs.diagnostic === 'failed') return Response.json({ error: { code: 'fixture_unavailable' } }, { status: 503 })
      return diagnosticDocument(confirmAs.diagnostic)
    }
    if (path === '/api/session') {
      sessionReads.push(request.cache)
      return Response.json({ session_id: authenticatedSessionId, expires_at: '2030-01-01T00:00:00Z',
        version: 1, status: 'active', allowed_actions: ['logout'],
        user: { user_id: 'fixture-user', email: 'test@example.invalid', display_name: '合成用户' } })
    }
    if (path === taskPath) return Response.json(task)
    if (path === taskPath + '/navigation') return Response.json(nav)
    if (path === taskPath + '/research-document-proposals' && holdInitialProposals && !heldProposalRequest) {
      heldProposalRequest = request
      return pendingProposals
    }
    if (path === taskPath + '/research-documents') {
      reads += 1
      const snapshot = draftRace ? { items: currentAvailable ? [saved, b] : [] } : items
      if (gate) { held += 1; await gate }
      return Response.json(snapshot)
    }
    return Response.json({ items: [] })
  }))
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const workspaceRouter = () => (
    <MemoryRouter initialEntries={[workspace + initialTool + '?document_id=' + (initialTool === 'writing' ? a.document_id : b.document_id) + '&section_id=research_question&version=3']}>
      <Routes>
        <Route path="/research/:task_id/workspace/:tool" element={standalone
          ? <ResearchDocumentWorkbench embedded workspaceMode="framework" focusDocument initialDocumentId={a.document_id} userId="fixture-user" refreshKey={refreshKey} />
          : <ResearchProjectWorkspacePage userId="fixture-user" />} />
      </Routes>
      <Link to={workspace + 'writing?document_id=draft-b&section_id=research_question&version=3'}>乙稿测试深链</Link>
      <LocationProbe />
    </MemoryRouter>
  )
  const app = (sessionId: string) => (
    <QueryClientProvider client={query}>
      {withDraftRecovery
        ? (
          <AccountProvider>
            <ResearchDocumentDraftProvider>
              <AuthenticatedDraftWorkspace>{workspaceRouter()}</AuthenticatedDraftWorkspace>
            </ResearchDocumentDraftProvider>
          </AccountProvider>
        )
        : <PrivateQuerySessionContext.Provider value={{ sessionId, user: { userId: 'fixture-user' } }}>
          {workspaceRouter()}
        </PrivateQuerySessionContext.Provider>}
    </QueryClientProvider>
  )
  const view = render(app('fixture-session'))
  const address = () => screen.getByLabelText('当前地址').textContent
  const routeDoc = () => new URL(address() ?? '', 'http://localhost').searchParams.get('document_id')
  const hold = () => {
    let resume!: () => void
    gate = new Promise<void>(resolve => { resume = resolve })
    return async () => { await act(async () => { gate = null; resume() }) }
  }
  const awaitReady = async () => {
    await screen.findByRole('heading', { name: '研究文档正文' }, { timeout: 4000 })
  }
  return {
    address, routeDoc, hold, awaitReady, rotateSession: () => view.rerender(app('fixture-new-session')),
    sessionReads: () => sessionReads.length, sessionRequestModes: () => sessionReads, rotateCookie: () => { authenticatedSessionId = 'fixture-replacement-session' },
    reads: () => reads, held: () => held, mutations, confirmationVersions, heldProposalRequest: () => heldProposalRequest, releaseProposals,
    diagnosticRequests, finishDiagnostic, diagnosticDocument,
    refresh: () => { refreshKey += 1; view.rerender(app('fixture-session')) },
    advanceCurrent: () => {
      saved = { ...saved, version: saved.version + 1, revision_id: 'draft-a-' + (saved.version + 1),
        sections: saved.sections.map(section => ({ ...section, content: '服务器上更新的正文' })) }
    },
    removeCurrent: () => { currentAvailable = false },
  }
}

it.each([
  ['writing', '理论', 'theory', 'draft-b'],
  ['theory', '文稿', 'writing', 'draft-a'],
] as const)('does not pin the outgoing draft on the %s workspace tool transition', async (start, button, target, draft) => {
  const f = setup(start)
  await f.awaitReady()
  const before = f.reads()
  const release = f.hold()
  fireEvent.click(within(screen.getByRole('navigation', { name: '研究中心工具' })).getByRole('link', { name: button }))
  await waitFor(() => expect(f.held()).toBeGreaterThan(0), { timeout: 4000 })
  const whilePending = f.address()
  await release()
  await f.awaitReady()
  expect(whilePending).toBe(workspace + target)
  expect(f.routeDoc()).toBe(draft)
  expect(screen.getByText(draft + ' 合成正文')).toBeVisible()
  expect(f.reads() - before).toBeLessThanOrEqual(2)
  expect(f.mutations).toEqual([])
})

it('keeps an explicit deep link authoritative while the outgoing same-mode draft is mounted', async () => {
  const f = setup('writing')
  await f.awaitReady()
  const before = f.reads()
  const release = f.hold()
  fireEvent.click(screen.getByRole('link', { name: '乙稿测试深链' }))
  await waitFor(() => expect(f.held()).toBeGreaterThan(0), { timeout: 4000 })
  const whilePending = f.routeDoc()
  await release()
  await f.awaitReady()
  expect(whilePending).toBe('draft-b')
  expect(f.routeDoc()).toBe('draft-b')
  expect(screen.getByText('draft-b 合成正文')).toBeVisible()
  expect(f.reads() - before).toBe(1)
  expect(f.mutations).toEqual([])
})

function activeEditor() {
  return waitFor(() => {
    const node = globalThis.document.querySelector<HTMLElement & { editor?: Editor }>('.tiptap')
    if (!node?.editor) throw new Error('The real editor has not attached')
    return node.editor
  }, { timeout: 4000 })
}

it('preserves the same resolved editor and its Undo, but never borrows Undo from another document', async () => {
  const f = setup('writing')
  await f.awaitReady()
  fireEvent.click(screen.getByRole('button', { name: '编辑本节' }))
  const a = await activeEditor()
  await act(async () => { a.commands.insertContent('甲稿自己的临时编辑') })
  expect(a.getMarkdown()).toContain('甲稿自己的临时编辑')

  const tools = within(screen.getByRole('navigation', { name: '研究中心工具' }))
  // The actual tool link temporarily drops the ID; the reloaded identity is still A.
  fireEvent.click(tools.getByRole('link', { name: '文稿' }))
  await waitFor(() => expect(f.routeDoc()).toBe('draft-a'), { timeout: 4000 })
  expect(await activeEditor()).toBe(a)
  expect(a.getMarkdown()).toContain('甲稿自己的临时编辑')
  await act(async () => { expect(a.commands.undo()).toBe(true) })
  expect(a.getMarkdown()).toBe('draft-a 合成正文')

  fireEvent.click(tools.getByRole('link', { name: '理论' }))
  await waitFor(() => expect(f.routeDoc()).toBe('draft-b'), { timeout: 4000 })
  const b = await activeEditor()
  expect(b).not.toBe(a)
  expect(b.getMarkdown()).toBe('draft-b 合成正文')
  await act(async () => { expect(b.commands.undo()).toBe(false) })
  expect(b.getMarkdown()).toBe('draft-b 合成正文')
  expect(f.mutations).toEqual([])
})

it('keeps a persisted draft when a same-visit older background list finishes, but does not keep an absent document', async () => {
  const f = setup('writing', true, false, false, undefined, true)
  await f.awaitReady()
  const release = f.hold()
  f.refresh()
  await waitFor(() => expect(f.held()).toBe(1))

  fireEvent.click(screen.getByRole('button', { name: '编辑本节' }))
  const editor = await activeEditor()
  await act(async () => { editor.commands.insertContent('已实际保存的新文字') })
  await waitFor(() => expect(screen.getByLabelText('交付确认凭据')).toHaveTextContent('draft-a:4'), { timeout: 4000 })
  const nativeCurrent = () => globalThis.document.querySelector('.document-versions li')?.textContent
  expect(nativeCurrent()).toContain('v4')

  await release()
  expect(nativeCurrent()).toContain('v4')
  expect(screen.getByLabelText('交付确认凭据')).toHaveTextContent('draft-a:4')
  expect(editor.getMarkdown()).toContain('已实际保存的新文字')

  f.advanceCurrent()
  f.refresh()
  await waitFor(() => expect(nativeCurrent()).toContain('v5'))
  expect(screen.queryByLabelText('交付确认凭据')).not.toBeInTheDocument()
  f.removeCurrent()
  f.refresh()
  await waitFor(() => expect(nativeCurrent()).toBeUndefined())
  expect(f.mutations).toEqual(['PATCH /api/research-documents/draft-a'])
})

it('drops Undo and staged editor state when the same user has a new private session', async () => {
  const f = setup('writing', true)
  await f.awaitReady()
  fireEvent.click(screen.getByRole('button', { name: '编辑本节' }))
  const originalWorkbench = globalThis.document.querySelector('main.research-document-workbench')
  const first = await activeEditor()
  await act(async () => { first.commands.insertContent('上一会话的临时编辑') })
  expect(first.getMarkdown()).toContain('上一会话的临时编辑')

  f.rotateSession()
  const next = await waitFor(async () => {
    const editor = await activeEditor()
    expect(editor).not.toBe(first)
    return editor
  }, { timeout: 4000 })
  expect(globalThis.document.querySelector('main.research-document-workbench')).toBe(originalWorkbench)
  expect(next.getMarkdown()).toBe('draft-a 合成正文')
  await act(async () => { expect(next.commands.undo()).toBe(false) })
  expect(f.mutations).toEqual([])
})

it('ignores the initial proposal response after another document route has settled', async () => {
  const f = setup('writing', false, true)
  await f.awaitReady()
  await waitFor(() => expect(f.heldProposalRequest()).not.toBeNull(), { timeout: 4000 })
  fireEvent.click(within(screen.getByRole('navigation', { name: '研究中心工具' })).getByRole('link', { name: '理论' }))
  await waitFor(() => expect(f.routeDoc()).toBe('draft-b'), { timeout: 4000 })
  await f.awaitReady()

  await act(async () => {
    f.releaseProposals(Response.json({ items: [
      { proposal_id: 'old-a-proposal', document_id: 'draft-a', status: 'pending', kind: 'revise_section',
        base_document_version: 3, rationale: '只属于甲的迟到建议', proposed_sections: [] },
    ] }))
  })
  expect(screen.getByText('draft-b 合成正文')).toBeVisible()
  expect(screen.queryByText('只属于甲的迟到建议')).not.toBeInTheDocument()
  expect(f.heldProposalRequest()?.signal.aborted).toBe(true)
  expect(f.mutations).toEqual([])
})

function openRouteReadsFixture(hold: 'primary' | 'match' | 'decisions' | 'proposals' | 'none', failNextNavigation = false, proposalCase?: 'success' | 'failure', actualWorkspace = false) {
  const aBase = '/api/research-tasks/opening-a'
  const bBase = '/api/research-tasks/opening-b'
  const matchPath = '/api/match-runs/opening-match'
  const initialPaths = ['/navigation', '/research-documents', '/analysis', '/research-cycle']
  const heldPaths = new Set(hold === 'primary' ? initialPaths.map(path => aBase + path)
    : hold === 'match' ? [matchPath]
    : hold === 'decisions' ? [matchPath + '/decisions']
    : hold === 'proposals' ? [aBase + '/research-document-proposals'] : [])
  const bProposal = bBase + '/research-document-proposals'
  let firstB = true
  if (proposalCase && !actualWorkspace) heldPaths.add(bProposal)
  const pending = new Map<string, { request: Request; finish: () => void }>()
  const cancelled: string[] = []
  const requests: string[] = []
  const mutations: string[] = []
  function get(path: string) {
    const activeTask = path.startsWith(aBase) ? 'opening-a' : 'opening-b'
    const draft = document(activeTask + '-draft', activeTask + '-theory')
    const task = { task_id: activeTask, entry_mode: 'existing_research', entry_type: 'direct_input',
      last_central_tool: 'framework', lifecycle_status: 'active', project_title: activeTask + ' 合成项目',
      status: 'framework_draft', version: 1, allowed_actions: [] }
    if (path === aBase || path === bBase) return Response.json(task)
    if (proposalCase && path.endsWith('/research-document-proposals')) {
      if (path === bProposal && firstB && (!actualWorkspace || heldPaths.has(path))) {
        firstB = false
        heldPaths.delete(path)
        if (proposalCase === 'failure') return Response.json({ error: { code: 'fixture_unavailable', message: '合成建议读取失败' } }, { status: 503 })
      }
      return Response.json({ items: [{
        proposal_id: activeTask + '-proposal', task_id: activeTask, document_id: draft.document_id,
        theory_plan_id: draft.theory_plan_id, title: draft.title, status: 'pending', kind: 'revise_section',
        base_document_version: 3, rationale: activeTask + ' 归属验收建议', proposed_sections: [],
      }] })
    }
    if (path.endsWith('/navigation')) {
      if (activeTask === 'opening-b' && failNextNavigation) return Response.json({ error: { code: 'fixture_unavailable' } }, { status: 503 })
      return Response.json({
        ...task, current_match_run_id: !actualWorkspace && activeTask === 'opening-a' ? 'opening-match' : null,
        current_theory_plan_id: draft.theory_plan_id, current_framework_id: draft.document_id,
        knowledge_release_id: 'fixture-release', resume_path: '/research/' + activeTask + '/framework',
      })
    }
    if (path.endsWith('/research-documents')) return Response.json({ items: [{
      ...draft,
      task_id: activeTask,
      sections: [...draft.sections, { ...draft.sections[0], section_id: 'core_phenomenon', key: 'core_phenomenon',
        title: '核心现象', content: '同稿的第二节' }],
    }, ...(proposalCase && activeTask === 'opening-a' ? [{
      ...document('opening-a-sibling', 'opening-a-theory'), task_id: 'opening-a',
    }] : [])] })
    // They are optional; an ordinary rejection must not prevent the new document from opening.
    if (path.endsWith('/analysis') || path.endsWith('/research-cycle')) return Response.json({ error: { code: 'fixture_unavailable' } }, { status: 503 })
    if (path === matchPath) return Response.json({ match_run_id: 'opening-match', candidate_page: { candidates: [] } })
    if (path === matchPath + '/decisions') return Response.json({ decision_sets: [] })
    return Response.json({ items: [] })
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const path = new URL(request.url).pathname
    if (request.method !== 'GET') {
      mutations.push(request.method + ' ' + path)
      return Response.json({ error: { code: 'fixture_read_only' } }, { status: 405 })
    }
    requests.push(path)
    if (!heldPaths.has(path)) return get(path)
    return new Promise<Response>((resolve, reject) => {
      const abort = () => {
        cancelled.push(path)
        reject(request.signal.reason)
      }
      request.signal.addEventListener('abort', abort, { once: true })
      pending.set(path, { request, finish: () => {
        request.signal.removeEventListener('abort', abort)
        resolve(get(path))
      } })
    })
  }))
  function CurrentRoute() {
    const { task_id } = useParams()
    const params = new URLSearchParams(useLocation().search)
    return <ResearchDocumentWorkbench embedded workspaceMode="match" focusDocument initialDocumentId={params.get('document') ?? task_id + '-draft'} initialSectionId={params.get('section')} />
  }
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const realPath = (task: string) => '/research/' + task + '/workspace/writing?document_id=' + task + '-draft&section_id=research_question&version=3'
  const view = render(
    <MemoryRouter initialEntries={[actualWorkspace ? realPath('opening-b') : '/research/opening-a/match']}>
      <Link to="/research/opening-b/match">打开另一个项目</Link>
      <Link to="/research/opening-a/match">打开原项目</Link>
      <Link to="/research/opening-a/match?document=opening-a-sibling">打开原项目另一文稿</Link>
      <Link to="/research/opening-a/match?section=core_phenomenon">打开同稿的第二节</Link>
      <Link to={realPath('opening-a')}>实际工作区甲</Link>
      <Link to={realPath('opening-b')}>实际工作区乙</Link>
      <Routes>
        <Route path="/research/:task_id/workspace/:tool" element={<ResearchProjectWorkspacePage userId="fixture-user" />} />
        <Route path="/research/:task_id/match" element={<CurrentRoute />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: ({ children }) => <QueryClientProvider client={query}>{children}</QueryClientProvider> },
  )
  return {
    view, pending, heldPaths, cancelled, requests, mutations, bProposal,
    nextReads: [...initialPaths, '/research-document-proposals'].map(path => bBase + path).sort(),
    release: async () => { await act(async () => { for (const read of pending.values()) read.finish() }) },
  }
}

it.each(['primary', 'match', 'decisions'] as const)('cancels the old route’s pending %s GETs at the transport and opens the new document', async (phase) => {
  const f = openRouteReadsFixture(phase)
  await waitFor(() => expect(f.pending.size).toBe(f.heldPaths.size))
  fireEvent.click(screen.getByRole('link', { name: '打开另一个项目' }))
  expect(await screen.findByText('opening-b-draft 合成正文')).toBeVisible()

  const cancelled = [...f.cancelled].sort()
  const signalStates = [...f.pending.values()].map(({ request }) => request.signal.aborted)
  await f.release()
  expect(screen.queryByText('opening-a-draft 合成正文')).not.toBeInTheDocument()
  expect(screen.queryByText(/当前 Agent 运行环境未连接/)).not.toBeInTheDocument()
  expect(f.requests.filter(path => path.startsWith('/api/research-tasks/opening-b/')).sort()).toEqual(f.nextReads)
  expect(f.mutations).toEqual([])
  expect(cancelled).toEqual([...f.heldPaths].sort())
  expect(signalStates).toEqual(Array(f.heldPaths.size).fill(true))
})

it('cancels pending opening reads when the workbench unmounts', async () => {
  const f = openRouteReadsFixture('primary')
  await waitFor(() => expect(f.pending.size).toBe(f.heldPaths.size))
  f.view.unmount()
  const cancelled = [...f.cancelled].sort()
  await f.release()
  expect(cancelled).toEqual([...f.heldPaths].sort())
  expect(f.mutations).toEqual([])
})

it('does not cancel its proposal read or reopen the document for a same-document section link', async () => {
  const f = openRouteReadsFixture('proposals')
  await waitFor(() => expect(f.pending.size).toBe(1))
  expect(await screen.findByText('opening-a-draft 合成正文')).toBeVisible()
  const before = [...f.requests]

  fireEvent.click(screen.getByRole('link', { name: '打开同稿的第二节' }))
  expect(await screen.findByText('同稿的第二节')).toBeVisible()
  await f.release()
  expect(f.cancelled).toEqual([])
  expect(f.requests).toEqual(before)
  expect(f.mutations).toEqual([])
})

it('still shows an opening error when the new route itself returns a navigation failure', async () => {
  const f = openRouteReadsFixture('primary', true)
  await waitFor(() => expect(f.pending.size).toBe(f.heldPaths.size))
  fireEvent.click(screen.getByRole('link', { name: '打开另一个项目' }))
  expect(await screen.findByText(/当前 Agent 运行环境未连接/)).toBeVisible()
  await f.release()
  expect(screen.queryByText('opening-a-draft 合成正文')).not.toBeInTheDocument()
  expect(screen.queryByText('opening-b-draft 合成正文')).not.toBeInTheDocument()
  expect(f.mutations).toEqual([])
})

it.each(['matching', 'wrong-theory', 'wrong-version'] as const)('publishes only the top confirmation response matching the saved revision and theory (%s)', async (result) => {
  const f = setup('writing', true, false, false, result)
  await f.awaitReady()
  expect(screen.queryByLabelText('交付确认凭据')).not.toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认版本' })) })
  expect(f.mutations).toEqual(['POST /api/research-documents/draft-a/confirm'])
  expect(f.confirmationVersions).toEqual([3])
  if (result === 'matching') {
    expect(await screen.findByRole('link', { name: '制定研究方法' })).toBeVisible()
    expect(screen.getByLabelText('交付确认凭据')).toHaveTextContent('draft-a:4')
  } else {
    expect(screen.queryByRole('link', { name: '制定研究方法' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('交付确认凭据')).not.toBeInTheDocument()
  }
})

it('shows only safe citation guidance after one post-rejection check of the current revision', async () => {
  const f = setup('writing', true, false, false, {
    rejection: { status: 409, code: 'validation_error' }, diagnostic: 'matching',
  })
  await f.awaitReady()
  expect(f.diagnosticRequests).toHaveLength(0)
  const button = screen.getByRole('button', { name: '确认版本' })
  button.focus()
  await act(async () => { fireEvent.click(button) })
  expect(await screen.findByRole('alert')).toHaveTextContent(citationGuidance)
  expect(button).toHaveFocus()
  expect(button).toBeEnabled()
  expect(screen.getByText('draft-a 合成正文')).toBeVisible()
  expect(screen.queryByText(privateFailureDetails)).not.toBeInTheDocument()
  expect(screen.queryByLabelText('交付确认凭据')).not.toBeInTheDocument()
  expect(f.mutations).toEqual(['POST /api/research-documents/draft-a/confirm'])
  expect(f.confirmationVersions).toEqual([3])
  expect(f.diagnosticRequests).toHaveLength(1)
  expect(f.diagnosticRequests[0].signal.aborted).toBe(false)
})

it.each(['newer', 'foreign', 'failed', 'not-provenance'] as const)('keeps the %s diagnostic failure neutral', async (diagnostic) => {
  const f = setup('writing', true, false, false, {
    rejection: { status: 409, code: 'validation_error' }, diagnostic,
  })
  await f.awaitReady()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认版本' })) })
  expect(await screen.findByRole('alert')).toHaveTextContent(neutralFailure)
  expect(screen.queryByText(citationGuidance)).not.toBeInTheDocument()
  expect(screen.queryByText(privateFailureDetails)).not.toBeInTheDocument()
  expect(f.mutations).toEqual(['POST /api/research-documents/draft-a/confirm'])
  expect(f.diagnosticRequests).toHaveLength(1)
})

it.each([
  [409, 'conflict', neutralFailure],
  [404, 'not_found', inaccessibleFailure],
  [403, 'forbidden', inaccessibleFailure],
] as const)('does not read a private check on unrelated HTTP %s %s', async (status, code, expected) => {
  const f = setup('writing', true, false, false, { rejection: { status, code } })
  await f.awaitReady()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认版本' })) })
  expect(await screen.findByRole('alert')).toHaveTextContent(expected)
  expect(screen.queryByText(privateFailureDetails)).not.toBeInTheDocument()
  expect(f.diagnosticRequests).toHaveLength(0)
  expect(f.mutations).toEqual(['POST /api/research-documents/draft-a/confirm'])
})

it('aborts the diagnostic transport and does not carry its response into a replacement login for the same user', async () => {
  const f = setup('writing', true, false, false, {
    rejection: { status: 409, code: 'validation_error' }, diagnostic: 'held',
  })
  await f.awaitReady()
  fireEvent.click(screen.getByRole('button', { name: '确认版本' }))
  await waitFor(() => expect(f.diagnosticRequests).toHaveLength(1))
  expect(await screen.findByRole('alert')).toHaveTextContent(neutralFailure)
  f.rotateSession()
  await f.awaitReady()
  expect(f.diagnosticRequests[0].signal.aborted).toBe(true)
  await act(async () => { f.finishDiagnostic(f.diagnosticDocument('matching')) })
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.queryByLabelText('交付确认凭据')).not.toBeInTheDocument()
  expect(f.mutations).toEqual(['POST /api/research-documents/draft-a/confirm'])
  expect(f.diagnosticRequests).toHaveLength(1)
})

it.each([false, true])('does not submit an explicitly restored draft; changed cookie=%s', async (changedCookie) => {
  // jsdom does not provide the layout APIs ProseMirror uses after moving
  // focus into the restored section. Add geometry only for this fixture.
  const rect = new DOMRect(0, 0, 1, 1)
  const geometry = { getClientRects: () => [rect], getBoundingClientRect: () => rect }
  const originals = Object.entries(geometry).map(([key, value]) => {
    const original = Object.getOwnPropertyDescriptor(Range.prototype, key)
    Object.defineProperty(Range.prototype, key, { configurable: true, value })
    return { key, original }
  })
  try {
    const f = setup('writing', false, false, true)
    const edit = await screen.findByRole('button', { name: '编辑本节' })
    expect(f.sessionReads()).toBe(1)
    fireEvent.click(edit)
    const original = await activeEditor()
    await act(async () => { original.commands.insertContent('只在当前标签页的旧稿') })

    const tools = within(screen.getByRole('navigation', { name: '研究中心工具' }))
    fireEvent.click(tools.getByRole('link', { name: '理论' }))
    await waitFor(() => expect(f.routeDoc()).toBe('draft-b'))
    await f.awaitReady()
    expect(screen.queryByRole('button', { name: '恢复本节草稿' })).not.toBeInTheDocument()
    expect(screen.queryByText('只在当前标签页的旧稿')).not.toBeInTheDocument()

    fireEvent.click(tools.getByRole('link', { name: '文稿' }))
    await waitFor(() => expect(f.routeDoc()).toBe('draft-a'))
    const recover = await screen.findByRole('button', { name: '恢复本节草稿' })
    await waitFor(() => expect(recover).toBeEnabled())
    expect(f.sessionReads()).toBe(1)
    if (changedCookie) f.rotateCookie()
    fireEvent.click(recover)
    if (changedCookie) {
      expect(await screen.findByText('登录已变化，旧草稿不能在当前会话打开。')).toBeVisible()
      expect(screen.queryByRole('button', { name: '恢复本节草稿' })).not.toBeInTheDocument()
    } else {
      expect(await screen.findByRole('button', { name: '保存本节草稿' })).toBeVisible()
      expect((await activeEditor()).getMarkdown()).toContain('只在当前标签页的旧稿')
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 1050)) })
      fireEvent.click(screen.getByRole('button', { name: /^全文$/ }))
      expect(await screen.findByRole('button', { name: '恢复本节草稿' })).toBeVisible()
    }
    expect(f.sessionRequestModes()).toEqual(['default', 'no-store'])
    expect(f.mutations).toEqual([])
  } finally {
    for (const { key, original } of originals) {
      if (original) Object.defineProperty(Range.prototype, key, original)
      else Reflect.deleteProperty(Range.prototype, key)
    }
  }
})

type BackgroundPhase = 'workspace' | 'match' | 'proposals'
function backgroundReadFixture(phase: BackgroundPhase, proposalAcceptance = false) {
  const theory = document('background-theory', 'background-plan')
  const writing = document('background-writing', theory.theory_plan_id)
  const acceptedTheory = { ...theory, version: 4, revision_id: 'theory-4',
    sections: [{ ...theory.sections[0], content: '已接受修改的理论正文' }] }
  const proposal = {
    proposal_id: 'background-proposal', kind: 'revise', status: 'pending', task_id: taskId,
    document_id: theory.document_id, theory_plan_id: theory.theory_plan_id, title: theory.title,
    base_document_version: 3, proposed_sections: acceptedTheory.sections, rationale: '合成的待接受修订',
  }
  const acceptPath = '/api/research-document-proposals/' + proposal.proposal_id + '/accept'
  const match = '/api/match-runs/background-match'
  const proposals = taskPath + '/research-document-proposals'
  const initial = [taskPath + '/navigation', taskPath + '/research-documents', taskPath + '/analysis', taskPath + '/research-cycle']
  const heldPaths = phase === 'workspace' ? initial : phase === 'match' ? [match, match + '/decisions'] : [proposals]
  const oldResponse = (status: number) => Response.json({ error: { code: 'fixture_late' } }, { status })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const requests: string[] = []
  const writes: string[] = []
  const held: { path: string; request: Request; respond: (value: Response) => void }[] = []
  const accepts: { idempotencyKey: string | null; body: unknown }[] = []
  let accepted = false
  let hold = false
  let newerTheory = false
  let session = 'background-session-a'
  let sessionReads = 0
  function response(path: string) {
    if (path === '/api/session') {
      sessionReads += 1
      return Response.json({ session_id: session, version: 1, status: 'active', allowed_actions: ['logout'],
        expires_at: '2030-01-01T00:00:00Z',
        user: { user_id: 'same-background-owner', email: 'fixture@example.invalid', display_name: '测试用户' } })
    }
    if (path === taskPath + '/navigation') return Response.json({
      task_id: taskId, allowed_actions: [], current_match_run_id: 'background-match',
      current_theory_plan_id: theory.theory_plan_id, current_framework_id: writing.document_id,
      knowledge_release_id: 'fixture-release', resume_path: workspace + 'theory',
    })
    if (path === taskPath + '/research-documents') {
      const latest = accepted ? acceptedTheory : !newerTheory ? theory : { ...theory, version: 4, revision_id: 'theory-4',
        sections: [{ ...theory.sections[0], content: '当前刷新取得的理论正文' }] }
      return Response.json({ items: [latest, writing] })
    }
    if (path === taskPath + '/analysis' || path === taskPath + '/research-cycle') return oldResponse(503)
    if (path === match) return Response.json({
      match_run_id: 'background-match', status: 'awaiting_decision', candidate_page: { candidates: [] },
      knowledge_release_id: 'fixture-release', failed_candidate_ids: [], allowed_actions: [],
    })
    if (path === match + '/decisions') return Response.json({ decision_sets: [] })
    if (path === proposals && proposalAcceptance && !accepted) return Response.json({ items: [proposal] })
    return Response.json({ items: [] })
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const path = new URL(request.url).pathname
    if (request.method !== 'GET') {
      writes.push(request.method + ' ' + path)
      if (proposalAcceptance && request.method === 'POST' && path === acceptPath) {
        accepts.push({ idempotencyKey: request.headers.get('Idempotency-Key'), body: await request.json() })
        accepted = true
        return Response.json({ document: acceptedTheory, proposal: { ...proposal, status: 'accepted' } })
      }
      return oldResponse(405)
    }
    requests.push(path)
    // Deliberately ignore early cancellation at this synthetic transport: a
    // delayed 401 can still enter the real SDK's global session interceptor.
    if (hold && heldPaths.includes(path)) return new Promise<Response>(respond => held.push({ path, request, respond }))
    return response(path)
  }))
  let refreshKey = 0
  function Scopes() {
    const { pathname } = useLocation()
    const { sessionState } = useAccount()
    const writingRoute = pathname.endsWith('/writing')
    return sessionState.status === 'authenticated' ? <ResearchDocumentWorkbench
      embedded workspaceMode={writingRoute ? 'framework' : 'match'} focusDocument refreshKey={refreshKey}
      initialDocumentId={writingRoute ? writing.document_id : theory.document_id}
    /> : null
  }
  function SessionProbe() {
    const { retrySession, sessionState } = useAccount()
    return <>
      <button type="button" onClick={() => { session = 'background-session-b'; retrySession() }}>切换同一用户的测试会话</button>
      <output aria-label="当前背景会话">{sessionState.status === 'authenticated' ? sessionState.session.sessionId : sessionState.status}</output>
    </>
  }
  const app = () => <QueryClientProvider client={client}><AccountProvider>
    <MemoryRouter initialEntries={[workspace + 'theory']}>
      <Link to={workspace + 'writing'}>打开另一份文稿</Link>
      <SessionProbe /><LocationProbe />
      <Routes><Route path="/research/:task_id/workspace/:tool" element={<Scopes />} /></Routes>
    </MemoryRouter>
  </AccountProvider></QueryClientProvider>
  const view = render(app())
  return {
    view, client, held, heldPaths, requests, writes, accepts, acceptPath, acceptedTheory, sessionReads: () => sessionReads,
    navigationReads: () => requests.filter(path => path === taskPath + '/navigation').length,
    async acceptProposal() {
      const accept = await screen.findByRole('button', { name: '接受局部修改' })
      await waitFor(() => expect(accept).toBeEnabled())
      hold = true
      fireEvent.click(accept)
      await waitFor(() => expect(held.map(read => read.path).sort()).toEqual([...heldPaths].sort()))
    },
    async start() {
      expect(await screen.findByText(theory.sections[0].content)).toBeVisible()
      await waitFor(() => expect(requests).toContain(proposals))
      hold = true
      refreshKey += 1
      view.rerender(app())
      await waitFor(() => expect(held.map(read => read.path).sort()).toEqual([...heldPaths].sort()))
    },
    finishAfterChange() { hold = false },
    refreshAgain() { hold = false; newerTheory = true; refreshKey += 1; view.rerender(app()) },
    release(status: 200 | 401 = 401) { for (const item of held) item.respond(status === 200 ? response(item.path) : oldResponse(401)) },
    expectCancelled() { expect(held.every(read => read.request.signal.aborted)).toBe(true) },
  }
}

it.each(['workspace', 'match', 'proposals'] as const)('cancels the old background %s reads before accepting a late 401', async (phase) => {
  const f = backgroundReadFixture(phase)
  await f.start()
  f.finishAfterChange()
  fireEvent.click(screen.getByRole('link', { name: '打开另一份文稿' }))
  expect(await screen.findByText('background-writing 合成正文')).toBeVisible()
  await act(async () => { f.release() })
  expect(screen.getByLabelText('当前背景会话')).toHaveTextContent('background-session-a')
  expect(screen.getByLabelText('当前地址')).toHaveTextContent(workspace + 'writing')
  f.expectCancelled()
  expect(f.writes).toEqual([])
})

it('preempts the previous background refresh when a new refresh takes the same route', async () => {
  const f = backgroundReadFixture('workspace')
  await f.start()
  f.refreshAgain()
  expect(await screen.findByText('当前刷新取得的理论正文')).toBeVisible()
  await act(async () => { f.release() })
  expect(screen.getByLabelText('当前背景会话')).toHaveTextContent('background-session-a')
  expect(screen.getByText('当前刷新取得的理论正文')).toBeVisible()
  expect(screen.getByLabelText('当前地址')).toHaveTextContent(workspace + 'theory')
  f.expectCancelled()
  expect(f.writes).toEqual([])
})

it('cancels a background batch before the replacement session commits its DOM', async () => {
  const f = backgroundReadFixture('workspace')
  await f.start()
  f.finishAfterChange()
  let inTransition: { view: string | null; allCancelled: boolean } | undefined
  const unsubscribe = f.client.getQueryCache().subscribe((event) => {
    if (inTransition || event.type !== 'updated' || event.query.queryKey.join('/') !== 'account/session') return
    if ((event.query.state.data as { sessionId?: string } | undefined)?.sessionId !== 'background-session-b') return
    inTransition = {
      view: screen.getByLabelText('当前背景会话').textContent,
      allCancelled: f.held.every(read => read.request.signal.aborted),
    }
    f.release()
  })
  try {
    fireEvent.click(screen.getByRole('button', { name: '切换同一用户的测试会话' }))
    await waitFor(() => expect(inTransition?.view).toBe('background-session-a'))
    await waitFor(() => expect(screen.getByLabelText('当前背景会话')).toHaveTextContent('background-session-b'))
    expect(inTransition?.allCancelled).toBe(true)
    expect(f.sessionReads()).toBe(2)
    expect(f.writes).toEqual([])
  } finally { unsubscribe() }
})

it('keeps a genuinely current background 401 and cancels on actual unmount', async () => {
  const current = backgroundReadFixture('workspace')
  await current.start()
  expect(current.held.every(read => !read.request.signal.aborted)).toBe(true)
  await act(async () => { current.release() })
  await waitFor(() => expect(screen.getByLabelText('当前背景会话')).toHaveTextContent('expired'))
  expect(current.writes).toEqual([])
  current.view.unmount()

  const leaving = backgroundReadFixture('proposals')
  await leaving.start()
  leaving.view.unmount()
  leaving.expectCancelled()
  await act(async () => { leaving.release() })
  expect(leaving.writes).toEqual([])
})


it('does not start a stale resume read when an accepted proposal refresh is retired', async () => {
  const f = backgroundReadFixture('workspace', true)
  await f.acceptProposal()
  expect(f.accepts).toEqual([{ idempotencyKey: expect.any(String), body: { expected_document_version: 3 } }])
  const beforeSwitch = f.navigationReads()
  f.finishAfterChange()
  // Current writing still opens with its own navigation. The retired acceptance
  // must not add another unowned navigation read, even as its awaits settle.
  await act(async () => { fireEvent.click(screen.getByRole('link', { name: '打开另一份文稿' })) })
  expect(await screen.findByText('background-writing 合成正文')).toBeVisible()
  expect(f.navigationReads() - beforeSwitch).toBe(1)
  await act(async () => { f.release(200) })
  expect(f.navigationReads() - beforeSwitch).toBe(1)
  expect(screen.getByLabelText('当前背景会话')).toHaveTextContent('background-session-a')
  expect(f.writes).toEqual(['POST ' + f.acceptPath])
})

it('keeps a current accepted proposal refresh and its server resume', async () => {
  const f = backgroundReadFixture('workspace', true)
  await f.acceptProposal()
  const beforeResume = f.navigationReads()
  f.finishAfterChange()
  await act(async () => { f.release(200) })
  expect(await screen.findByText(f.acceptedTheory.sections[0].content)).toBeVisible()
  await waitFor(() => expect(f.navigationReads() - beforeResume).toBe(1))
  expect(screen.getByLabelText('当前地址')).toHaveTextContent(workspace + 'theory')
  expect(f.writes).toEqual(['POST ' + f.acceptPath])
})

type OwnedEntryRead = 'opening' | 'history'

function pendingEntryReadFixture(kind: OwnedEntryRead) {
  const old = document('entry-owner-draft', 'entry-owner-theory')
  const newer = { ...old, version: 4, revision_id: 'entry-owner-draft-4',
    sections: [{ ...old.sections[0], content: '替换会话的文稿正文' }] }
  const documentPath = taskPath + '/research-documents'
  const historyPath = '/api/research-documents/' + old.document_id + '/versions'
  const heldPath = kind === 'opening' ? documentPath : historyPath
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const responsesInCache: unknown[] = []
  const reads: string[] = []
  const writes: string[] = []
  let session = 'entry-session-a'
  let held: { request: Request; respond: (response: Response) => void } | undefined

  const versionList = (row: typeof old) => Response.json({ items: [row] })
  const expired = () => Response.json({ error: { code: 'fixture_expired' } }, { status: 401 })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const path = new URL(request.url).pathname
    if (request.method !== 'GET') {
      writes.push(request.method + ' ' + path)
      return Response.json({}, { status: 405 })
    }
    reads.push(path)
    if (path === '/api/session') return Response.json({
      session_id: session, version: 1, status: 'active', allowed_actions: ['logout'],
      expires_at: '2030-01-01T00:00:00Z',
      user: { user_id: 'same-entry-owner', email: 'fixture@example.invalid', display_name: '合成用户' },
    })
    if (path === heldPath && !held) {
      // The real interceptor sees the original Request even if this synthetic
      // transport deliberately delivers the old response in spite of its signal.
      return new Promise<Response>(respond => { held = { request, respond } })
    }
    if (path === taskPath + '/navigation') return Response.json({
      task_id: taskId, current_theory_plan_id: old.theory_plan_id, current_framework_id: old.document_id,
      current_match_run_id: null, allowed_actions: [], knowledge_release_id: 'fixture-release', resume_path: workspace + 'writing',
    })
    if (path === documentPath || path === historyPath) return versionList(session === 'entry-session-a' ? old : newer)
    return Response.json({ items: [] })
  }))

  function Active() {
    const { retrySession, sessionState } = useAccount()
    return <>
      <output aria-label="当前打开会话">{sessionState.status === 'authenticated' ? sessionState.session.sessionId : sessionState.status}</output>
      <button type="button" onClick={() => { session = 'entry-session-b'; retrySession() }}>读取同一用户的新会话</button>
      {sessionState.status === 'authenticated' && <ResearchDocumentWorkbench
        embedded workspaceMode="framework" focusDocument initialDocumentId={old.document_id}
      />}
    </>
  }
  const isLease = (queryKey: readonly unknown[]) => queryKey[0] === 'private' && queryKey[3] === 'research-document-read'
  const stopObserving = client.getQueryCache().subscribe(event => {
    if (isLease(event.query.queryKey)) responsesInCache.push(event.query.state.data)
  })
  render(<QueryClientProvider client={client}><AccountProvider><MemoryRouter initialEntries={[workspace + 'writing']}>
    <Routes><Route path="/research/:task_id/workspace/:tool" element={<Active />} /></Routes>
  </MemoryRouter></AccountProvider></QueryClientProvider>)

  return {
    client, responsesInCache, stopObserving, writes, old, newer,
    readsOf: (path: string) => reads.filter(read => read === path).length,
    heldPath, documentPath, historyPath, held: () => held,
    release: (status: 200 | 401) => held!.respond(status === 200 ? versionList(old) : expired()),
  }
}

it.each([
  ['opening', 401], ['history', 401], ['opening', 200], ['history', 200],
] as const)('retires the old %s read before committing the new session, even with late %s', async (kind, status) => {
  const f = pendingEntryReadFixture(kind)
  let beforeCommit: { session: string | null; cancelled: boolean } | undefined
  const unwatch = f.client.getQueryCache().subscribe(event => {
    if (beforeCommit || event.type !== 'updated' || event.query.queryKey.join('/') !== 'account/session') return
    if ((event.query.state.data as { sessionId?: string } | undefined)?.sessionId !== 'entry-session-b') return
    beforeCommit = {
      session: screen.getByLabelText('当前打开会话').textContent,
      cancelled: f.held()!.request.signal.aborted,
    }
    f.release(status)
  })
  try {
    await waitFor(() => expect(f.held()).toBeDefined())
    expect(screen.getByLabelText('当前打开会话')).toHaveTextContent('entry-session-a')
    if (kind === 'history') expect(screen.getByText(f.old.sections[0].content)).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: '读取同一用户的新会话' }))
    await waitFor(() => expect(beforeCommit?.session).toBe('entry-session-a'))
    expect(await screen.findByText(f.newer.sections[0].content)).toBeVisible()
    expect(screen.getByLabelText('当前打开会话')).toHaveTextContent('entry-session-b')
    expect(beforeCommit?.cancelled).toBe(true)
    expect(screen.queryByText(f.old.sections[0].content)).not.toBeInTheDocument()
    await waitFor(() => expect(f.readsOf(f.heldPath)).toBe(2))
    expect(f.readsOf(f.documentPath)).toBe(2)
    expect(f.readsOf('/api/session')).toBe(2)
    await waitFor(() => expect(f.client.getQueryCache().findAll({ queryKey: ['private'] })).toHaveLength(0))
    expect(f.responsesInCache).toContain(null)
    expect(f.responsesInCache.every(data => data === undefined || data === null)).toBe(true)
    expect(f.writes).toEqual([])
  } finally {
    unwatch()
    f.stopObserving()
  }
})

it.each(['opening', 'history'] as const)('still expires a genuinely current session when its %s read gets 401', async (kind) => {
  const f = pendingEntryReadFixture(kind)
  try {
    await waitFor(() => expect(f.held()).toBeDefined())
    expect(f.held()!.request.signal.aborted).toBe(false)
    await act(async () => { f.release(401) })
    await waitFor(() => expect(screen.getByLabelText('当前打开会话')).toHaveTextContent('expired'))
    expect(f.readsOf('/api/session')).toBe(1)
    expect(f.readsOf(f.heldPath)).toBe(1)
    expect(f.writes).toEqual([])
  } finally { f.stopObserving() }
})

it.each(['success', 'failure'] as const)('keeps settled proposals scoped to a project visit during navigation (%s)', async (scenario) => {
  const f = openRouteReadsFixture('none', false, scenario)
  const aRationale = 'opening-a 归属验收建议'
  const bRationale = 'opening-b 归属验收建议'
  await screen.findByText(aRationale)
  fireEvent.click(screen.getByRole('link', { name: '打开另一个项目' }))
  await screen.findByText('opening-b-draft 合成正文')
  const bPath = '/api/research-tasks/opening-b/research-document-proposals'
  await waitFor(() => expect(f.pending.has(bPath)).toBe(true))
  const pendingView = [screen.queryAllByText(aRationale).length, screen.queryAllByText(bRationale).length]
  await f.release()
  if (scenario === 'success') await screen.findByText(bRationale)
  const settled = [screen.queryAllByText(aRationale).length, screen.queryAllByText(bRationale).length]
  expect(pendingView).toEqual([0, 0])
  expect(settled).toEqual(scenario === 'success' ? [0, 1] : [0, 0])
  expect(f.requests.filter(path => path === bPath)).toHaveLength(1)
  expect(screen.getByText('opening-b-draft 合成正文')).toBeVisible()
  expect(f.mutations).toEqual([])
  if (scenario === 'failure') {
    fireEvent.click(screen.getByRole('link', { name: '打开原项目' }))
    await screen.findByText('opening-a-draft 合成正文')
    fireEvent.click(screen.getByRole('link', { name: '打开另一个项目' }))
    await screen.findByText(bRationale)
    expect(screen.queryByText(aRationale)).not.toBeInTheDocument()
    expect(f.mutations).toEqual([])
  }
})

it('keeps task-level suggestions when changing documents inside one project', async () => {
  const f = openRouteReadsFixture('none', false, 'success')
  const rationale = 'opening-a 归属验收建议'
  await screen.findByText(rationale)
  fireEvent.click(screen.getByRole('link', { name: '打开原项目另一文稿' }))
  await screen.findByText('opening-a-sibling 合成正文')
  const visible = screen.queryAllByText(rationale).length
  expect(visible).toBe(1)
  expect(f.mutations).toEqual([])
})

it.each(['success', 'failure'] as const)('keeps prior proposals out of a warm workspace revisit (%s)', async (scenario) => {
  const f = openRouteReadsFixture('none', false, scenario, true)
  const aRationale = 'opening-a 归属验收建议'
  const bRationale = 'opening-b 归属验收建议'
  await screen.findByText(bRationale)
  fireEvent.click(screen.getByRole('link', { name: '实际工作区甲' }))
  await screen.findByText(aRationale)
  f.heldPaths.add(f.bProposal)
  fireEvent.click(screen.getByRole('link', { name: '实际工作区乙' }))
  await screen.findByText('opening-b-draft 合成正文')
  await waitFor(() => expect(f.pending.has(f.bProposal)).toBe(true))
  const live = [screen.queryAllByText(aRationale).length, screen.queryAllByText(bRationale).length]
  await f.release()
  if (scenario === 'success') await screen.findByText(bRationale)
  const settled = [screen.queryAllByText(aRationale).length, screen.queryAllByText(bRationale).length]
  expect(screen.getByText('opening-b-draft 合成正文')).toBeVisible()
  expect(f.mutations).toEqual([])
  expect(live).toEqual([0, 0])
  expect(settled).toEqual(scenario === 'success' ? [0, 1] : [0, 0])
  expect(f.requests.filter(path => path === f.bProposal)).toHaveLength(2)
})

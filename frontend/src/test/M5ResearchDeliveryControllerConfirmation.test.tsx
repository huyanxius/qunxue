import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PropsWithChildren, ReactElement } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { listResearchDocuments } from '../api/researchWorkspace'
import { mapM5ResearchDocument } from '../api/m5ResearchDelivery'
import { subscribeToSessionRejected } from '../api/sessionEvents'
import { AccountProvider, useAccount } from '../modules/account'
import { M5ResearchDeliveryController } from '../app/research-workspace/M5ResearchDeliveryController'
import { useM5DeliveryReads, type M5ConfirmationReceipt, type M5DeliveryScope, type M5DraftReceipt, type M5KnownHistory, type M5RevisionReceipt } from '../app/research-workspace/useM5DeliveryReads'

type ResearchDocumentResponse = NonNullable<Awaited<ReturnType<typeof listResearchDocuments>>['data']>['items'][number]

const date = '2026-12-01T00:00:00Z'

function makeScope(account: string, suffix = 'a'): M5DeliveryScope {
  return {
    account,
    lineage: Symbol(),
    taskId: 'task-' + suffix,
    documentId: 'doc-' + suffix,
    theoryPlanId: 'theory-' + suffix,
  }
}

function revision(scope: M5DeliveryScope, version: number, status: 'draft' | 'confirmed' = 'draft'): ResearchDocumentResponse {
  return {
    document_id: scope.documentId!,
    task_id: scope.taskId,
    theory_plan_id: scope.theoryPlanId,
    revision_id: scope.documentId + '-v' + version,
    version, status,
    actor: 'user', change_summary: 'Fixture v' + version,
    confirmed_at: status === 'confirmed' ? date : null,
    created_at: date, title: 'Fixture framework', sections: [],
    knowledge_release_id: 'release-1', research_analysis: null, restored_from_version: null,
    formatting: { csl_style_id: 'fixture', locale: 'zh-CN', template_id: 'fixture' },
  }
}

function gate(scope: M5DeliveryScope, version: number, ready: boolean, reason = '当前版本的方法仍需完成') {
  return Response.json({
    document_id: scope.documentId,
    version,
    ready,
    pending_proposal_count: 0,
    blockers: ready ? [] : [reason],
    checks: [],
  })
}

function confirmation(scope: M5DeliveryScope, version = 14): M5ConfirmationReceipt {
  return { scope, document: mapM5ResearchDocument(revision(scope, version, 'confirmed')) }
}

function packageReply(scope: M5DeliveryScope, version: number) {
  return Response.json({
    document_id: scope.documentId, task_id: scope.taskId, theory_plan_id: scope.theoryPlanId,
    version, filename: 'fixture.md', manifest: { evidence: [] }, markdown: '# Verified fixture',
  })
}

function controlledReply() {
  let respond!: (result: Response) => void
  const response = new Promise<Response>(resolve => { respond = resolve })
  return { response, respond }
}

function presentation(scope: M5DeliveryScope, receipt: M5RevisionReceipt | null = null, version = 13, knownHistory?: M5KnownHistory) {
  return (
    <M5ResearchDeliveryController scope={scope} receipt={receipt}
      displayed={{ revisionId: revision(scope, version).revision_id, version }}
      knownHistory={knownHistory} conversationId={null} saveState="saved" onChanged={vi.fn()} />
  )
}

function renderController(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
  return render(ui, { wrapper: Wrapper })
}

function fixture(
  scopes: readonly M5DeliveryScope[],
  replyToGate: (scope: M5DeliveryScope, request: Request, ordinal: number) => Response | Promise<Response>,
  replyToExport = (scope: M5DeliveryScope): Response | Promise<Response> => gate(scope, 14, true),
  includePending = false,
  supplementUntrustedHistory = false,
) {
  const gateRequests: Request[] = []
  const exports: Request[] = []
  const all: Request[] = []
  const writes: Request[] = []
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    all.push(request)
    const scope = scopes.find(s => path.includes('/' + s.taskId + '/') || path.includes('/' + s.documentId + '/'))
    if (includePending && request.method === 'POST'
      && (path === '/api/research-document-proposals/candidate-13/accept' || (scope && path.endsWith('/restore')))) {
      writes.push(request)
      return Response.json({ error: { message: '既有版本校验' } }, { status: 409 })
    }
    if (!scope || request.method !== 'GET') throw new Error('Unexpected fixture request ' + request.method + ' ' + path)
    if (path.endsWith('/research-documents')) return Response.json({ items: [revision(scope, 13)] })
    if (path.endsWith('/research-document-proposals')) return Response.json({ items: includePending ? [{
      proposal_id: 'candidate-13', document_id: scope.documentId, task_id: scope.taskId,
      theory_plan_id: scope.theoryPlanId, status: 'pending', kind: 'revise_section', base_document_version: 13,
      title: '旧版待审建议', rationale: '旧版范围内的候选', proposed_sections: [], knowledge_release_id: 'release-1',
      user_id: 'fixture-owner', agent_run_id: 'fixture-run',
    }] : [] })
    if (path.endsWith('/versions')) {
      // Out-of-order, duplicated and unrelated rows must not replace the new head.
      return Response.json({ items: supplementUntrustedHistory ? [
        revision(scope, 12),
        revision(scope, 13),
        revision(scope, 12),
        revision({ ...scope, documentId: 'foreign-history' }, 11),
      ] : [revision(scope, 13), revision(scope, 12)] })
    }
    if (path.endsWith('/completion-gate')) {
      gateRequests.push(request)
      return replyToGate(scope, request, gateRequests.length)
    }
    if (path.endsWith('/export')) {
      exports.push(request)
      return replyToExport(scope)
    }
    throw new Error('Unexpected fixture path ' + path)
  }))
  return { gateRequests, exports, all, writes }
}

const exportRegion = () => within(screen.getByRole('region', { name: '导出与交付' }))
const latestHistory = () => within(screen.getByRole('region', { name: '可恢复历史' }))
const status = () => within(screen.getByRole('region', { name: '交付前门禁' }))
const markdown = () => exportRegion().getByRole('button', { name: '下载 Markdown' })
const json = () => exportRegion().getByRole('button', { name: '下载 JSON' })
const isBlocked = () => { expect(markdown()).toBeDisabled(); expect(json()).toBeDisabled() }
const notices: (() => void)[] = []

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const stop of notices.splice(0)) stop()
})

it('publishes the confirmed revision independently of a stale broad result and preserves only matching earlier history', async () => {
  const a = makeScope('session-a')
  const broad = controlledReply()
  const narrow = controlledReply()
  const { gateRequests, all } = fixture([a], (scope, _, ordinal) => ordinal === 1 ? broad.response : ordinal === 2 ? narrow.response : gate(scope, 99, true), undefined, false, true)
  const view = renderController(presentation(a))
  await waitFor(() => expect(gateRequests).toHaveLength(1))
  const receipt = confirmation(a)
  view.rerender(presentation(a, receipt, 14))
  expect(status().getByText('正在等待本版的最新完成检查。')).toBeVisible()
  isBlocked()
  await waitFor(() => expect(gateRequests).toHaveLength(2))
  await act(async () => { narrow.respond(gate(a, 14, false)) })
  expect(await status().findByText('当前版本的方法仍需完成')).toBeVisible()
  expect(latestHistory().getByText('当前版本').closest('li')).toHaveTextContent('第 14 版')
  const history = latestHistory().getAllByRole('listitem').map(row => row.querySelector('strong')?.textContent)
  expect(history).toEqual(['第 14 版', '第 13 版', '第 12 版'])
  await act(async () => { broad.respond(gate(a, 13, true, '不能覆盖')) })
  view.rerender(presentation(a, receipt, 14))
  expect(status().getByText('当前版本的方法仍需完成')).toBeVisible()
  expect(status().queryByText('研究已完成，正式成果包现已可以导出。')).not.toBeInTheDocument()
  isBlocked()
  expect(gateRequests).toHaveLength(2)
  expect(all).toHaveLength(5)
})

it.each(['wrong-document', 'older-revision', 'newer-revision', 'unavailable'])(
  'fails closed and retries one request on a %s result without a write or reload', async (kind) => {
    const a = makeScope('session-a')
    const bad = kind === 'wrong-document' ? gate(makeScope('session-a', 'foreign'), 14, true)
      : kind === 'older-revision' ? gate(a, 13, true)
        : kind === 'newer-revision' ? gate(a, 15, true)
          : Response.json({ error: { message: 'Unavailable' } }, { status: 503 })
    const { all, gateRequests } = fixture([a], (_, __, ordinal) => ordinal === 1 ? gate(a, 13, true) : ordinal === 2 ? bad : gate(a, 14, false))
    const view = renderController(presentation(a))
    await latestHistoryAfterLoad()
    const receipt = confirmation(a)
    view.rerender(presentation(a, receipt, 14))
    expect(await status().findByText('文稿已确认，但还没有核对交付状态。')).toBeVisible()
    isBlocked()
    expect(gateRequests).toHaveLength(2)
    const retry = status().getByRole('button', { name: '重新检查交付状态' })
    fireEvent.click(retry)
    expect(await status().findByText('当前版本的方法仍需完成')).toBeVisible()
    expect(gateRequests).toHaveLength(3)
    expect(all).toHaveLength(6)
    expect(all.every(r => r.method === 'GET')).toBe(true)
    isBlocked()
  },
)

async function latestHistoryAfterLoad() {
  return screen.findByRole('region', { name: '可恢复历史' })
}

it.each([200, 401, 404])('aborts a held narrow response (%i) before leaving a visit or rotating the same account session', async (code) => {
  const a = makeScope('session-a')
  const b = makeScope('session-b', 'b')
  const a2 = makeScope('session-b') // same IDs as original, new session and visit
  const pending = controlledReply()
  const sessionRejected = vi.fn()
  notices.push(subscribeToSessionRejected(sessionRejected))
  const { gateRequests } = fixture([a, b], (scope, _, ordinal) => ordinal === 2 ? pending.response : gate(scope, 13, false, '新打开的交付条件'))
  const view = renderController(presentation(a))
  await latestHistoryAfterLoad()
  const receipt = confirmation(a)
  view.rerender(presentation(a, receipt, 14))
  await waitFor(() => expect(gateRequests).toHaveLength(2))
  expect(gateRequests[1].signal.aborted).toBe(false)
  view.rerender(presentation(b, receipt, 13))
  await waitFor(() => expect(gateRequests).toHaveLength(3))
  view.rerender(presentation(a2, receipt, 13))
  await waitFor(() => expect(gateRequests).toHaveLength(4))
  expect(gateRequests[1].signal.aborted).toBe(true)
  // This fault transport deliberately returns even after Request.signal abort.
  await act(async () => { pending.respond(code === 200 ? gate(a, 14, true) : Response.json({}, { status: code })) })
  expect(await status().findByText('新打开的交付条件')).toBeVisible()
  expect(status().queryByText('文稿已确认，但还没有核对交付状态。')).not.toBeInTheDocument()
  expect(sessionRejected).not.toHaveBeenCalled()
  expect(gateRequests).toHaveLength(4)
  isBlocked()
})

it('keeps session rejection for a genuinely current 401', async () => {
  const a = makeScope('session-a')
  const sessionRejected = vi.fn()
  notices.push(subscribeToSessionRejected(sessionRejected))
  const { gateRequests } = fixture([a], (_, __, ordinal) => ordinal === 1 ? gate(a, 13, false) : Response.json({}, { status: 401 }))
  const view = renderController(presentation(a))
  await latestHistoryAfterLoad()
  view.rerender(presentation(a, confirmation(a), 14))
  await waitFor(() => expect(sessionRejected).toHaveBeenCalledTimes(1))
  expect(gateRequests[1].signal.aborted).toBe(false)
})

it('never treats an ordinary displayed draft, re-render, or foreign receipt as confirmation', async () => {
  const a = makeScope('session-a')
  const unrelated = makeScope('session-a', 'other')
  const { gateRequests } = fixture([a], () => gate(a, 13, true))
  const view = renderController(presentation(a))
  await latestHistoryAfterLoad()
  view.rerender(presentation(a, null, 14))
  expect(status().getByText('交付状态和当前文稿的版本不一致，请重新检查。')).toBeVisible()
  view.rerender(presentation(a, confirmation(unrelated), 14))
  isBlocked()
  expect(gateRequests).toHaveLength(1)
})

it('leaves ordinary proposal/restore writes with their original CAS and never offers an old pending proposal after confirmation', async () => {
  const a = makeScope('session-a')
  const { gateRequests, writes } = fixture([a], (scope, _, ordinal) => gate(scope, ordinal === 1 ? 13 : 14, false), undefined, true)
  const view = renderController(presentation(a))
  await latestHistoryAfterLoad()
  const pending = within(screen.getByRole('article', { name: '旧版待审建议修改建议' }))
  expect(pending.getByRole('button', { name: '接受建议' })).toBeEnabled()
  fireEvent.click(pending.getByRole('button', { name: '接受建议' }))
  expect(await pending.findByText('既有版本校验')).toBeVisible()
  const history = latestHistory()
  expect(history.getByRole('button', { name: '恢复第 12 版' })).toBeEnabled()
  fireEvent.click(history.getByRole('button', { name: '恢复第 12 版' }))
  expect(await history.findByText('既有版本校验')).toBeVisible()
  expect(writes).toHaveLength(2)
  expect(await writes[0].clone().json()).toEqual({ expected_document_version: 13 })
  expect(await writes[1].clone().json()).toMatchObject({ expected_version: 13, source_version: 12 })
  expect(gateRequests).toHaveLength(1)
  view.rerender(presentation(a, null, 14))
  expect(screen.queryByRole('article', { name: '旧版待审建议修改建议' })).not.toBeInTheDocument()
  const staleRestore = latestHistory().getByRole('button', { name: '恢复第 12 版' })
  expect(staleRestore).toBeDisabled()
  fireEvent.click(staleRestore)
  expect(writes).toHaveLength(2)
  view.rerender(presentation(a, confirmation(a), 14))
  expect(await status().findByText('当前版本的方法仍需完成')).toBeVisible()
  expect(screen.queryByRole('article', { name: '旧版待审建议修改建议' })).not.toBeInTheDocument()
  expect(writes).toHaveLength(2)
  expect(gateRequests).toHaveLength(2)
})

it('downloads only the verified revision and fails closed on server conflict or wrong response revision', async () => {
  const a = makeScope('session-a')
  let exportReads = 0
  const { exports } = fixture([a], (_, __, ordinal) => gate(a, ordinal === 1 ? 13 : 14, true), () => {
    exportReads += 1
    if (exportReads === 1) return packageReply(a, 14)
    if (exportReads === 2) return Response.json({ error: { message: '版次已推进' } }, { status: 409 })
    return packageReply(a, 15)
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  const url = globalThis.URL
  const make = Object.getOwnPropertyDescriptor(url, 'createObjectURL')
  const release = Object.getOwnPropertyDescriptor(url, 'revokeObjectURL')
  const blob = vi.fn(() => 'blob:fixture')
  Object.defineProperty(url, 'createObjectURL', { configurable: true, value: blob })
  Object.defineProperty(url, 'revokeObjectURL', { configurable: true, value: vi.fn() })
  try {
    const view = renderController(presentation(a))
    await latestHistoryAfterLoad()
    view.rerender(presentation(a, confirmation(a), 14))
    await waitFor(() => expect(markdown()).toBeEnabled())
    fireEvent.click(markdown())
    expect(await exportRegion().findByText('Markdown 成果包已下载。')).toBeVisible()
    expect(click).toHaveBeenCalledTimes(1)
    expect(blob).toHaveBeenCalledWith(expect.any(Blob))
    fireEvent.click(json())
    expect(await exportRegion().findByText('版次已推进')).toBeVisible()
    fireEvent.click(json())
    expect(await exportRegion().findByText('成果包与已核对的文稿版本不一致。')).toBeVisible()
    expect(click).toHaveBeenCalledTimes(1)
    expect(exports.map(r => new URL(r.url).searchParams.get('version'))).toEqual(['14', '14', '14'])
    view.rerender(presentation(a, null, 15))
    isBlocked()
    expect(exportRegion().queryByText('成果包与已核对的文稿版本不一致。')).not.toBeInTheDocument()
  } finally {
    if (make) Object.defineProperty(url, 'createObjectURL', make)
    else Reflect.deleteProperty(url, 'createObjectURL')
    if (release) Object.defineProperty(url, 'revokeObjectURL', release)
    else Reflect.deleteProperty(url, 'revokeObjectURL')
  }
})

it.each([200, 401])('never starts an obsolete download after a session changes (%i)', async (statusCode) => {
  const a = makeScope('session-a')
  const next = makeScope('session-b')
  const pending = controlledReply()
  const sessionRejected = vi.fn()
  notices.push(subscribeToSessionRejected(sessionRejected))
  const { exports } = fixture([a], (_, __, ordinal) => gate(a, ordinal === 2 ? 14 : 13, true), () => pending.response)
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  const original = Object.getOwnPropertyDescriptor(globalThis.URL, 'createObjectURL')
  const blob = vi.fn(() => 'blob:fixture')
  Object.defineProperty(globalThis.URL, 'createObjectURL', { configurable: true, value: blob })
  try {
    const view = renderController(presentation(a))
    await latestHistoryAfterLoad()
    view.rerender(presentation(a, confirmation(a), 14))
    await waitFor(() => expect(markdown()).toBeEnabled())
    fireEvent.click(markdown())
    await waitFor(() => expect(exports).toHaveLength(1))
    expect(exports[0].signal.aborted).toBe(false)
    view.rerender(presentation(next))
    await latestHistoryAfterLoad()
    expect(exports[0].signal.aborted).toBe(true)
    await act(async () => {
      pending.respond(statusCode === 200 ? packageReply(a, 14) : Response.json({}, { status: 401 }))
    })
    expect(sessionRejected).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()
    expect(blob).not.toHaveBeenCalled()
    expect(exportRegion().queryByText('Markdown 成果包已下载。')).not.toBeInTheDocument()
    isBlocked()
  } finally {
    if (original) Object.defineProperty(globalThis.URL, 'createObjectURL', original)
    else Reflect.deleteProperty(globalThis.URL, 'createObjectURL')
  }
})


it.each([['same user', 200], ['same user', 401], ['another user', 200], ['another user', 401]] as const)(
  'retires an M5 export before the replacement session reaches the document view (%s, old %i)',
  async (replacement, statusCode) => {
    const a = makeScope('delivery-session-a')
    const b = makeScope('delivery-session-b')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const oldResponse = controlledReply()
    const { exports, writes } = fixture([a], scope => gate(scope, 13, true), () => oldResponse.response)
    const documentFetch = globalThis.fetch
    const oldRejection = vi.fn()
    notices.push(subscribeToSessionRejected(oldRejection))
    let nextSession = false
    let sessionGets = 0
    vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
      if (new URL(request.url).pathname !== '/api/session') return documentFetch(request)
      sessionGets += 1
      return Response.json({
        session_id: nextSession ? b.account : a.account,
        version: 1, status: 'active', allowed_actions: ['logout'], expires_at: '2030-01-01T00:00:00Z',
        user: {
          user_id: nextSession && replacement === 'another user' ? 'second-fixture-user' : 'first-fixture-user',
          email: 'delivery-fixture@example.invalid', display_name: 'Fixture',
        },
      })
    }))

    function SessionView() {
      const { retrySession, sessionState } = useAccount()
      const sessionId = sessionState.status === 'authenticated' ? sessionState.session.sessionId : sessionState.status
      return <>
        <output aria-label="交付会话">{sessionId}</output>
        <button type="button" onClick={() => { nextSession = true; retrySession() }}>重读交付账号</button>
        {sessionId === a.account ? presentation(a, confirmation(a, 13), 13) : null}
      </>
    }

    const label = () => screen.getByLabelText('交付会话').textContent
    const url = globalThis.URL
    const make = Object.getOwnPropertyDescriptor(url, 'createObjectURL')
    const release = Object.getOwnPropertyDescriptor(url, 'revokeObjectURL')
    const blob = vi.fn(() => 'blob:fixture-export')
    Object.defineProperty(url, 'createObjectURL', { configurable: true, value: blob })
    Object.defineProperty(url, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    let atRelease: { visible: string | null; cancelled: boolean } | undefined
    let stop = () => {}
    try {
      render(<QueryClientProvider client={client}><AccountProvider><SessionView /></AccountProvider></QueryClientProvider>)
      await waitFor(() => expect(markdown()).toBeEnabled())
      fireEvent.click(markdown())
      await waitFor(() => expect(exports).toHaveLength(1))
      expect(new URL(exports[0].url).searchParams.get('version')).toBe('13')
      expect(exports[0].signal.aborted).toBe(false)
      stop = client.getQueryCache().subscribe(event => {
        if (atRelease || event.type !== 'updated' || event.query.queryKey.join('/') !== 'account/session') return
        if ((event.query.state.data as { sessionId?: string } | undefined)?.sessionId !== b.account) return
        atRelease = { visible: label(), cancelled: exports[0].signal.aborted }
        // A buffered transport response may still resolve after native abort.
        oldResponse.respond(statusCode === 200 ? packageReply(a, 13) : Response.json({}, { status: 401 }))
      })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重读交付账号' })) })
      expect(atRelease).toEqual({ visible: a.account, cancelled: true })
      await waitFor(() => expect(label()).toBe(b.account))
      expect(click).not.toHaveBeenCalled()
      expect(blob).not.toHaveBeenCalled()
      expect(oldRejection).not.toHaveBeenCalled()
      expect(writes).toEqual([])
      expect(exports).toHaveLength(1)
      expect(sessionGets).toBe(2)
      await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['private'] })).toHaveLength(0))
    } finally {
      stop()
      if (make) Object.defineProperty(url, 'createObjectURL', make)
      else Reflect.deleteProperty(url, 'createObjectURL')
      if (release) Object.defineProperty(url, 'revokeObjectURL', release)
      else Reflect.deleteProperty(url, 'revokeObjectURL')
    }
  },
)


it.each([200, 401])('cancels an in-flight export when the approved revision changes (%i)', async statusCode => {
  const a = makeScope('same-delivery-visit')
  const old = controlledReply()
  let version = 13
  let downloadsRequested = 0
  const { exports, writes } = fixture([a], scope => gate(scope, version, true), () => {
    downloadsRequested += 1
    return downloadsRequested === 1 ? old.response : packageReply(a, version)
  })
  const rejected = vi.fn()
  notices.push(subscribeToSessionRejected(rejected))
  const url = globalThis.URL
  const make = Object.getOwnPropertyDescriptor(url, 'createObjectURL')
  const release = Object.getOwnPropertyDescriptor(url, 'revokeObjectURL')
  Object.defineProperty(url, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:fixture-export') })
  Object.defineProperty(url, 'revokeObjectURL', { configurable: true, value: vi.fn() })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  try {
    const view = renderController(presentation(a, confirmation(a, 13), 13))
    await waitFor(() => expect(markdown()).toBeEnabled())
    fireEvent.click(markdown())
    await waitFor(() => expect(exports).toHaveLength(1))
    version = 14
    view.rerender(presentation(a, confirmation(a, version), version))
    expect(exports[0].signal.aborted).toBe(true)
    await act(async () => { old.respond(statusCode === 200 ? packageReply(a, 13) : Response.json({}, { status: 401 })) })
    expect(click).not.toHaveBeenCalled()
    expect(rejected).not.toHaveBeenCalled()
    await waitFor(() => expect(markdown()).toBeEnabled())
    fireEvent.click(markdown())
    expect(await exportRegion().findByText('Markdown 成果包已下载。')).toBeVisible()
    expect(exports.map(request => new URL(request.url).searchParams.get('version'))).toEqual(['13', '14'])
    expect(click).toHaveBeenCalledTimes(1)
    expect(writes).toEqual([])
  } finally {
    if (make) Object.defineProperty(url, 'createObjectURL', make)
    else Reflect.deleteProperty(url, 'createObjectURL')
    if (release) Object.defineProperty(url, 'revokeObjectURL', release)
    else Reflect.deleteProperty(url, 'revokeObjectURL')
  }
})

function savedDraft(scope: M5DeliveryScope, version: number, autoVerify = true): M5DraftReceipt {
  return { kind: 'saved-draft', scope, document: mapM5ResearchDocument(revision(scope, version)), autoVerify }
}

function remembered(scope: M5DeliveryScope, ...versions: number[]): M5KnownHistory {
  return { scope, versions: versions.map(version => mapM5ResearchDocument(revision(scope, version))) }
}

function displayedHistory() {
  return latestHistory().getAllByRole('listitem').map(row => row.querySelector('strong')?.textContent)
}

it('advances both saved drafts and confirmation with complete earlier receipts and no repeated history read', async () => {
  const a = makeScope('session-a')
  const initial = controlledReply(), saving = controlledReply(), restoring = controlledReply(), confirming = controlledReply()
  const replies = [initial, saving, restoring, confirming]
  const { all, gateRequests } = fixture([a], (_scope, _, ordinal) => replies[ordinal - 1].response, undefined, true)
  const view = renderController(presentation(a))
  await waitFor(() => expect(gateRequests).toHaveLength(1))
  await waitFor(() => expect(all.some(r => new URL(r.url).pathname.endsWith('/versions'))).toBe(true))
  view.rerender(presentation(a, savedDraft(a, 16), 16, remembered(a, 14, 15, 16)))
  expect(latestHistory().getByText('当前版本').closest('li')).toHaveTextContent('第 16 版')
  expect(latestHistory().getByRole('button', { name: '恢复第 14 版' })).toBeDisabled()
  isBlocked()
  await waitFor(() => expect(gateRequests).toHaveLength(2))
  await act(async () => { saving.respond(gate(a, 16, true)) })
  expect(status().getByRole('button', { name: '完成研究' })).toBeEnabled()
  expect(latestHistory().getByRole('button', { name: '恢复第 14 版' })).toBeEnabled()
  isBlocked()
  expect(displayedHistory()).toEqual(['第 16 版', '第 15 版', '第 14 版', '第 13 版', '第 12 版'])
  await act(async () => { initial.respond(gate(a, 13, true)) })
  expect(status().getByRole('button', { name: '完成研究' })).toBeEnabled()
  expect(screen.queryByRole('article', { name: '旧版待审建议修改建议' })).not.toBeInTheDocument()

  view.rerender(presentation(a, savedDraft(a, 17), 17, remembered(a, 14, 15, 16, 17)))
  expect(latestHistory().getByRole('button', { name: '恢复第 16 版' })).toBeDisabled()
  await waitFor(() => expect(gateRequests).toHaveLength(3))
  await act(async () => { restoring.respond(gate(a, 17, false, '当前草稿不能交付')) })
  expect(await status().findByText('当前草稿不能交付')).toBeVisible()
  isBlocked()
  view.rerender(presentation(a, confirmation(a, 18), 18, remembered(a, 14, 15, 16, 17)))
  await waitFor(() => expect(gateRequests).toHaveLength(4))
  await act(async () => { confirming.respond(gate(a, 18, false, '当前确认版还需完成其他检查')) })
  expect(await status().findByText('当前确认版还需完成其他检查')).toBeVisible()
  expect(displayedHistory()).toEqual(['第 18 版', '第 17 版', '第 16 版', '第 15 版', '第 14 版', '第 13 版', '第 12 版'])
  expect(all.filter(request => new URL(request.url).pathname.endsWith('/versions'))).toHaveLength(1)
  expect(all.every(r => r.method === 'GET')).toBe(true)
  isBlocked()
})

it.each([401, 200])('discards a late draft check (%i) and remembered history from a previous same-ID session', async code => {
  const a = makeScope('first-session')
  const b = makeScope('next-session')
  const held = controlledReply()
  const sessionRejected = vi.fn()
  notices.push(subscribeToSessionRejected(sessionRejected))
  const { gateRequests } = fixture([a], (scope, _, ordinal) => ordinal === 2 ? held.response : gate(scope, 13, false, '本次打开的状态'))
  const draft = savedDraft(a, 16)
  const history = remembered(a, 14, 15, 16)
  const view = renderController(presentation(a))
  await latestHistoryAfterLoad()
  view.rerender(presentation(a, draft, 16, history))
  await waitFor(() => expect(gateRequests).toHaveLength(2))
  view.rerender(presentation(b, draft, 13, history))
  await latestHistoryAfterLoad()
  expect(await status().findByText('本次打开的状态')).toBeVisible()
  expect(gateRequests[1].signal.aborted).toBe(true)
  await act(async () => { held.respond(code === 200 ? gate(a, 16, true) : Response.json({}, { status: code })) })
  expect(displayedHistory()).toEqual(['第 13 版', '第 12 版'])
  expect(status().getByText('本次打开的状态')).toBeVisible()
  expect(sessionRejected).not.toHaveBeenCalled()
  isBlocked()
})

it.each(['wrong-version', 'unavailable'])(
  'keeps a saved draft honest on a %s gate failure and checks it only once on explicit retry', async (kind) => {
  const a = makeScope('session-a')
  const initialFailure = kind === 'unavailable' ? Response.json({}, { status: 503 }) : gate(a, 15, true)
  const { all, gateRequests } = fixture([a], (scope, _, ordinal) => ordinal === 1 ? gate(scope, 13, true)
    : ordinal === 2 ? initialFailure : gate(scope, 16, false, '手动核对的当前结果'))
  const view = renderController(presentation(a))
  await latestHistoryAfterLoad()
  view.rerender(presentation(a, savedDraft(a, 16, false), 16, remembered(a, 14, 15)))
  const recheck = status().getByRole('button', { name: '重新检查交付状态' })
  expect(gateRequests).toHaveLength(1)
  expect(latestHistory().getByRole('button', { name: '恢复第 14 版' })).toBeDisabled()
  fireEvent.click(recheck)
  expect(await status().findByText('暂时无法核对当前草稿的交付状态。')).toBeVisible()
  expect(status().queryByText('文稿已确认，但还没有核对交付状态。')).not.toBeInTheDocument()
  isBlocked()
  fireEvent.click(status().getByRole('button', { name: '重新检查交付状态' }))
  expect(await status().findByText('手动核对的当前结果')).toBeVisible()
  expect(gateRequests).toHaveLength(3)
  expect(all.filter(r => new URL(r.url).pathname.endsWith('/versions'))).toHaveLength(1)
  expect(all.every(r => r.method === 'GET')).toBe(true)
  expect(latestHistory().getByRole('button', { name: '恢复第 14 版' })).toBeEnabled()
  isBlocked()
})

it('conditionally reads proposal details, lets the researcher reject a stale suggestion and clears the same gate', async () => {
  const a = makeScope('session-a')
  let version = 15
  let pending = true
  const all: Request[] = []
  const oldProposal = {
    proposal_id: 'still-pending', document_id: a.documentId, task_id: a.taskId, theory_plan_id: a.theoryPlanId,
    status: 'pending', kind: 'revise_section', base_document_version: 15,
    title: '旧版待审建议', rationale: '合成证明：保留较新版', proposed_sections: [],
    knowledge_release_id: 'release-1', user_id: 'fixture-owner', agent_run_id: 'fixture-run',
  }
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    all.push(request)
    if (request.method === 'POST' && path === '/api/research-document-proposals/still-pending/reject') {
      pending = false
      return Response.json({ ...oldProposal, status: 'rejected', decision_reason: '保留现在的文本。' })
    }
    if (request.method !== 'GET') throw new Error('Unexpected proposal write')
    if (path.endsWith('/research-documents')) return Response.json({ items: [revision(a, version)] })
    if (path.endsWith('/research-document-proposals')) return Response.json({ items: pending ? [oldProposal] : [] })
    if (path.endsWith('/versions')) return Response.json({ items: [...new Set([version, 15, 14])].map(v => revision(a, v)) })
    if (path.endsWith('/completion-gate')) return Response.json({
      document_id: a.documentId, version, ready: false, pending_proposal_count: pending ? 1 : 0,
      blockers: [pending ? '仍有一条建议，不能完成' : '当前草稿保持未完成'], checks: [],
    })
    throw new Error('Unexpected proposal read')
  }))
  const view = renderController(presentation(a, null, 15))
  await latestHistoryAfterLoad()
  const accept = () => screen.getByRole('button', { name: '接受建议' })
  const reject = () => screen.getByRole('button', { name: '拒绝建议' })
  expect(accept()).toBeEnabled()
  const at = all.length
  version = 16
  view.rerender(presentation(a, savedDraft(a, 16), 16, remembered(a, 15)))
  expect(await status().findByText('仍有一条建议，不能完成')).toBeVisible()
  expect(accept()).toBeDisabled()
  expect(all.slice(at).map(r => new URL(r.url).pathname.split('/').at(-1))).toEqual(['completion-gate', 'research-document-proposals'])
  fireEvent.click(accept())
  expect(all.filter(r => r.method !== 'GET')).toHaveLength(0)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '保留现在的文本。' } })
  expect(reject()).toBeEnabled()
  fireEvent.click(reject())
  expect(await status().findByText('当前草稿保持未完成')).toBeVisible()
  expect(status().queryByText('仍有一条建议，不能完成')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '接受建议' })).not.toBeInTheDocument()
  const writes = all.filter(r => r.method !== 'GET')
  expect(writes).toHaveLength(1)
  expect(await writes[0].clone().json()).toEqual({ reason: '保留现在的文本。' })
  expect(latestHistory().getByText('当前版本').closest('li')).toHaveTextContent('第 16 版')
  isBlocked()
})

it('does not let a delayed same-revision broad read replace the finished manual check', async () => {
  const a = makeScope('session-a')
  let version = 13
  const manual = controlledReply()
  const delayedBroadGate = controlledReply()
  const gates: Request[] = []
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (path.endsWith('/research-documents')) return Response.json({ items: [revision(a, version)] })
    if (path.endsWith('/research-document-proposals')) return Response.json({ items: [] })
    if (path.endsWith('/versions')) return Response.json({ items: [revision(a, version), revision(a, 12)] })
    if (path.endsWith('/completion-gate')) {
      gates.push(request)
      return gates.length === 1 ? gate(a, 13, false) : gates.length === 2 ? manual.response : delayedBroadGate.response
    }
    throw new Error('Unexpected manual check fixture request')
  }))
  const draft = savedDraft(a, 16, false)
  const view = renderHook(({ receipt }: { receipt: M5RevisionReceipt | null }) => {
    const currentVersion = receipt?.document.version ?? 13
    return useM5DeliveryReads(a, { revisionId: revision(a, currentVersion).revision_id, version: currentVersion }, receipt)
  }, { initialProps: { receipt: null } })
  await waitFor(() => expect(view.result.current.state?.document?.version).toBe(13))
  version = 16
  view.rerender({ receipt: draft })
  act(() => { view.result.current.retry() })
  await waitFor(() => expect(gates).toHaveLength(2))
  let refresh: Promise<unknown>
  act(() => { refresh = view.result.current.refresh() })
  await waitFor(() => expect(gates).toHaveLength(3))
  await act(async () => { manual.respond(gate(a, 16, false, '手动核对后的稳定结果')) })
  expect(view.result.current.state?.completion.blockers).toEqual(['手动核对后的稳定结果'])
  await act(async () => { delayedBroadGate.respond(gate(a, 16, true)); await refresh })
  expect(view.result.current.state?.completion.blockers).toEqual(['手动核对后的稳定结果'])
  expect(view.result.current.state?.completion.ready).toBe(false)
  expect(view.result.current.state?.completion.completed).toBe(false)
})

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { listResearchDocuments } from '../api/researchWorkspace'
import { mapM5ResearchDocument } from '../api/m5ResearchDelivery'
import { subscribeToSessionRejected } from '../api/sessionEvents'
import { M5ResearchDeliveryController } from '../app/research-workspace/M5ResearchDeliveryController'
import type { M5ConfirmationReceipt, M5DeliveryScope } from '../app/research-workspace/useM5DeliveryReads'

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

function presentation(scope: M5DeliveryScope, receipt: M5ConfirmationReceipt | null = null, version = 13) {
  return (
    <M5ResearchDeliveryController scope={scope} receipt={receipt}
      displayed={{ revisionId: revision(scope, version).revision_id, version }}
      conversationId={null} saveState="saved" onChanged={vi.fn()} />
  )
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
  const view = render(presentation(a))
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
    const view = render(presentation(a))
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
  const view = render(presentation(a))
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
  const view = render(presentation(a))
  await latestHistoryAfterLoad()
  view.rerender(presentation(a, confirmation(a), 14))
  await waitFor(() => expect(sessionRejected).toHaveBeenCalledTimes(1))
  expect(gateRequests[1].signal.aborted).toBe(false)
})

it('never treats an ordinary displayed draft, re-render, or foreign receipt as confirmation', async () => {
  const a = makeScope('session-a')
  const unrelated = makeScope('session-a', 'other')
  const { gateRequests } = fixture([a], () => gate(a, 13, true))
  const view = render(presentation(a))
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
  const view = render(presentation(a))
  await latestHistoryAfterLoad()
  view.rerender(presentation(a, null, 14))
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
    const view = render(presentation(a))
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
    const view = render(presentation(a))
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

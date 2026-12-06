import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render as renderTree, screen, waitFor } from '@testing-library/react'
import { type ReactElement, useMemo } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { subscribeToSessionRejected } from '../api/sessionEvents'
import { useM5DeliveryReads, type M5DeliveryScope } from '../app/research-workspace/useM5DeliveryReads'
import { useResearchDocumentReadOwner } from '../app/research-workspace/researchDocumentReadOwner'
import { useResearchDocumentVersionHistory } from '../app/research-workspace/useResearchDocumentVersionHistory'

type ResearchDocumentResponse = NonNullable<Parameters<typeof useResearchDocumentVersionHistory>[2]>

const date = '2026-12-01T00:00:00Z'
const notices: Array<() => void> = []

function revision(id: string, version: number, stamp = 'original'): ResearchDocumentResponse {
  return {
    document_id: id, task_id: 'fixture-task-' + id, theory_plan_id: 'fixture-plan-' + id, knowledge_release_id: 'fixture-release',
    revision_id: id + '-' + version + '-' + stamp, version, title: 'Fixture', change_summary: stamp, status: 'draft',
    actor: 'user', restored_from_version: null, confirmed_at: null, research_analysis: null, created_at: date, sections: [],
    formatting: { template_id: 'fixture', csl_style_id: 'fixture', locale: 'zh-CN' },
  }
}

function Writing({ document, account, visit, generation = 0 }: {
  document: ResearchDocumentResponse; account: string; visit: number; generation?: number
}) {
  const { task_id: taskId, document_id: documentId, theory_plan_id: theoryPlanId, revision_id: revisionId, version } = document
  const scope = useMemo<M5DeliveryScope>(() => ({
    account, taskId, theoryPlanId: theoryPlanId!, documentId,
    lineage: Symbol(String(visit)),
  }), [account, documentId, taskId, theoryPlanId, visit])
  const readOwner = useResearchDocumentReadOwner('fixture-user', account)
  const native = useResearchDocumentVersionHistory(taskId, account, document, generation, scope, readOwner)
  const m5 = useM5DeliveryReads(scope, { revisionId, version }, null, native.readInitialHistory)
  return <>
    <output aria-label="workbench-history">{native.status}:{native.versions.map(row => row.change_summary).join(',')}</output>
    <output aria-label="delivery-history">{m5.state?.versions.map(row => row.changeSummary).join(',') ?? 'not loaded'}</output>
    <output aria-label="delivery-status">{m5.failure ?? String(m5.state?.completion.ready ?? false)}</output>
    <button type="button" onClick={m5.retry}>Try again</button>
  </>
}

function render(element: ReactElement) {
  const client = new QueryClient()
  return renderTree(element, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
}

type Pending = { request: Request; respond(response: Response): void }

function controlled({ holdProposals = false }: { holdProposals?: boolean } = {}) {
  const a = revision('a', 3)
  const b = revision('b', 3)
  const documents = [a, b]
  const histories: Pending[] = []
  const proposals: Pending[] = []
  const gates: Request[] = []
  const writes: Request[] = []
  // Use the generated SDK and its real Request / interceptors. This transport
  // can deliberately deliver a 401 even after the Request was cancelled.
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(input)
    const path = new URL(request.url).pathname
    const doc = documents.find(row => path.includes('/' + row.task_id + '/') || path.includes('/' + row.document_id + '/'))
    if (request.method !== 'GET') writes.push(request)
    if (!doc) throw new Error('Unexpected fixture path: ' + path)
    if (path.endsWith('/versions')) return new Promise<Response>(respond => histories.push({ request, respond }))
    if (path.endsWith('/research-documents')) return Promise.resolve(Response.json({ items: [doc] }))
    if (path.endsWith('/research-document-proposals')) return holdProposals
      ? new Promise<Response>(respond => proposals.push({ request, respond }))
      : Promise.resolve(Response.json({ items: [] }))
    if (!path.endsWith('/completion-gate')) throw new Error('Unexpected fixture path: ' + path)
    gates.push(request)
    return Promise.resolve(Response.json({
      document_id: doc.document_id, version: doc.version, ready: true, pending_proposal_count: 0, blockers: [], checks: [],
    }))
  }))
  async function pick(pool: Pending[], index: number) {
    await waitFor(() => expect(pool[index]).toBeDefined())
    return pool[index]!
  }
  return { a, b, histories, proposals, gates, writes, pick }
}

const native = () => screen.getByLabelText('workbench-history')
const delivery = () => screen.getByLabelText('delivery-history')
const status = () => screen.getByLabelText('delivery-status')

async function provide(pending: Pending, ...rows: ResearchDocumentResponse[]) {
  await act(async () => { pending.respond(Response.json({ items: rows })) })
}

async function fail(pending: Pending, code: number) {
  await act(async () => { pending.respond(Response.json({ error: { message: 'Fixture request failed' } }, { status: code })) })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  notices.splice(0).forEach(stop => stop())
})

it('reuses the already rendered response for the initial delivery view without a second history request', async () => {
  const f = controlled({ holdProposals: true })
  render(<Writing document={f.a} account="session-one" visit={1} />)
  const pending = await f.pick(f.histories, 0)
  const proposal = await f.pick(f.proposals, 0)
  await provide(pending, f.a, revision('a', 2, 'older'))
  expect(native()).toHaveTextContent('ready:original,older')
  expect(delivery()).toHaveTextContent('not loaded')
  await provide(proposal)
  await waitFor(() => expect(f.gates).toHaveLength(1))
  expect(f.histories).toHaveLength(1)
  await waitFor(() => expect(delivery()).toHaveTextContent('original,older'))
  expect(status()).toHaveTextContent('true')
  expect(f.writes).toHaveLength(0)
})

it('retains a single in-flight history request while allowing the completion gate to proceed', async () => {
  const f = controlled()
  render(<Writing document={f.a} account="session-one" visit={1} />)
  const pending = await f.pick(f.histories, 0)
  await waitFor(() => expect(f.gates).toHaveLength(1))
  expect(f.histories).toHaveLength(1)
  expect(native()).toHaveTextContent('pending')
  await provide(pending, f.a, revision('a', 2, 'older'))
  await waitFor(() => expect(delivery()).toHaveTextContent('original,older'))
  expect(f.writes).toHaveLength(0)
})

it('never reuses a different exact revision, even when the version number has not changed', async () => {
  const f = controlled()
  render(<Writing document={f.a} account="session-one" visit={1} />)
  await provide(await f.pick(f.histories, 0), revision('a', 3, 'other-revision'), revision('a', 1, 'ignore'))
  await provide(await f.pick(f.histories, 1), f.a, revision('a', 2, 'live-server'))
  await waitFor(() => expect(delivery()).toHaveTextContent('original,live-server'))
  expect(delivery()).not.toHaveTextContent('ignore')
  expect(f.gates).toHaveLength(1)
  expect(f.writes).toHaveLength(0)
})

it('does not cache failed history and issues exactly one fresh request on explicit retry', async () => {
  const f = controlled()
  render(<Writing document={f.a} account="session-one" visit={1} />)
  await fail(await f.pick(f.histories, 0), 503)
  await fail(await f.pick(f.histories, 1), 503)
  await waitFor(() => expect(status()).toHaveTextContent('Fixture request failed'))
  expect(native()).toHaveTextContent('unavailable')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await provide(await f.pick(f.histories, 2), f.a, revision('a', 2, 'fresh-after-retry'))
  await waitFor(() => expect(delivery()).toHaveTextContent('original,fresh-after-retry'))
  expect(f.histories).toHaveLength(3)
  expect(f.gates).toHaveLength(2)
  expect(f.writes).toHaveLength(0)
})

it('aborts old HTTP on A→B→A and same-account session replacement, including a late 401', async () => {
  const f = controlled()
  const rejected = vi.fn()
  notices.push(subscribeToSessionRejected(rejected))
  const ui = render(<Writing document={f.a} account="session-one" visit={1} />)
  const firstA = await f.pick(f.histories, 0)
  await waitFor(() => expect(f.gates).toHaveLength(1))
  ui.rerender(<Writing document={f.b} account="session-one" visit={2} />)
  const firstB = await f.pick(f.histories, 1)
  await waitFor(() => expect(f.gates).toHaveLength(2))
  ui.rerender(<Writing document={f.a} account="session-one" visit={3} />)
  const returnedA = await f.pick(f.histories, 2)
  await waitFor(() => expect(f.gates).toHaveLength(3))
  expect(firstA.request.signal.aborted).toBe(true)
  expect(firstB.request.signal.aborted).toBe(true)

  ui.rerender(<Writing document={f.a} account="session-two" visit={4} />)
  const newSession = await f.pick(f.histories, 3)
  await provide(newSession, f.a, revision('a', 2, 'latest-session'))
  await waitFor(() => expect(delivery()).toHaveTextContent('original,latest-session'))
  expect(returnedA.request.signal.aborted).toBe(true)
  await fail(firstA, 401)
  await provide(firstB, f.b, revision('b', 1, 'former-document'))
  await fail(returnedA, 401)
  expect(delivery()).toHaveTextContent('original,latest-session')
  expect(native()).toHaveTextContent('ready:original,latest-session')
  expect(rejected).not.toHaveBeenCalled()
  expect(f.histories).toHaveLength(4)
  expect(f.gates).toHaveLength(4)
  expect(f.writes).toHaveLength(0)
})

it('does not replay native history when the delivery view reopens after a settled read', async () => {
  const f = controlled()
  const ui = render(<Writing document={f.a} account="session-one" visit={1} />)
  await provide(await f.pick(f.histories, 0), f.a, revision('a', 2, 'original-visit'))
  await waitFor(() => expect(delivery()).toHaveTextContent('original,original-visit'))
  ui.rerender(<Writing document={f.a} account="session-one" visit={2} />)
  await provide(await f.pick(f.histories, 1), f.a, revision('a', 1, 'reopened-live-history'))
  await waitFor(() => expect(delivery()).toHaveTextContent('original,reopened-live-history'))
  expect(f.histories).toHaveLength(2)
  expect(f.gates).toHaveLength(2)
  expect(f.writes).toHaveLength(0)
})

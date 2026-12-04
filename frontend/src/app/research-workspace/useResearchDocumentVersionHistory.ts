import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { listResearchDocumentVersions } from '../../api/researchWorkspace'
import { mapM5ResearchDocument, type M5InitialHistoryReader } from '../../api/m5ResearchDelivery'
import type { ResearchDocumentReadOwner } from './researchDocumentReadOwner'
import type { M5DeliveryScope, M5HistoryRevision, M5KnownHistory } from './useM5DeliveryReads'

type Version = NonNullable<Awaited<ReturnType<typeof listResearchDocumentVersions>>['data']>['items'][number]
type VersionMetadata = Readonly<Pick<Version,
  'document_id' | 'task_id' | 'theory_plan_id' | 'revision_id' | 'version' | 'status'
  | 'actor' | 'created_at' | 'change_summary' | 'restored_from_version'>>

function deliveryMetadata(row: VersionMetadata): M5HistoryRevision {
  return {
    documentId: row.document_id, taskId: row.task_id, theoryPlanId: row.theory_plan_id,
    revisionId: row.revision_id, version: row.version, status: row.status,
    actor: row.actor, createdAt: row.created_at, changeSummary: row.change_summary,
    restoredFromVersion: row.restored_from_version,
  }
}

type Scope = {
  account: string
  taskId: string
  documentId: string
  theoryPlanId: string | null
  refreshGeneration: number
}
type DeliveryVisit = { scope: M5DeliveryScope; revisionId: string; version: number }
type InitialRead = {
  scope: Scope
  visit: DeliveryVisit | null
  request: ReturnType<typeof listResearchDocumentVersions> | null
}
type ReadStatus = 'pending' | 'ready' | 'unavailable'
type History = { scope: Scope; status: ReadStatus; fetched: readonly Version[]; known: readonly Version[] }
const empty: readonly Version[] = []

export function useResearchDocumentVersionHistory(
  taskId: string | undefined,
  account: string,
  selectedDocument: Version | null,
  refreshGeneration: number,
  deliveryScope: M5DeliveryScope | null,
  readOwner: ResearchDocumentReadOwner,
) {
  const document = selectedDocument?.task_id === taskId ? selectedDocument : null
  const documentId = document?.document_id
  const theoryPlanId = document?.theory_plan_id ?? null
  const revisionId = document?.revision_id
  const documentVersion = document?.version
  const scope = useMemo<Scope | null>(() => taskId && documentId
    ? { account, taskId, documentId, theoryPlanId, refreshGeneration }
    : null, [account, documentId, refreshGeneration, taskId, theoryPlanId])
  const visit = useMemo<DeliveryVisit | null>(() =>
    deliveryScope && scope && revisionId && documentVersion !== undefined && deliveryScope.account === scope.account
      && deliveryScope.taskId === scope.taskId && deliveryScope.theoryPlanId === scope.theoryPlanId
      && deliveryScope.documentId === scope.documentId
      ? { scope: deliveryScope, revisionId, version: documentVersion }
      : null, [deliveryScope, documentVersion, revisionId, scope])
  const activeVisit = useRef<DeliveryVisit | null>(null)
  const initial = useRef<InitialRead | null>(null)
  useLayoutEffect(() => {
    activeVisit.current = visit
    if (initial.current && initial.current.visit !== visit) initial.current.request = null
    return () => { activeVisit.current = null }
  }, [visit])
  const [history, setHistory] = useState<History | null>(null)

  useLayoutEffect(() => {
    if (!scope) return
    const read = readOwner('history', ({ signal }) =>
      listResearchDocumentVersions({ path: { document_id: scope.documentId }, signal }))
    const opened = activeVisit.current
    initial.current = { scope, visit: opened, request: opened ? read.result : null }
    const complete = (rows: readonly Version[] | null) => {
      if (read.isRetired()) return
      const fetched = rows?.filter(item => item.document_id === scope.documentId && item.task_id === scope.taskId) ?? empty
      setHistory(current => ({
        scope,
        status: rows ? 'ready' : 'unavailable',
        fetched,
        known: current?.scope === scope ? current.known : empty,
      }))
    }
    void read.result.then(({ data }) => complete(data?.items ?? null))
      .catch(() => complete(null))
    return () => {
      initial.current = null
      read.cancel()
    }
  }, [readOwner, scope])

  // An initial M5 read can borrow only the same committed, authenticated visit
  // and exact displayed revision. Never share across reopens or explicit loads.
  const readInitialHistory = useCallback<M5InitialHistoryReader>(async (selected, signal) => {
    signal?.throwIfAborted()
    const start = initial.current
    const opened = start?.visit
    const pending = start?.request
    if (!start || start.scope !== scope || !pending || !opened || opened !== activeVisit.current
      || opened.scope.documentId !== selected.documentId || opened.scope.taskId !== selected.taskId
      || opened.scope.theoryPlanId !== selected.theoryPlanId || opened.revisionId !== selected.revisionId
      || opened.version !== selected.version) return null
    start.request = null
    const result = await pending.catch(() => null)
    signal?.throwIfAborted()
    if (initial.current !== start || activeVisit.current !== opened) return null
    const rows = result?.data?.items
    const latest = rows?.[0]
    // Failure, a concurrently advanced version or a row from outside this
    // document/theory is never offered. M5 can still request its own live list.
    return latest?.version === selected.version && latest.revision_id === selected.revisionId
      && rows?.every(row => row.document_id === selected.documentId && row.task_id === selected.taskId
        && row.theory_plan_id === selected.theoryPlanId) ? rows.map(mapM5ResearchDocument) : null
  }, [scope])

  const rememberVersion = useCallback((version: Version) => {
    if (!scope || initial.current?.scope !== scope || version.document_id !== scope.documentId
      || version.task_id !== scope.taskId || version.theory_plan_id !== scope.theoryPlanId) return
    setHistory(current => ({
      scope,
      status: current?.scope === scope ? current.status : 'pending',
      fetched: current?.scope === scope ? current.fetched : empty,
      // The existing Workbench difference viewer can use this original
      // response; the delivery panel receives only lightweight row fields.
      known: [version, ...(current?.scope === scope ? current.known.filter(item => item.version !== version.version) : empty)],
    }))
  }, [scope])

  const versions = useMemo(() => {
    // A new document/session or refresh is a new scope, even at the same
    // numeric version. Do not render the previous scope's rows while loading.
    if (!document || !scope || history?.scope !== scope) return empty
    // Earlier revisions for this document are immutable. Overlay the active
    // revision and known write receipts instead of fetching the whole list
    // again on every autosave or letting a delayed read replace the active row.
    const prior = new Map<number, Version>()
    for (const item of [...history.fetched, ...history.known]) {
      if (item.version < document.version) prior.set(item.version, item)
    }
    return [document, ...[...prior.values()].sort((a, b) => b.version - a.version)]
  }, [document, history, scope])
  const status = scope && history?.scope === scope ? history.status : 'pending'
  const known = scope && history?.scope === scope ? history.known : empty
  const knownDeliveryHistory = useMemo<M5KnownHistory | null>(() => deliveryScope && scope && known.length > 0
    && deliveryScope.account === scope.account && deliveryScope.taskId === scope.taskId
    && deliveryScope.documentId === scope.documentId && deliveryScope.theoryPlanId === scope.theoryPlanId
    ? { scope: deliveryScope, versions: known.map(deliveryMetadata) } : null,
  [deliveryScope, known, scope])
  return { versions, rememberVersion, status, readInitialHistory, knownDeliveryHistory }
}

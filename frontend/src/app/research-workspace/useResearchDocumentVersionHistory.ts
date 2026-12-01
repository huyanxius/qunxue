import { useEffect, useMemo, useRef, useState } from 'react'

import { listResearchDocumentVersions } from '../../api/researchWorkspace'
import { usePrivateQueryKey } from '../../query/privateQueryKey'

type Version = NonNullable<Awaited<ReturnType<typeof listResearchDocumentVersions>>['data']>['items'][number]
type Scope = { account: string; taskId: string; documentId: string; refreshGeneration: number }
type ReadStatus = 'pending' | 'ready' | 'unavailable'
type History = { scope: Scope; status: ReadStatus; fetched: readonly Version[]; known: readonly Version[] }
const empty: readonly Version[] = []

export function useResearchDocumentVersionHistory(
  taskId: string | undefined,
  userId: string | null,
  selectedDocument: Version | null,
  refreshGeneration: number,
) {
  const document = selectedDocument?.task_id === taskId ? selectedDocument : null
  const account = JSON.stringify(usePrivateQueryKey(userId))
  const documentId = document?.document_id
  const scope = useMemo(() => taskId && documentId
    ? { account, taskId, documentId, refreshGeneration }
    : null, [account, documentId, refreshGeneration, taskId])
  const active = useRef<Scope | null>(null)
  const [history, setHistory] = useState<History | null>(null)

  useEffect(() => {
    if (!scope) return
    const controller = new AbortController()
    active.current = scope
    const complete = (rows: readonly Version[] | null) => {
      if (controller.signal.aborted) return
      const fetched = rows?.filter(item => item.document_id === scope.documentId && item.task_id === scope.taskId) ?? empty
      setHistory(current => ({
        scope,
        status: rows ? 'ready' : 'unavailable',
        fetched,
        known: current?.scope === scope ? current.known : empty,
      }))
    }
    void listResearchDocumentVersions({ path: { document_id: scope.documentId }, signal: controller.signal })
      .then(({ data }) => complete(data?.items ?? null))
      .catch(() => complete(null))
    return () => {
      active.current = null
      controller.abort()
    }
  }, [scope])

  function rememberVersion(version: Version) {
    if (!scope || active.current !== scope || version.document_id !== scope.documentId || version.task_id !== scope.taskId) return
    setHistory(current => ({
      scope,
      status: current?.scope === scope ? current.status : 'pending',
      fetched: current?.scope === scope ? current.fetched : empty,
      known: [version, ...(current?.scope === scope ? current.known.filter(item => item.version !== version.version) : empty)],
    }))
  }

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
  return { versions, rememberVersion, status }
}

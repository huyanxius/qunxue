import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'

import {
  loadM5ResearchDelivery,
  readM5CompletionGate,
  type M5CompletionStatus,
  type M5DeliveryDetails,
  type M5InitialHistoryReader,
  type M5ResearchDeliveryState,
  type M5ResearchDocument,
} from '../../api/m5ResearchDelivery'

// The Workbench replaces this identity on a new authenticated visit, theory, or document.
export type M5DeliveryScope = Readonly<{
  taskId: string
  theoryPlanId: string
  documentId: string | null
  account: string
  lineage: symbol
}>

export type M5ConfirmationReceipt = Readonly<{
  scope: M5DeliveryScope
  document: M5ResearchDocument
}>

type BroadRead = Readonly<{
  scope: M5DeliveryScope
  details: M5DeliveryDetails | null
  state: M5ResearchDeliveryState | null
  failure: string | null
}>

type Check = Readonly<{ receipt: M5ConfirmationReceipt }> & (
  | { status: 'checking' | 'failed' }
  | { status: 'verified'; result: M5CompletionStatus }
)

type DisplayedRevision = Pick<M5ResearchDocument, 'revisionId' | 'version'>

function belongsToDocument(document: M5ResearchDocument, scope: M5DeliveryScope) {
  return document.taskId === scope.taskId
    && document.theoryPlanId === scope.theoryPlanId
    && (scope.documentId === null || document.documentId === scope.documentId)
}

function matchesDisplayed(document: M5ResearchDocument, displayed: DisplayedRevision | null) {
  return displayed === null || (document.revisionId === displayed.revisionId && document.version === displayed.version)
}

function earlierHistory(document: M5ResearchDocument, versions: readonly M5ResearchDocument[]) {
  const earlier = new Map<number, M5ResearchDocument>()
  for (const revision of versions) {
    if (revision.documentId === document.documentId && revision.taskId === document.taskId
      && revision.theoryPlanId === document.theoryPlanId && revision.version < document.version) {
      earlier.set(revision.version, revision)
    }
  }
  return [document, ...Array.from(earlier.values()).sort((a, b) => b.version - a.version)]
}

function unverified(document: M5ResearchDocument): M5CompletionStatus {
  return {
    documentId: document.documentId,
    version: null,
    ready: false,
    completed: document.status === 'confirmed',
    pendingProposalCount: 0,
    blockers: [],
    checks: [],
  }
}

export function useM5DeliveryReads(
  scope: M5DeliveryScope,
  displayed: DisplayedRevision | null,
  incomingReceipt: M5ConfirmationReceipt | null,
  readInitialHistory?: M5InitialHistoryReader,
) {
  const receipt = incomingReceipt?.scope === scope
    && scope.documentId === incomingReceipt.document.documentId
    && belongsToDocument(incomingReceipt.document, scope)
    && incomingReceipt.document.status === 'confirmed'
    && displayed !== null
    && matchesDisplayed(incomingReceipt.document, displayed)
    ? incomingReceipt : null

  const [broad, setBroad] = useState<BroadRead | null>(null)
  const [check, setCheck] = useState<Check | null>(null)
  const activeScope = useRef<M5DeliveryScope | null>(null)
  const activeReceipt = useRef<M5ConfirmationReceipt | null>(null)
  const broadRequest = useRef<AbortController | null>(null)
  const gateRequest = useRef<AbortController | null>(null)

  // Revoke at commit before a late response can reach the global 401 interceptor.
  useLayoutEffect(() => {
    activeScope.current = scope
    return () => {
      activeScope.current = null
      broadRequest.current?.abort()
      broadRequest.current = null
    }
  }, [scope])

  useLayoutEffect(() => {
    activeReceipt.current = receipt
    return () => {
      activeReceipt.current = null
      gateRequest.current?.abort()
      gateRequest.current = null
    }
  }, [receipt])

  const load = useCallback(async (initialHistory?: M5InitialHistoryReader) => {
    if (activeScope.current !== scope) return null
    broadRequest.current?.abort()
    const controller = new AbortController()
    broadRequest.current = controller
    const startedWith = activeReceipt.current
    const isCurrent = () => activeScope.current === scope
      && broadRequest.current === controller && !controller.signal.aborted
    try {
      const next = await loadM5ResearchDelivery({
        taskId: scope.taskId,
        confirmedTheoryPlanId: scope.theoryPlanId,
        signal: controller.signal,
        readInitialHistory: initialHistory,
        onDetails(details) {
          if (!isCurrent() || (scope.documentId && !details.document)
            || (details.document && !belongsToDocument(details.document, scope))) return
          setBroad(current => ({
            scope,
            details,
            state: current?.scope === scope ? current.state : null,
            failure: null,
          }))
        },
      })
      if (!isCurrent()) return null
      if ((scope.documentId && !next.document) || (next.document && !belongsToDocument(next.document, scope))) {
        throw new Error('交付状态与打开的文稿不一致。')
      }
      // A pre-confirmation broad request may contribute its history, never its
      // completion or proposal projection after the receipt supersedes it.
      if (activeReceipt.current !== startedWith) return null
      setBroad({ scope, state: next, details: next, failure: null })
      return next
    } catch (error: unknown) {
      if (!isCurrent()) return null
      setBroad(current => ({
        scope,
        state: current?.scope === scope ? current.state : null,
        details: current?.scope === scope ? current.details : null,
        failure: error instanceof Error ? error.message : '研究交付状态暂时无法加载。',
      }))
      if (activeReceipt.current !== startedWith) return null
      throw error
    } finally {
      if (broadRequest.current === controller) broadRequest.current = null
    }
  }, [scope])

  // Only the initial broad read can borrow. Post-write and retry callers
  // always check the live server, including current permission redactions.
  const loadInitial = useEffectEvent(() => { void load(readInitialHistory).catch(() => undefined) })
  useEffect(() => { loadInitial() }, [load])
  const refresh = useCallback(() => load(), [load])

  const verify = useCallback(async () => {
    if (!receipt || activeScope.current !== scope || activeReceipt.current !== receipt || gateRequest.current) return
    const controller = new AbortController()
    gateRequest.current = controller
    const isCurrent = () => activeScope.current === scope && activeReceipt.current === receipt
      && gateRequest.current === controller && !controller.signal.aborted
    setCheck({ receipt, status: 'checking' })
    try {
      const result = await readM5CompletionGate(receipt.document, controller.signal)
      if (isCurrent()) setCheck({ receipt, status: 'verified', result })
    } catch {
      if (isCurrent()) setCheck({ receipt, status: 'failed' })
    } finally {
      if (gateRequest.current === controller) gateRequest.current = null
    }
  }, [receipt, scope])

  useEffect(() => { void verify() }, [verify])

  const current = broad?.scope === scope ? broad : null
  const retry = () => {
    if (receipt) void verify()
    else void refresh().catch(() => undefined)
  }
  if (receipt) {
    const document = receipt.document
    const detail = current?.details?.document?.documentId === document.documentId ? current.details : null
    const loaded = current?.state?.document?.documentId === document.documentId ? current.state : null
    const proposals = loaded?.document?.revisionId === document.revisionId
      ? loaded.proposals
      // Preserve prior decisions, but an old candidate must not be actionable
      // against the newly confirmed revision without its own current list.
      : loaded?.proposals.filter(proposal => proposal.status !== 'pending') ?? []
    const verification = check?.receipt === receipt ? check : null
    const verified = verification?.status === 'verified' ? verification.result : null
    return {
      state: {
        taskId: scope.taskId,
        confirmedTheoryPlanId: scope.theoryPlanId,
        phase: 'completed',
        document,
        proposals,
        versions: earlierHistory(document, detail?.versions ?? []),
        completion: verified ?? unverified(document),
      } satisfies M5ResearchDeliveryState,
      verification: verified ? null : verification?.status === 'failed' ? 'failed' as const : 'checking' as const,
      historyPending: detail === null ? current?.failure ? 'unavailable' as const : 'loading' as const : null,
      failure: null,
      refresh,
      retry,
    }
  }

  const state = current?.state ?? null
  const changedRevision = state?.document && !matchesDisplayed(state.document, displayed)
  return {
    // A different displayed revision is not a receipt. Block stale formal
    // completion/export only, preserving other controls and their original CAS.
    state: changedRevision ? { ...state, completion: unverified(state.document) } : state,
    verification: changedRevision ? 'outdated' as const : null,
    historyPending: null,
    failure: current?.failure ?? null,
    refresh,
    retry,
  }
}

import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'

import { useAccount } from '../../modules/account'
import { ResearchDocumentDraftContext } from './researchDocumentDraftContext'
import { type DocumentDraft, draftPrincipal, sameDraftRevision } from './documentDraftRuntime'

type ResolvedDocument = {
  document_id: string
  task_id: string
  revision_id: string
  version: number
  sections: ReadonlyArray<{ section_id: string; content: string }>
}

const emptySnapshot = () => 0
const emptySubscribe = () => () => {}

export function documentDraftRevision(document: ResolvedDocument) {
  return { revisionId: document.revision_id, version: document.version }
}

export function useResearchDocumentDraft(
  principal: string | null,
  route: object,
  taskId: string | undefined,
  document: ResolvedDocument | null,
  lineage: symbol,
  viewKey: string,
) {
  const runtime = useContext(ResearchDocumentDraftContext)
  const { verifyCurrentSession } = useAccount()
  const generation = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot)
  const resolved = principal && taskId && document?.task_id === taskId ? document : null
  const target = useRef({ route, principal, resolved, lineage })
  useLayoutEffect(() => {
    target.current = { route, principal, resolved, lineage }
    return () => { target.current = { route, principal: null, resolved: null, lineage } }
  }, [lineage, principal, resolved, route])

  const [review, setReview] = useState<{ route: object; draft: DocumentDraft; kind: 'restored' | 'compare' } | null>(null)
  const [pending, setPending] = useState<{ route: object; draft: DocumentDraft } | null>(null)
  const [notice, setNotice] = useState<{ route: object; text: string } | null>(null)
  const verification = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    setReview(null)
    return () => verification.current?.abort()
  }, [route])
  useLayoutEffect(() => () => verification.current?.abort(), [viewKey])

  const drafts = runtime && principal && resolved
    ? runtime.list(principal, resolved.task_id, resolved.document_id).filter(draft => resolved.sections.some(section => section.section_id === draft.scope.sectionId))
    : []
  const visible = review && resolved && review.route === route && review.draft.scope.documentId === resolved.document_id
    && drafts.some(draft => draft.scope.sectionId === review.draft.scope.sectionId)
    ? review
    : null

  // An accepted write with a lost reply can be recognized by actual text,
  // never by the displayed version number alone.
  useLayoutEffect(() => {
    if (!runtime || !principal || !resolved) return
    for (const draft of runtime.list(principal, resolved.task_id, resolved.document_id)) {
      if (resolved.sections.find(section => section.section_id === draft.scope.sectionId)?.content === draft.content) {
        runtime.discard(draft)
      }
    }
  }, [generation, principal, resolved, runtime])

  async function open(draft: DocumentDraft, onRestored: (sectionId: string) => void) {
    if (!runtime || runtime.read(draft.scope) !== draft) return
    verification.current?.abort()
    const controller = new AbortController()
    verification.current = controller
    const request = { route, draft }
    setPending(request)
    setNotice(null)
    try {
      const session = await verifyCurrentSession(controller.signal)
      if (controller.signal.aborted || target.current.route !== route || target.current.principal !== draft.scope.principal) return
      if (!session || draftPrincipal(session.user.userId, session.sessionId) !== draft.scope.principal) {
        runtime.invalidate(draft.scope.principal)
        setNotice({ route, text: '登录已变化，旧草稿不能在当前会话打开。' })
        return
      }
      const current = target.current.resolved
      if (!current || current.task_id !== draft.scope.taskId || current.document_id !== draft.scope.documentId || runtime.read(draft.scope) !== draft) return
      if (!sameDraftRevision(draft.base, documentDraftRevision(current))) {
        setReview({ route, draft, kind: 'compare' })
        return
      }
      runtime.capture(draft.scope, draft.base, draft.content, target.current.lineage)
      setReview({ route, draft, kind: 'restored' })
      onRestored(draft.scope.sectionId)
    } catch {
      if (!controller.signal.aborted && target.current.route === route) {
        setNotice({ route, text: '暂时无法核对登录状态，草稿仍留在当前标签页。' })
      }
    } finally {
      if (verification.current === controller) verification.current = null
      setPending(current => current === request ? null : current)
    }
  }

  return {
    runtime,
    drafts,
    review: visible && visible.kind === 'restored' && resolved && !sameDraftRevision(visible.draft.base, documentDraftRevision(resolved))
      ? { ...visible, kind: 'compare' as const }
      : visible,
    open,
    cancelPending: () => verification.current?.abort(),
    pending: pending?.route === route,
    notice: notice?.route === route ? notice.text : null,
    close: () => {
      verification.current?.abort()
      if (runtime && visible?.kind === 'restored') {
        const stored = runtime.read(visible.draft.scope)
        if (stored) runtime.capture(stored.scope, stored.base, stored.content, Symbol())
      }
      setReview(null)
    },
  }
}

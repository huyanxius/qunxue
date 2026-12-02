// Drafts are deliberately limited to one running SPA/tab. No storage, API or editor objects here.
export type DocumentDraftScope = Readonly<{
  principal: string
  taskId: string
  documentId: string
  sectionId: string
}>

export type DocumentDraftRevision = Readonly<{ revisionId: string; version: number }>
export type DocumentDraft = Readonly<{
  scope: DocumentDraftScope
  base: DocumentDraftRevision
  content: string
  lineage: symbol
  sequence: number
}>

export function draftPrincipal(userId: string, sessionId: string) {
  return JSON.stringify([userId, sessionId])
}

export function sameDraftRevision(a: DocumentDraftRevision, b: DocumentDraftRevision) {
  return a.revisionId === b.revisionId && a.version === b.version
}

function scopeKey(scope: DocumentDraftScope) {
  return JSON.stringify([scope.principal, scope.taskId, scope.documentId, scope.sectionId])
}

export function createDocumentDraftRuntime() {
  const drafts = new Map<string, DocumentDraft>()
  const listeners = new Set<() => void>()
  let active: string | null = null
  let lastAuthenticated: string | null = null
  let sequence = 0
  let snapshot = 0

  function notify() {
    snapshot++
    listeners.forEach((listener) => listener())
  }

  function discard(draft: DocumentDraft) {
    const key = scopeKey(draft.scope)
    if (active !== draft.scope.principal || drafts.get(key) !== draft) return
    drafts.delete(key)
    notify()
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    snapshot: () => snapshot,
    hasDrafts: () => drafts.size !== 0,
    activate(principal: string | null, temporary = false) {
      if (!temporary && lastAuthenticated !== principal) {
        drafts.clear()
        lastAuthenticated = principal
      }
      active = principal
      notify()
    },
    invalidate(principal: string) {
      if (active !== principal) return
      drafts.clear()
      active = null
      notify()
    },
    read(scope: DocumentDraftScope) {
      return active === scope.principal ? drafts.get(scopeKey(scope)) : undefined
    },
    list(principal: string, taskId: string, documentId: string) {
      return active === principal ? Array.from(drafts.values()).filter(({ scope }) => (
        scope.taskId === taskId && scope.documentId === documentId
      )) : []
    },
    capture(scope: DocumentDraftScope, base: DocumentDraftRevision, content: string, lineage: symbol) {
      if (active !== scope.principal) return
      const key = scopeKey(scope)
      const previous = drafts.get(key)
      if (previous?.lineage === lineage && previous.content === content && sameDraftRevision(previous.base, base)) return
      drafts.set(key, { scope, base, content, lineage, sequence: ++sequence })
      // A live editor already renders its own changes. Only a new section needs
      // to notify consumers; keep subsequent keyboard updates off React's path.
      if (!previous) notify()
    },
    discard,
    acknowledge(sent: DocumentDraft, received: DocumentDraftRevision, sectionContent: string | undefined) {
      if (active !== sent.scope.principal || sent.content !== sectionContent || received.version <= sent.base.version) return
      const key = scopeKey(sent.scope)
      const latest = drafts.get(key)
      if (!latest || latest.lineage !== sent.lineage || !sameDraftRevision(latest.base, sent.base)) return
      if (latest.sequence === sent.sequence) {
        discard(latest)
      } else if (latest.sequence > sent.sequence) {
        // A later local edit from that same editor continues the confirmed write.
        drafts.set(key, { ...latest, base: received })
        notify()
      }
    },
  }
}

export type DocumentDraftRuntime = ReturnType<typeof createDocumentDraftRuntime>

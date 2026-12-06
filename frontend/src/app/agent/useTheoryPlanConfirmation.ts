import { QueryClientContext } from '@tanstack/react-query'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import type { AccountSession } from '../../modules/account'
import {
  applyTheoryPlanConfirmationReceipt, confirmPresentedTheoryPlan, readTheoryConfirmationCapability, type AgentConversation, type AgentTurn,
} from '../../modules/research-agent'
import { usePrivateQueryKey } from '../../query/privateQueryKey'
import { DELETED_MATERIAL_ANSWER } from './conversationEventReducer'

type Shown = NonNullable<AgentTurn['theory_plan_presentation']>
type Scope = { key: string; taskId: string; conversationId: string }
type Snapshot = { fingerprint: string; scope: Scope; shown: Readonly<Shown> }
type Anchor = { element: HTMLDivElement; snapshot: Snapshot }
type BoundDraft = { fingerprint: string; key?: string; apply?: true; receiptId?: string }
type Attempt = BoundDraft & { key: string; controller?: AbortController; appliedPlanId?: string }
type Capability = 'checking' | 'enabled' | 'apply' | 'legacy' | 'unavailable'
type Outcome = { fingerprint: string; kind: 'recorded' | 'applied' }

function draftStorageKey(scopeKey: string) {
  return 'qunxue.presentation-confirmation.tab.v1:' + scopeKey
}

function readBoundDraft(scopeKey: string | null): BoundDraft | null {
  if (!scopeKey) return null
  try {
    const item: unknown = JSON.parse(sessionStorage.getItem(draftStorageKey(scopeKey)) ?? 'null')
    if (item && typeof item === 'object' && 'fingerprint' in item
      && typeof item.fingerprint === 'string' && item.fingerprint) {
      const key = 'key' in item && typeof item.key === 'string' ? item.key : undefined
      const apply = 'apply' in item && item.apply === true
      const receiptId = apply && key && 'receiptId' in item && typeof item.receiptId === 'string' ? item.receiptId : undefined
      return { fingerprint: item.fingerprint,
        ...(key ? { key } : {}), ...(apply ? { apply: true } : {}), ...(receiptId ? { receiptId } : {}) }
    }
  } catch { /* Storage is not a source of approval. */ }
  return null
}

function keepBoundDraft(scopeKey: string, bound: BoundDraft | null) {
  try {
    if (bound) sessionStorage.setItem(draftStorageKey(scopeKey), JSON.stringify(bound))
    else sessionStorage.removeItem(draftStorageKey(scopeKey))
    return true
  } catch { return false }
}

function keepAttempt(scopeKey: string, { fingerprint, key, apply, receiptId }: Attempt) {
  return keepBoundDraft(scopeKey, { fingerprint, key, apply, receiptId })
}

const copy = {
  zh: {
    notShown: '请核对当前展示的方案，再重新输入「确认」。',
    unavailable: '暂时无法核对这次确认，请保留原输入后重试。',
    conflict: '这版方案已变更或已处理。请核对当前展示的方案。',
    recorded: '已记录你对这版方案的确认。',
    applied: '已正式确认这版理论方案。',
    applyUnavailable: '已记录这次确认。暂时无法核对正式方案，请保留原输入后重试。',
  },
  en: {
    notShown: 'Review the displayed proposal, then enter “确认” again.',
    unavailable: 'Confirmation is temporarily unavailable. Your input is still here; please retry.',
    conflict: 'This proposal changed or was already handled. Review the currently displayed version.',
    recorded: 'Your confirmation was recorded for this version.',
    applied: 'This version is now the confirmed theory plan.',
    applyUnavailable: 'Your confirmation was recorded. The formal plan could not be verified; keep your input and retry.',
  },
}

function visiblyMounted(element: HTMLDivElement) {
  if (!element.isConnected || element.ownerDocument.visibilityState === 'hidden'
    || element.closest('[hidden],[inert],[aria-hidden="true"]')
    || !element.textContent?.trim() || !element.getClientRects().length) return false
  if (typeof element.checkVisibility === 'function') {
    return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })
  }
  const style = element.ownerDocument.defaultView?.getComputedStyle(element)
  return !!style && style.visibility === 'visible' && style.display !== 'none' && style.opacity !== '0'
}

type Inputs = {
  conversation: AgentConversation | null
  requestedConversationId: string | null
  taskId: string | null
  userId: string | null
  researchStandardUnfocused: boolean
  localTurnPresent: boolean
  localProposalTrace: boolean
  locale: string
}

export function useTheoryPlanConfirmation({
  conversation, requestedConversationId, taskId, userId, researchStandardUnfocused,
  localTurnPresent, localProposalTrace, locale,
}: Inputs) {
  const [, accountUserId, sessionId] = usePrivateQueryKey()
  const query = useContext(QueryClientContext)
  const text = locale === 'en-US' ? copy.en : copy.zh
  const latest = conversation?.turns.at(-1)
  const pendingVisible = localTurnPresent || Boolean(conversation?.unfinished_runs?.length)
  // Traces can only identify an ambiguous view to hold, never supply proof.
  const reviewContext = Boolean(latest?.theory_plan_presentation
    || latest?.tool_traces?.some(trace => trace.tool === 'propose_theory_plan')
    || localProposalTrace
    || conversation?.unfinished_runs?.some(run => run.tool_summary?.some(trace => trace.tool === 'propose_theory_plan')))
  const conversationId = conversation?.conversation_id
  const conversationTask = conversation?.task_id
  const boundScopeKey = taskId && userId && accountUserId === userId && sessionId
    && requestedConversationId && conversationId === requestedConversationId && conversationTask === taskId
    ? JSON.stringify([userId, sessionId, taskId, requestedConversationId]) : null
  const scope = useMemo<Scope | null>(() => {
    if (!researchStandardUnfocused || !taskId || !requestedConversationId || !boundScopeKey) return null
    return { key: boundScopeKey, taskId, conversationId: requestedConversationId }
  }, [researchStandardUnfocused, taskId, requestedConversationId, boundScopeKey])

  const activeAccountMatches = useCallback(() => {
    const current = query?.getQueryData<AccountSession | null>(['account', 'session'])
    return Boolean(current && current.sessionId === sessionId && current.user.userId === userId)
  }, [query, sessionId, userId])

  const [capability, setCapability] = useState<{ key: string; value: Capability } | null>(null)
  const [capabilityRetry, retryCapability] = useState(0)
  const optedIn = useRef<string | null>(null)
  const mode = scope && capability?.key === scope.key ? capability.value : 'checking'
  useEffect(() => {
    if (!scope || !reviewContext || !query || !activeAccountMatches()) return
    const controller = new AbortController()
    const unwatch = query.getQueryCache().subscribe(() => {
      if (!activeAccountMatches()) controller.abort()
    })
    setCapability({ key: scope.key, value: 'checking' })
    void readTheoryConfirmationCapability(scope.conversationId, scope.taskId, controller.signal).then(
      ({ enabled, applyEnabled }) => {
        if (controller.signal.aborted || !activeAccountMatches()) return
        if (enabled) optedIn.current = scope.key
        setCapability({ key: scope.key, value: applyEnabled ? 'apply' : enabled ? 'enabled' : 'legacy' })
      },
      () => {
        if (!controller.signal.aborted && activeAccountMatches()) {
          setCapability({ key: scope.key, value: 'unavailable' })
        }
      },
    )
    return () => { controller.abort(); unwatch() }
  }, [scope, reviewContext, query, activeAccountMatches, capabilityRetry])

  const snapshot = useMemo<Snapshot | null>(() => {
    const shown = latest?.theory_plan_presentation
    if (!scope || !latest || !shown || shown.source_turn_id !== latest.turn_id || pendingVisible
      || !latest.assistant.content.trim() || latest.assistant.content === DELETED_MATERIAL_ANSWER
      || latest.assistant.citations.some(citation => citation.deleted)) return null
    const frozen = Object.freeze({ ...shown })
    return { fingerprint: JSON.stringify([scope.key, frozen]), scope, shown: frozen }
  }, [scope, latest, pendingVisible])

  const mountedAnchor = useRef<Anchor | null>(null)
  const edited = useRef({ revision: 0, generation: '', chosenNewFlow: false })
  const attempt = useRef<Attempt | null>(null)
  const armedSubmitter = useRef<HTMLButtonElement | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  const markdownRef = useCallback((element: HTMLDivElement | null) => {
    if (element && snapshot) mountedAnchor.current = { snapshot, element }
    else if (mountedAnchor.current?.snapshot === snapshot) {
      mountedAnchor.current = null
      attempt.current?.controller?.abort()
    }
  }, [snapshot])

  function committed() {
    const anchor = mountedAnchor.current
    return snapshot && anchor?.snapshot === snapshot && activeAccountMatches() && visiblyMounted(anchor.element)
      ? anchor : null
  }

  function trackEdit(value: string, trusted: boolean) {
    const exactText = value.trim() === '确认'
    const generation = trusted && exactText ? committed()?.snapshot.fingerprint ?? '' : ''
    const chosen = trusted && Boolean(generation && (mode === 'enabled' || mode === 'apply'))
    if (trusted && boundScopeKey) {
      if (!exactText) keepBoundDraft(boundScopeKey, null)
      else if (chosen) {
        const previous = readBoundDraft(boundScopeKey)
        if (previous?.fingerprint !== generation) {
          keepBoundDraft(boundScopeKey, { fingerprint: generation, ...(mode === 'apply' ? { apply: true } : {}) })
        }
      }
    }
    edited.current = {
      revision: edited.current.revision + 1,
      generation,
      chosenNewFlow: trusted ? exactText && (chosen || edited.current.chosenNewFlow) : edited.current.chosenNewFlow,
    }
    if (trusted) setOutcome(null)
  }

  function armForm(event: MouseEvent<HTMLButtonElement>) {
    if (!event.nativeEvent.isTrusted || (!reviewContext && !edited.current.chosenNewFlow)) return
    const button = event.currentTarget
    armedSubmitter.current = button
    setTimeout(() => {
      if (armedSubmitter.current === button) armedSubmitter.current = null
    }, 0)
  }

  function consumeForm(event: SubmitEvent) {
    const button = armedSubmitter.current
    armedSubmitter.current = null
    return !!button && event.isTrusted && event.submitter === button
  }

  function intercept(
    message: string, trusted: boolean, callbacks: { blocked: (message: string) => void; accepted: (theoryPlanId?: string) => void },
  ): boolean {
    if (message !== '确认') return false
    const restored = readBoundDraft(boundScopeKey)
    const alreadyChosen = edited.current.chosenNewFlow || Boolean(restored)
    if (!alreadyChosen && (!researchStandardUnfocused || !reviewContext)) return false
    if (mode === 'legacy' && !alreadyChosen && optedIn.current !== scope?.key && activeAccountMatches()) return false
    if (mode !== 'enabled' && mode !== 'apply') {
      callbacks.blocked(restored?.receiptId ? text.applyUnavailable : text.unavailable)
      if (trusted && mode === 'unavailable') retryCapability(generation => generation + 1)
      return true
    }
    const anchor = committed()
    const saved = restored?.fingerprint === anchor?.snapshot.fingerprint ? restored : null
    // After reload, a deliberate retry may reuse a previously dispatched
    // application, only while the same actual presentation is mounted.
    const retryingApplication = saved?.apply && saved.key
    if (!trusted || !anchor || (edited.current.generation !== anchor.snapshot.fingerprint && !retryingApplication)) {
      callbacks.blocked(text.notShown)
      return true
    }
    const { fingerprint, scope: current, shown } = anchor.snapshot
    let intent = attempt.current
    if (!intent || intent.fingerprint !== fingerprint) {
      intent?.controller?.abort()
      intent = {
        fingerprint,
        key: saved?.key ?? crypto.randomUUID(),
        ...(saved ? (saved.apply ? { apply: true, receiptId: saved.receiptId } : {}) : (mode === 'apply' ? { apply: true } : {})),
      }
      attempt.current = intent
    }
    if (intent.controller && !intent.controller.signal.aborted) return true
    if (intent.apply && mode !== 'apply') {
      callbacks.blocked(intent.receiptId ? text.applyUnavailable : text.unavailable)
      retryCapability(generation => generation + 1)
      return true
    }
    if (intent.appliedPlanId) {
      if (restored && (!saved?.apply || (saved.key && saved.key !== intent.key)
        || (saved.receiptId && saved.receiptId !== intent.receiptId))) {
        callbacks.blocked(text.notShown)
        return true
      }
      edited.current.chosenNewFlow = false
      keepBoundDraft(current.key, null)
      setOutcome({ fingerprint, kind: 'applied' })
      callbacks.accepted()
      return true
    }
    edited.current.chosenNewFlow = true
    if (!keepAttempt(current.key, intent)) {
      callbacks.blocked(intent.receiptId ? text.applyUnavailable : text.unavailable)
      return true
    }
    const controller = new AbortController()
    intent.controller = controller
    const flight = intent
    const revision = edited.current.revision
    const unwatch = query?.getQueryCache().subscribe(() => {
      if (!activeAccountMatches()) controller.abort()
    })
    setOutcome(null)
    const resultStillBelongs = () => !controller.signal.aborted && attempt.current === flight
      && edited.current.revision === revision && committed()
    const command = { conversationId: current.conversationId, taskId: current.taskId, idempotencyKey: flight.key }
    const finish = (theoryPlanId?: string) => {
      flight.appliedPlanId = theoryPlanId
      edited.current.chosenNewFlow = false
      keepBoundDraft(current.key, null)
      setOutcome({ fingerprint, kind: theoryPlanId ? 'applied' : 'recorded' })
      callbacks.accepted(theoryPlanId)
    }
    void (async () => {
      try {
        if (!flight.receiptId) {
          const issued = await confirmPresentedTheoryPlan({ ...command, shown }, controller.signal)
          if (!resultStillBelongs()) return
          if (issued.kind === 'rejected') {
            callbacks.blocked(issued.status === 409 ? text.conflict : text.unavailable)
            return
          }
          if (!flight.apply) { finish(); return }
          flight.receiptId = issued.receiptId
          if (!keepAttempt(current.key, flight)) { callbacks.blocked(text.applyUnavailable); return }
        }
        const applied = await applyTheoryPlanConfirmationReceipt({ ...command, receiptId: flight.receiptId }, controller.signal)
        if (!resultStillBelongs()) return
        if (applied.kind === 'applied') finish(applied.theoryPlanId)
        else callbacks.blocked(applied.status === 409 ? text.conflict : text.applyUnavailable)
      } catch {
        if (resultStillBelongs()) callbacks.blocked(flight.receiptId ? text.applyUnavailable : text.unavailable)
      } finally {
        unwatch?.()
        if (flight.controller === controller) delete flight.controller
      }
    })()
    return true
  }

  return { latest, markdownRef: snapshot ? markdownRef : undefined, trackEdit, armForm, consumeForm, intercept,
    notice: outcome && outcome.fingerprint === snapshot?.fingerprint ? text[outcome.kind] : null }
}

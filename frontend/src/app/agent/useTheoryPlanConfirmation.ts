import { QueryClientContext } from '@tanstack/react-query'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import type { AccountSession } from '../../modules/account'
import {
  confirmPresentedTheoryPlan, readTheoryConfirmationCapability, type AgentConversation, type AgentTurn,
} from '../../modules/research-agent'
import { usePrivateQueryKey } from '../../query/privateQueryKey'
import { DELETED_MATERIAL_ANSWER } from './conversationEventReducer'

type Shown = NonNullable<AgentTurn['theory_plan_presentation']>
type Scope = { key: string; taskId: string; conversationId: string }
type Snapshot = { fingerprint: string; scope: Scope; shown: Readonly<Shown> }
type Anchor = { element: HTMLDivElement; snapshot: Snapshot }
type Attempt = { fingerprint: string; key: string; controller?: AbortController }
type Capability = 'checking' | 'enabled' | 'legacy' | 'unavailable'
type BoundDraft = { fingerprint: string; key?: string }

function draftStorageKey(scopeKey: string) {
  return 'qunxue.presentation-confirmation.tab.v1:' + scopeKey
}

function readBoundDraft(scopeKey: string | null): BoundDraft | null {
  if (!scopeKey) return null
  try {
    const item: unknown = JSON.parse(sessionStorage.getItem(draftStorageKey(scopeKey)) ?? 'null')
    if (item && typeof item === 'object' && 'fingerprint' in item
      && typeof item.fingerprint === 'string' && item.fingerprint) {
      return { fingerprint: item.fingerprint,
        ...('key' in item && typeof item.key === 'string' ? { key: item.key } : {}) }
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

const copy = {
  zh: {
    notShown: '请核对当前展示的方案，再重新输入「确认」。',
    unavailable: '暂时无法核对这次确认，请保留原输入后重试。',
    conflict: '这版方案已变更或已处理。请核对当前展示的方案。',
    recorded: '已记录你对这版方案的确认。',
  },
  en: {
    notShown: 'Review the displayed proposal, then enter “确认” again.',
    unavailable: 'Confirmation is temporarily unavailable. Your input is still here; please retry.',
    conflict: 'This proposal changed or was already handled. Review the currently displayed version.',
    recorded: 'Your confirmation was recorded for this version.',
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
      (enabled) => {
        if (controller.signal.aborted || !activeAccountMatches()) return
        if (enabled) optedIn.current = scope.key
        setCapability({ key: scope.key, value: enabled ? 'enabled' : 'legacy' })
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
  const [recorded, setRecorded] = useState<string | null>(null)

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
    const chosen = trusted && Boolean(generation && mode === 'enabled')
    if (trusted && boundScopeKey) {
      if (!exactText) keepBoundDraft(boundScopeKey, null)
      else if (chosen) {
        const previous = readBoundDraft(boundScopeKey)
        if (previous?.fingerprint !== generation) keepBoundDraft(boundScopeKey, { fingerprint: generation })
      }
    }
    edited.current = {
      revision: edited.current.revision + 1,
      generation,
      chosenNewFlow: trusted ? exactText && (chosen || edited.current.chosenNewFlow) : edited.current.chosenNewFlow,
    }
    if (trusted) setRecorded(null)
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
    message: string, trusted: boolean, callbacks: { blocked: (message: string) => void; accepted: () => void },
  ): boolean {
    if (message !== '确认') return false
    const restored = readBoundDraft(boundScopeKey)
    const alreadyChosen = edited.current.chosenNewFlow || Boolean(restored)
    if (!alreadyChosen && (!researchStandardUnfocused || !reviewContext)) return false
    if (mode === 'legacy' && !alreadyChosen && optedIn.current !== scope?.key && activeAccountMatches()) return false
    if (mode !== 'enabled') {
      callbacks.blocked(text.unavailable)
      if (trusted && mode === 'unavailable') retryCapability(generation => generation + 1)
      return true
    }
    const anchor = committed()
    if (!trusted || !anchor || edited.current.generation !== anchor.snapshot.fingerprint) {
      callbacks.blocked(text.notShown)
      return true
    }
    const { fingerprint, scope: current, shown } = anchor.snapshot
    let intent = attempt.current
    if (!intent || intent.fingerprint !== fingerprint) {
      intent?.controller?.abort()
      intent = { fingerprint,
        key: restored?.fingerprint === fingerprint && restored.key ? restored.key : crypto.randomUUID() }
      attempt.current = intent
    }
    if (intent.controller && !intent.controller.signal.aborted) return true
    edited.current.chosenNewFlow = true
    if (!keepBoundDraft(current.key, { fingerprint, key: intent.key })) {
      callbacks.blocked(text.unavailable)
      return true
    }
    const controller = new AbortController()
    intent.controller = controller
    const flight = intent
    const revision = edited.current.revision
    const unwatch = query?.getQueryCache().subscribe(() => {
      if (!activeAccountMatches()) controller.abort()
    })
    setRecorded(null)
    const resultStillBelongs = () => !controller.signal.aborted && attempt.current === flight
      && edited.current.revision === revision && committed()
    void confirmPresentedTheoryPlan({
      conversationId: current.conversationId, taskId: current.taskId, shown, idempotencyKey: intent.key,
    }, controller.signal).then((result) => {
      if (!resultStillBelongs()) return
      if (result.kind === 'recorded') {
        edited.current.chosenNewFlow = false
        keepBoundDraft(current.key, null)
        setRecorded(fingerprint)
        callbacks.accepted()
      } else callbacks.blocked(result.status === 409 ? text.conflict : text.unavailable)
    }, () => {
      if (resultStillBelongs()) callbacks.blocked(text.unavailable)
    }).finally(() => {
      unwatch?.()
      if (flight.controller === controller) delete flight.controller
    })
    return true
  }

  return { latest, markdownRef: snapshot ? markdownRef : undefined, trackEdit, armForm, consumeForm, intercept,
    notice: recorded && recorded === snapshot?.fingerprint ? text.recorded : null }
}

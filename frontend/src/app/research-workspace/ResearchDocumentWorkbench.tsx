import { BrandLoading } from '../../ui/BrandLoading'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { EditorContent } from '@tiptap/react'
import { CheckCircleIcon, CircleNotchIcon, DownloadSimpleIcon, WarningCircleIcon } from '@phosphor-icons/react'
import { type CSSProperties, type ErrorInfo, type KeyboardEvent, type RefObject, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router'

import {
  acceptResearchDocumentProposal,
  acknowledgePartialMatch,
  createTheoryDecisions,
  confirmTheoryPlan,
  createMatchRun,
  getMatchRun,
  getResearchTaskNavigation,
  listResearchDocuments,
  listResearchTaskDocumentProposals,
  listTheoryDecisions,
  restoreResearchDocument,
  rejectResearchDocumentProposal,
  readResearchTaskNavigationViaApi,
  updateResearchDocument,
} from '../../api/researchWorkspace'
import { mapM5ResearchDocument, readM5CompletionGate } from '../../api/m5ResearchDelivery'
import { ResearchAgentConversationPage } from '../agent/ResearchAgentConversationPage'
import { ResearchMapCanvas } from './ResearchMapCanvas'
import { collapseDocumentNodes, projectFormalResearchCanvas, projectResearchCanvas, type ResearchCanvasProjection, type ResearchCanvasStreamingTurn, type ResearchDiscussion } from '../../modules/research-workspace'
import {
  type ResearchAnalysisSnapshot,
  type ResearchCycleSnapshot,
} from '../../modules/research-materials'
import type { AgentConversation } from '../../modules/research-agent'
import { ErrorState } from '../../ui/FeedbackStates'
import { RecoveryBoundary } from '../../ui/RecoveryBoundary'
import { useAppLocale } from '../../i18n/appLocale'
import { usePrivateQueryKey } from '../../query/privateQueryKey'
import { PageContent, PageShell } from '../ui/PageShell'
import { M5ResearchDeliveryController } from './M5ResearchDeliveryController'
import {
  createDocumentDiff,
  type RenderDocumentBibliography,
  registerCustomCslStyle,
} from '../../modules/research-document'
import { confirmSavedResearchDocument } from './confirmSavedResearchDocument'
import { type DocumentDraftScope, draftPrincipal, sameDraftRevision } from './documentDraftRuntime'
import { researchDocumentOpeningReads } from './researchDocumentOpeningReads'
import { useResearchDocumentReadOwner } from './researchDocumentReadOwner'
import { type ResearchSectionEditor as ResearchEditor, useResearchSectionEditor } from './useResearchSectionEditor'
import { getResearchDocumentWorkbenchCopy } from './researchDocumentWorkbenchCopy'
import { documentDraftRevision, useResearchDocumentDraft } from './useResearchDocumentDraft'
import { useResearchDocumentExport } from './useResearchDocumentExport'
import { useResearchDocumentVersionHistory } from './useResearchDocumentVersionHistory'
import type { M5DeliveryScope, M5RevisionReceipt } from './useM5DeliveryReads'
import './research-document-workbench.css'

const M4_SECTIONS = [
  ['research_question', '研究问题'],
  ['core_phenomenon', '核心现象'],
  ['candidate_theories', '候选理论'],
  ['theory_fit', '理论适配与张力'],
  ['evidence', '证据引用'],
  ['theory_decision', '我的理论选择'],
] as const
const M5_SECTIONS = [
  ['research_question', '研究问题'],
  ['research_object_and_field', '研究对象与场域'],
  ['theoretical_perspective', '理论视角'],
  ['core_concepts', '核心概念'],
  ['mechanisms', '作用机制'],
  ['questions_or_hypotheses', '研究假设与质性问题'],
  ['methodology', '研究方法'],
  ['sample_and_sources', '样本与资料来源'],
  ['analysis_steps', '分析步骤'],
  ['ethics', '伦理风险'],
  ['limitations', '局限'],
  ['evidence_gaps', '证据缺口'],
] as const

const AGENT_PANEL_WIDTH_STORAGE_KEY = 'qunxue.research.agent-panel-width'
const DEFAULT_AGENT_PANEL_WIDTH = 430
const MIN_AGENT_PANEL_WIDTH = 320
const MAX_AGENT_PANEL_WIDTH = 680
const MIN_RESEARCH_CANVAS_WIDTH = 360
const AGENT_PANEL_KEYBOARD_STEP = 24

function clampAgentPanelWidth(width: number, maxWidth = MAX_AGENT_PANEL_WIDTH) {
  return Math.round(Math.min(Math.max(width, MIN_AGENT_PANEL_WIDTH), Math.max(MIN_AGENT_PANEL_WIDTH, maxWidth)))
}

function readStoredAgentPanelWidth() {
  if (typeof window === 'undefined') return DEFAULT_AGENT_PANEL_WIDTH
  try {
    const width = Number(window.localStorage.getItem(AGENT_PANEL_WIDTH_STORAGE_KEY))
    return Number.isFinite(width) && width > 0 ? clampAgentPanelWidth(width) : DEFAULT_AGENT_PANEL_WIDTH
  } catch {
    return DEFAULT_AGENT_PANEL_WIDTH
  }
}

function persistAgentPanelWidth(width: number) {
  try {
    window.localStorage.setItem(AGENT_PANEL_WIDTH_STORAGE_KEY, String(Math.round(width)))
  } catch {
    // Resizing still works for the current session when storage is unavailable.
  }
}

type SectionKey = string
type ResearchDocumentProposalResponse = NonNullable<Awaited<ReturnType<typeof listResearchTaskDocumentProposals>>['data']>['items'][number]
type ResearchDocumentResponse = NonNullable<Awaited<ReturnType<typeof listResearchDocuments>>['data']>['items'][number]
type ResearchTaskNavigationResponse = NonNullable<Awaited<ReturnType<typeof getResearchTaskNavigation>>['data']>
type MatchRunResponse = NonNullable<Awaited<ReturnType<typeof getMatchRun>>['data']>
type TheoryDecisionSetResponse = NonNullable<Awaited<ReturnType<typeof listTheoryDecisions>>['data']>['decision_sets'][number]
type TheoryDecisionAction = TheoryDecisionSetResponse['decisions'][number]['action']
type CitationMetadataResolver = (
  sourceId: string,
  sourceVersion: string | null,
) => ({ id: string } & Record<string, unknown>) | null

type FormattingDraft = {
  template_id: string
  csl_style_id: string
  locale: string
  custom_csl?: string | null
  custom_css?: string | null
}

export type ResearchDocumentWorkspaceContext = {
  readonly mode: 'match' | 'framework'
  readonly documentId: string | null
  readonly sectionId: string | null
  readonly documentVersion: number | null
  readonly theoryPlanId: string | null
}

type ResearchDocumentWorkbenchProps = {
  readonly userId?: string | null
  readonly citationMetadataResolver?: CitationMetadataResolver
  readonly renderPreparedBibliography?: RenderDocumentBibliography
  readonly embedded?: boolean
  readonly workspaceMode?: 'match' | 'framework'
  readonly focusDocument?: boolean
  readonly initialDocumentId?: string | null
  readonly initialSectionId?: string | null
  readonly conversation?: AgentConversation | null
  readonly refreshKey?: number
  readonly streamingTurn?: ResearchCanvasStreamingTurn | null
  readonly onDiscuss?: (discussion: ResearchDiscussion) => void
  readonly onOpenCitation?: (id: string) => void
  readonly onWorkspaceContextChange?: (context: ResearchDocumentWorkspaceContext) => void
}

function key() {
  return globalThis.crypto?.randomUUID?.() ?? `m4-m5-${Date.now()}`
}

function sectionFallback(stage: 'match' | 'framework') {
  const items = stage === 'match' ? M4_SECTIONS : M5_SECTIONS
  return items.map(([sectionId, title]) => ({
    section_id: sectionId,
    key: sectionId,
    title,
    content: '',
    status: 'needs_user_decision' as const,
    evidence_refs: [],
    citation_refs: [],
  }))
}

function selectCurrentDocument(
  items: ResearchDocumentResponse[],
  navigation: ResearchTaskNavigationResponse,
  mode: 'match' | 'framework',
  preferredDocumentId?: string | null,
) {
  const preferred = preferredDocumentId ? items.find((item) => item.document_id === preferredDocumentId) : undefined
  const currentId = mode === 'framework' ? navigation.current_framework_id : navigation.current_theory_plan_id
  return preferred
    ?? (currentId ? items.find((item) => mode === 'framework' ? item.document_id === currentId : item.theory_plan_id === currentId) : undefined)
    ?? items[0]
    ?? null
}

type DocumentRouteRequest = {
  account: string
  taskId: string | undefined
  mode: 'match' | 'framework'
  documentId: string | null
}

function ownsDocumentRoute(origin: DocumentRouteRequest, current: DocumentRouteRequest | null, resolvedDocumentId: string) {
  return current === origin || (current?.account === origin.account && current.taskId === origin.taskId
    && current.mode === origin.mode && current.documentId === resolvedDocumentId)
}

type RestoreNotice = {
  route: DocumentRouteRequest
  routeEpoch: number
  lineage: symbol
  documentId: string
  kind: 'conflict' | 'failed'
}

type ConfirmationNotice = Omit<RestoreNotice, 'kind'> & {
  version: number
  kind: 'evidence' | 'unavailable' | 'failed'
}

type DocumentEditorSession = {
  saveBase: ResearchDocumentResponse | null
  saveInFlight: Promise<ResearchDocumentResponse | null> | null
  draftLineage: symbol
}

function ResearchEditorSurface({ editor, restoreFocus }: { editor: ResearchEditor; restoreFocus: RefObject<boolean> }) {
  useEffect(() => {
    if (!editor || !restoreFocus.current) return
    restoreFocus.current = false
    editor.commands.focus()
  }, [editor, restoreFocus])
  return <EditorContent editor={editor} className="research-document-editor" aria-label="研究文档正文" />
}

function reportEditorRenderError(error: unknown, info: ErrorInfo) {
  console.error('Research document editor render error', error, info.componentStack)
}

function RecoverableResearchEditor({ editor, scope }: { editor: ResearchEditor; scope: string }) {
  const restoreFocus = useRef(false)
  // The editor and the autosave controller stay above this view-only boundary.
  return <RecoveryBoundary
    resetKey={scope}
    onError={reportEditorRenderError}
    renderFallback={(retry) => <ErrorState
      title="编辑器暂时无法显示"
      detail="你的编辑内容仍在本页。重试不会刷新页面。"
      retryLabel="重试编辑器"
      onRetry={() => { restoreFocus.current = true; retry() }}
      focusRetry
    />}
  >
    <ResearchEditorSurface editor={editor} restoreFocus={restoreFocus} />
  </RecoveryBoundary>
}


function DocumentOpeningRetry({ english, regionLabel, collapseLabel, onRetry, onCollapse }: {
  english: boolean
  regionLabel: string
  collapseLabel: string
  onRetry: () => void
  onCollapse: () => void
}) {
  return (
    <section className="qx-surface research-document-node" aria-label={regionLabel}>
      <header className="research-document-node__topbar">
        <div className="research-document-node__actions">
          <button type="button" className="qx-tool-control research-document-node__collapse" onClick={(event) => { event.stopPropagation(); onCollapse() }}>{collapseLabel}</button>
        </div>
      </header>
      <div className="research-document-node__body">
        <ErrorState
          title={english ? 'Could not open the document' : '文稿暂时无法打开'}
          detail={english
            ? 'Retry to read the document again without refreshing the page or saving edits.'
            : '重试只会重新读取文稿，不会刷新页面或保存编辑。'}
          retryLabel={english ? 'Retry opening the document' : '重试打开文稿'}
          onRetry={onRetry}
          focusRetry
        />
      </div>
    </section>
  )
}

function isSavedDraftAdvance(previous: ResearchDocumentResponse, saved: ResearchDocumentResponse) {
  return saved.status === 'draft' && saved.version === previous.version + 1 && Boolean(saved.revision_id)
    && saved.document_id === previous.document_id && saved.task_id === previous.task_id
    && saved.theory_plan_id === previous.theory_plan_id
}

// Revisions of the same document are monotonically increasing: restoring
// historical content writes a later revision, not the older version number.
function isOlderDocumentRead(read: ResearchDocumentResponse, visible: ResearchDocumentResponse | null) {
  return visible !== null && read.document_id === visible.document_id && read.task_id === visible.task_id
    && read.theory_plan_id === visible.theory_plan_id && read.version < visible.version
}

export function ResearchDocumentWorkbench({
  userId = null,
  citationMetadataResolver,
  renderPreparedBibliography,
  embedded = false,
  workspaceMode,
  focusDocument = false,
  initialDocumentId = null,
  initialSectionId = null,
  conversation = null,
  refreshKey = 0,
  streamingTurn = null,
  onDiscuss,
  onOpenCitation,
  onWorkspaceContextChange,
}: ResearchDocumentWorkbenchProps) {
  const { locale } = useAppLocale()
  const { toolbar: toolbarCopy, history: historyCopy, theoryConfirmation: theoryConfirmationCopy, proposals: proposalCopy } = getResearchDocumentWorkbenchCopy(locale)
  const { task_id: taskId, stage: stageParam } = useParams<{ task_id: string; stage?: string }>()
  const location = useLocation()
  const navigate = useNavigate()
  const stage = workspaceMode ?? stageParam ?? (location.pathname.endsWith('/framework') ? 'framework' : 'match')
  const mode = stage === 'framework' ? 'framework' : 'match'
  const privateKey = usePrivateQueryKey(userId)
  const [, authenticatedUserId, authenticatedSessionId] = privateKey
  const readOwner = useResearchDocumentReadOwner(authenticatedUserId, authenticatedSessionId)
  const account = JSON.stringify(privateKey)
  const principal = authenticatedUserId && authenticatedSessionId && (!userId || userId === authenticatedUserId)
    ? draftPrincipal(authenticatedUserId, authenticatedSessionId) : null
  const routeDocumentRequest = useMemo(() => ({ account, taskId, mode, documentId: initialDocumentId } as const), [account, initialDocumentId, mode, taskId])
  const [navigation, setNavigation] = useState<ResearchTaskNavigationResponse | null>(null)
  const [document, setDocument] = useState<ResearchDocumentResponse | null>(null)
  const [m5RevisionReceipt, setM5RevisionReceipt] = useState<M5RevisionReceipt | null>(null)
  // Proposals belong to this visit to a task, not to its currently selected document.
  const proposalVisit = useMemo(() => ({ account, taskId }), [account, taskId])
  const [proposalSnapshot, setProposalSnapshot] = useState<{
    visit: typeof proposalVisit
    items: ResearchDocumentProposalResponse[]
  } | null>(null)
  const proposals = proposalSnapshot?.visit === proposalVisit ? proposalSnapshot.items : []
  const replaceProposal = (replacement: ResearchDocumentProposalResponse) => {
    setProposalSnapshot((current) => current?.visit === proposalVisit
      ? { visit: proposalVisit, items: current.items.map(item => item.proposal_id === replacement.proposal_id ? replacement : item) }
      : current)
  }
  const [historyRefreshGeneration, setHistoryRefreshGeneration] = useState(0)
  const [restoreNotice, setRestoreNotice] = useState<RestoreNotice | null>(null)
  const [confirmationNotice, setConfirmationNotice] = useState<ConfirmationNotice | null>(null)
  const [rebasedProposalIds, setRebasedProposalIds] = useState<Set<string>>(() => new Set())
  const [formattingDraft, setFormattingDraft] = useState<FormattingDraft>({
    template_id: 'chinese-social-science',
    csl_style_id: 'china-national-standard-gb-t-7714-2015-author-date',
    locale: 'zh-CN',
    custom_csl: null,
    custom_css: null,
  })
  const [activeSectionId, setActiveSectionId] = useState<SectionKey>(mode === 'match' ? M4_SECTIONS[0][0] : M5_SECTIONS[0][0])
  const [openingAttempt, setOpeningAttempt] = useState(0)
  // A ready document from an earlier location must not canonicalize the new location before its own load.
  const [settledDocumentLoad, setSettledDocumentLoad] = useState<{
    request: typeof routeDocumentRequest
    attempt: number
    status: 'ready' | 'error'
    retryable?: boolean
  } | null>(null)
  const loadState = settledDocumentLoad?.request === routeDocumentRequest && settledDocumentLoad.attempt === openingAttempt
    ? settledDocumentLoad.status
    : 'loading'
  const [error, setError] = useState<string | null>(null)
  const [matchRun, setMatchRun] = useState<MatchRunResponse | null>(null)
  const [matchingActionState, setMatchingActionState] = useState<'idle' | 'loading' | 'error'>('idle')
  const [matchingActionError, setMatchingActionError] = useState<string | null>(null)
  const [pendingTheoryDecisions, setPendingTheoryDecisions] = useState<Record<string, { candidate_version: number; action: TheoryDecisionAction }>>({})
  const [decisionSet, setDecisionSet] = useState<TheoryDecisionSetResponse | null>(null)
  const [analysisSnapshot, setAnalysisSnapshot] = useState<ResearchAnalysisSnapshot | null>(null)
  const [researchCycle, setResearchCycle] = useState<ResearchCycleSnapshot | null>(null)
  const [relationDraft, setRelationDraft] = useState({ explanation: '', premise: '', supporting: '', excluding: '', distinguishing: '' })
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'unsaved'>('saved')
  const [autosavePaused, setAutosavePaused] = useState(false)
  const [agentConversation, setAgentConversation] = useState<AgentConversation | null>(null)
  const [discussion, setDiscussion] = useState<ResearchDiscussion | null>(null)
  const [citationRequest, setCitationRequest] = useState<{ id: string; key: number } | null>(null)
  const [wholeDocument, setWholeDocument] = useState(true)
  const [selectedPassage, setSelectedPassage] = useState<ResearchDiscussion | null>(null)
  const discuss = (value: ResearchDiscussion) => { setDiscussion(value); onDiscuss?.(value) }

  const sectionNodePrefix = `research-section:${taskId ?? 'unknown'}:${mode}:`
  const [selectedMapNodeId, setSelectedMapNodeId] = useState<string | null>(null)
  const matchingAttemptKeyRef = useRef<string | null>(null)
  const matchingInFlightRef = useRef(false)
  const workspaceRef = useRef<HTMLDivElement | null>(null)
  const activeResizePointer = useRef<number | null>(null)
  const mouseResizeCleanup = useRef<(() => void) | null>(null)
  const [agentPanelWidth, setAgentPanelWidth] = useState(readStoredAgentPanelWidth)
  const agentPanelWidthRef = useRef(agentPanelWidth)
  const [agentPanelMaxWidth, setAgentPanelMaxWidth] = useState(MAX_AGENT_PANEL_WIDTH)
  const [resizingAgentPanel, setResizingAgentPanel] = useState(false)

  const sections = useMemo(() => document?.sections.length ? document.sections : sectionFallback(mode), [document?.sections, mode])
  const activeSection = sections.find((section) => section.section_id === activeSectionId) ?? sections[0]
  const activeSectionKey = activeSection?.section_id
  const editorContent = activeSection?.content || '在这里写下你的研究判断。每次用户编辑都会形成可恢复的文档版本。'
  const editorTaskId = document?.task_id ?? taskId ?? null
  const editorDocumentId = document?.document_id ?? null
  // Document writes and draft lineage survive a section change in this visit.
  const editorSession = useMemo<DocumentEditorSession>(() => ({
    saveBase: null,
    saveInFlight: null,
    draftLineage: Symbol(),
  }), [account, editorDocumentId, editorTaskId])
  // The canonical URL for the same selected document does not start a new visit.
  const m5DocumentId = initialDocumentId ?? editorDocumentId
  const m5TheoryId = mode === 'framework' && navigation?.task_id === taskId ? navigation?.current_theory_plan_id : null
  const m5Open = Boolean(selectedMapNodeId?.startsWith(sectionNodePrefix))
  const m5Scope = useMemo<M5DeliveryScope | null>(() => m5Open && taskId && m5TheoryId
    ? { account, taskId, theoryPlanId: m5TheoryId, documentId: m5DocumentId, lineage: editorSession.draftLineage }
    : null, [account, editorSession.draftLineage, m5DocumentId, m5Open, m5TheoryId, taskId])
  const activeM5Scope = useRef<M5DeliveryScope | null>(null)
  useLayoutEffect(() => {
    activeM5Scope.current = m5Scope
    // A visit change drops the previous write payload, even if the next visit
    // has not loaded a document yet. Timeouts cannot resurrect it.
    setM5RevisionReceipt(receipt => receipt?.scope === m5Scope ? receipt : null)
    return () => { activeM5Scope.current = null }
  }, [m5Scope])
  const m5Authenticated = Boolean(principal)
  const publishDraftReceipt = useCallback((origin: M5DeliveryScope | null, saved: ResearchDocumentResponse, autoVerify: boolean) => {
    if (origin && activeM5Scope.current === origin
      && saved.document_id === origin.documentId && saved.task_id === origin.taskId
      && saved.theory_plan_id === origin.theoryPlanId) {
      setM5RevisionReceipt({ kind: 'saved-draft', scope: origin, document: mapM5ResearchDocument(saved), autoVerify })
    }
  }, [])
  const m5Displayed = document && m5Scope && document.document_id === m5Scope.documentId
    && document.task_id === m5Scope.taskId && document.theory_plan_id === m5Scope.theoryPlanId
    ? { revisionId: document.revision_id, version: document.version } : null
  const historyDocument = document && settledDocumentLoad?.status === 'ready'
    && ownsDocumentRoute(settledDocumentLoad.request, routeDocumentRequest, document.document_id)
    ? document : null
  const { versions, rememberVersion, status: historyStatus, readInitialHistory, knownDeliveryHistory } = useResearchDocumentVersionHistory(
    taskId, account, historyDocument, historyRefreshGeneration, principal && m5Displayed ? m5Scope : null, readOwner,
  )
  const activeEditorSession = useRef<DocumentEditorSession | null>(editorSession)
  const activeRouteDocumentRequest = useRef<typeof routeDocumentRequest | null>(routeDocumentRequest)
  const confirmationRouteEpoch = useRef({ route: routeDocumentRequest, number: 0 })
  const displayedServerDocument = useRef(document)
  const confirmationAttempt = useRef<symbol | null>(null)
  const confirmationRead = useRef<{ controller: AbortController; isCurrent: () => boolean } | null>(null)
  const activeEditorSection = useRef(activeSectionKey)
  useLayoutEffect(() => { activeEditorSection.current = activeSectionKey }, [activeSectionKey])
  useLayoutEffect(() => {
    const previous = confirmationRouteEpoch.current
    if (previous.route !== routeDocumentRequest) {
      const sameResolvedRoute = editorDocumentId && ownsDocumentRoute(previous.route, routeDocumentRequest, editorDocumentId)
      confirmationRouteEpoch.current = { route: routeDocumentRequest, number: previous.number + (sameResolvedRoute ? 0 : 1) }
    }
    activeEditorSession.current = editorSession
    activeRouteDocumentRequest.current = routeDocumentRequest
    return () => {
      activeEditorSession.current = null
      activeRouteDocumentRequest.current = null
    }
  }, [editorDocumentId, editorSession, routeDocumentRequest])
  useLayoutEffect(() => {
    displayedServerDocument.current = document
    const pending = confirmationRead.current
    if (pending && !pending.isCurrent()) {
      pending.controller.abort()
      confirmationRead.current = null
    }
  }, [document, editorSession, m5Scope, routeDocumentRequest])
  useLayoutEffect(() => () => {
    confirmationRead.current?.controller.abort()
    confirmationRead.current = null
  }, [])
  const selectedTheoryIds = Object.entries(pendingTheoryDecisions).filter(([, value]) => value.action === 'adopt' || value.action === 'combine').map(([candidateId]) => candidateId)
  const multiTheoryRelationReady = selectedTheoryIds.length < 2 || Object.values(relationDraft).every((value) => value.trim())
  const [editedConversation, setEditedConversation] = useState<AgentConversation | null>(null)
  const baseMapConversation = embedded ? conversation : agentConversation
  const mapConversation = editedConversation?.conversation_id === baseMapConversation?.conversation_id
    && (editedConversation?.canvas_edit_version ?? 0) > (baseMapConversation?.canvas_edit_version ?? 0)
    ? editedConversation : baseMapConversation
  const manuscriptNodeId = `${sectionNodePrefix}document`
  const mapProjection = useMemo<ResearchCanvasProjection>(() => collapseDocumentNodes(projectFormalResearchCanvas({
    taskId: taskId ?? null,
    mode,
    agentProjection: projectResearchCanvas({ conversation: mapConversation, streamingTurn }),
    navigation,
    matchRun,
    pendingTheoryDecisions,
    sections,
    documentTitle: document?.title,
    analysisSnapshot: mode === 'match' ? analysisSnapshot : null,
    researchCycle,
  }), manuscriptNodeId, document?.title ?? '研究方案文稿'), [analysisSnapshot, document?.title, mapConversation, matchRun, mode, navigation, pendingTheoryDecisions, researchCycle, sections, taskId, manuscriptNodeId, streamingTurn])
  // If the workspace writes a canonical URL, wait for that exact document
  // location before offering a recovery that would otherwise be canceled.
  const recoveryDocument = loadState === 'ready' && (!onWorkspaceContextChange || document?.document_id === initialDocumentId)
    ? document : null
  const draft = useResearchDocumentDraft(principal, routeDocumentRequest, taskId, recoveryDocument, editorSession.draftLineage,
    JSON.stringify([activeSectionKey, wholeDocument]))
  const { runtime: draftRuntime } = draft
  const draftScope = useMemo<DocumentDraftScope | null>(() => (
    loadState === 'ready' && principal && taskId && document?.task_id === taskId && activeSectionKey
      ? { principal, taskId, documentId: document.document_id, sectionId: activeSectionKey } : null
  ), [activeSectionKey, document?.document_id, document?.task_id, loadState, principal, taskId])
  const activeDraftScope = useRef(draftScope)
  useLayoutEffect(() => { activeDraftScope.current = draftScope }, [draftScope])
  const restoringSection = draft.review?.kind === 'restored' && draft.review.draft.scope.sectionId === activeSectionKey && !wholeDocument
  const dormantRecovery = restoringSection && saveState === 'saved'
  const visibleDrafts = draft.drafts.filter(item => item.lineage !== editorSession.draftLineage
    || (document && !sameDraftRevision(item.base, documentDraftRevision(document))))
  const mustResolveDraft = !restoringSection && visibleDrafts.some(item => item.scope.sectionId === activeSectionKey)
  const hydrationContent = restoringSection && draft.review ? draft.review.draft.content : editorContent
  const editorRevisionId = document?.revision_id
  const editorVersion = document?.version

  const preserveLocalContent = useCallback((markdown: string) => {
    // Preserve a live unsaved draft only for the exact baseline being rendered.
    const local = draftRuntime && activeDraftScope.current && draftRuntime.read(activeDraftScope.current)
    return local != null && local.lineage === editorSession.draftLineage && local.base.revisionId === editorRevisionId
      && local.base.version === editorVersion && local.content === markdown
  }, [draftRuntime, editorRevisionId, editorSession.draftLineage, editorVersion])

  const onMarkdownChange = useCallback((markdown: string) => {
    if (activeEditorSession.current !== editorSession) return
    draft.cancelPending()
    if (draftScope && document && draftRuntime) {
      const base = editorSession.saveBase && editorSession.saveBase.version > document.version ? editorSession.saveBase : document
      draftRuntime.capture(draftScope, documentDraftRevision(base), markdown, editorSession.draftLineage)
    }
    setAutosavePaused(false)
    setSaveState('unsaved')
  }, [document, draft, draftRuntime, draftScope, editorSession])
  const onSectionHydrated = useCallback(() => {
    setAutosavePaused(false)
    setSaveState('saved')
  }, [])

  const editor = useResearchSectionEditor({
    documentLineage: editorSession.draftLineage, sectionId: activeSectionKey, initialMarkdown: editorContent,
    hydrationMarkdown: hydrationContent, restoring: restoringSection, readOnly: mustResolveDraft,
    preserveLocalContent, onMarkdownChange, onHydrated: onSectionHydrated,
  })

  useEffect(() => {
    if (document?.formatting) setFormattingDraft(document.formatting)
  }, [document?.revision_id, document?.formatting])

  useEffect(() => {
    const requestedSection = initialSectionId && sections.some((section) => section.section_id === initialSectionId)
      ? initialSectionId
      : sections[0]?.section_id
    if (!requestedSection) return
    setActiveSectionId(requestedSection)
    if (focusDocument) setSelectedMapNodeId(`${sectionNodePrefix}document`)
  }, [focusDocument, initialSectionId, sectionNodePrefix, sections])

  useEffect(() => {
    if (loadState !== 'ready') return
    onWorkspaceContextChange?.({
      mode,
      documentId: document?.document_id ?? null,
      sectionId: activeSection?.section_id ?? null,
      documentVersion: document?.version ?? null,
      theoryPlanId: navigation?.current_theory_plan_id ?? document?.theory_plan_id ?? null,
    })
  }, [activeSection?.section_id, document?.document_id, document?.theory_plan_id, document?.version, loadState, mode, navigation?.current_theory_plan_id, onWorkspaceContextChange])

  useEffect(() => {
    const { taskId, mode, documentId } = routeDocumentRequest
    if (!taskId) {
      setSettledDocumentLoad({ request: routeDocumentRequest, attempt: openingAttempt, status: 'error' })
      setError('研究任务地址无效。')
      return
    }
    const opening = readOwner('opening', async ({ signal, isRetired }) => {
      const isCurrent = () => !isRetired() && activeRouteDocumentRequest.current === routeDocumentRequest
      const reads = researchDocumentOpeningReads(taskId, mode, signal)
      const [nav, docs, analysis, cycle] = await reads.readWorkspace()
      if (!isCurrent()) return
      if (embedded && nav.data && !docs.data) {
        setSettledDocumentLoad({ request: routeDocumentRequest, attempt: openingAttempt, status: 'error', retryable: true })
        return
      }
      if (!nav.data || !docs.data) throw new Error('研究工作区暂时无法加载。')
      setNavigation(nav.data)
      setAnalysisSnapshot(analysis)
      setResearchCycle(cycle)
      if (mode === 'match' && (nav.data.allowed_actions?.includes('start_matching') || nav.data.current_match_run_id)) {
        setActiveSectionId('candidate_theories')
      }
      if (mode === 'match' && nav.data.current_match_run_id) {
        const match = await reads.readMatchRun(nav.data.current_match_run_id)
        if (!isCurrent()) return
        if (match.data) setMatchRun(match.data)
        const decisions = await reads.readDecisions(nav.data.current_match_run_id)
        if (!isCurrent()) return
        if (decisions.data?.decision_sets.length) {
          const restoredDecisionSet = decisions.data.decision_sets[0]
          setDecisionSet(restoredDecisionSet)
          setPendingTheoryDecisions(Object.fromEntries(restoredDecisionSet.decisions.map((decision) => [decision.candidate_id, { candidate_version: decision.candidate_version, action: decision.action }])))
        }
      }
      const current = selectCurrentDocument(docs.data.items, nav.data, mode, documentId)
      setDocument(current)
      setSettledDocumentLoad({ request: routeDocumentRequest, attempt: openingAttempt, status: 'ready' })
      // In the workspace, a failed optional suggestion read must not hide an open document.
      const proposalRead = reads.readProposals()
      const taskProposals = await (embedded ? proposalRead.catch(() => null) : proposalRead)
      if (!isCurrent()) return
      if (taskProposals?.data) setProposalSnapshot({ visit: proposalVisit, items: taskProposals.data.items })
    })
    void opening.result.catch(() => {
      if (!opening.isRetired() && activeRouteDocumentRequest.current === routeDocumentRequest) {
        setSettledDocumentLoad({ request: routeDocumentRequest, attempt: openingAttempt, status: 'error' })
        setError('当前 Agent 运行环境未连接；不会把静态示例当作真实研究结果。')
      }
    })
    return opening.cancel
  }, [embedded, openingAttempt, proposalVisit, readOwner, routeDocumentRequest])

  const availableAgentPanelWidth = useCallback(() => {
    const workspaceWidth = workspaceRef.current?.getBoundingClientRect().width || window.innerWidth
    return Math.max(MIN_AGENT_PANEL_WIDTH, Math.min(MAX_AGENT_PANEL_WIDTH, workspaceWidth - MIN_RESEARCH_CANVAS_WIDTH))
  }, [])

  const updateAgentPanelWidth = useCallback((width: number, persist = false) => {
    const nextWidth = clampAgentPanelWidth(width, availableAgentPanelWidth())
    agentPanelWidthRef.current = nextWidth
    setAgentPanelWidth(nextWidth)
    if (persist) persistAgentPanelWidth(nextWidth)
  }, [availableAgentPanelWidth])

  const resizeFromClientX = useCallback((clientX: number) => {
    const workspace = workspaceRef.current?.getBoundingClientRect()
    if (workspace?.width) updateAgentPanelWidth(workspace.right - clientX)
  }, [updateAgentPanelWidth])

  useEffect(() => {
    const workspace = workspaceRef.current
    if (!workspace) return
    const syncBounds = () => {
      const maxWidth = availableAgentPanelWidth()
      setAgentPanelMaxWidth(maxWidth)
      updateAgentPanelWidth(agentPanelWidthRef.current)
    }
    syncBounds()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', syncBounds)
      return () => window.removeEventListener('resize', syncBounds)
    }
    const observer = new ResizeObserver(syncBounds)
    observer.observe(workspace)
    return () => observer.disconnect()
  }, [availableAgentPanelWidth, updateAgentPanelWidth])

  function startPointerResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    activeResizePointer.current = event.pointerId
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setResizingAgentPanel(true)
  }

  function movePointerResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (activeResizePointer.current === event.pointerId) resizeFromClientX(event.clientX)
  }

  function finishPointerResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (activeResizePointer.current !== event.pointerId) return
    activeResizePointer.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    setResizingAgentPanel(false)
    persistAgentPanelWidth(agentPanelWidthRef.current)
  }

  function startMouseResize(event: ReactMouseEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    const targetWindow = event.currentTarget.ownerDocument.defaultView
    if (!targetWindow) return
    setResizingAgentPanel(true)
    const move = (moveEvent: MouseEvent) => resizeFromClientX(moveEvent.clientX)
    const finish = () => {
      setResizingAgentPanel(false)
      persistAgentPanelWidth(agentPanelWidthRef.current)
      targetWindow.removeEventListener('mousemove', move)
      targetWindow.removeEventListener('mouseup', finish)
      mouseResizeCleanup.current = null
    }
    mouseResizeCleanup.current = finish
    targetWindow.addEventListener('mousemove', move)
    targetWindow.addEventListener('mouseup', finish)
  }

  useEffect(() => () => mouseResizeCleanup.current?.(), [])

  function handleResizeKey(event: KeyboardEvent<HTMLDivElement>) {
    const nextWidth = event.key === 'ArrowLeft' ? agentPanelWidth + AGENT_PANEL_KEYBOARD_STEP
      : event.key === 'ArrowRight' ? agentPanelWidth - AGENT_PANEL_KEYBOARD_STEP
        : event.key === 'Home' ? MIN_AGENT_PANEL_WIDTH
          : event.key === 'End' ? agentPanelMaxWidth
            : null
    if (nextWidth === null) return
    event.preventDefault()
    updateAgentPanelWidth(nextWidth, true)
  }

  const refreshRead = useRef<{ cancel: () => void } | null>(null)
  useLayoutEffect(() => () => {
    refreshRead.current?.cancel()
    refreshRead.current = null
  }, [readOwner, routeDocumentRequest])
  const readBackgroundDocumentState = useCallback(async (taskId: string, signal: AbortSignal, isCurrent: () => boolean) => {
    const reads = researchDocumentOpeningReads(taskId, mode, signal)
    const [navigationResult, result, analysis, cycle] = await reads.readWorkspace()
    if (!isCurrent()) return
    if (navigationResult.data) setNavigation(navigationResult.data)
    if (mode === 'match' && analysis) setAnalysisSnapshot(analysis)
    if (cycle) setResearchCycle(cycle)
    const refreshedMatchRunId = navigationResult.data?.current_match_run_id
    if (mode === 'match' && refreshedMatchRunId) {
      const [matchResult, decisionsResult] = await Promise.all([
        reads.readMatchRun(refreshedMatchRunId),
        reads.readDecisions(refreshedMatchRunId),
      ])
      if (!isCurrent()) return
      if (matchResult.data) setMatchRun(matchResult.data)
      if (decisionsResult.data?.decision_sets.length) {
        const restoredDecisionSet = decisionsResult.data.decision_sets[0]
        setDecisionSet(restoredDecisionSet)
        setPendingTheoryDecisions(Object.fromEntries(
          restoredDecisionSet.decisions.map((decision) => [
            decision.candidate_id,
            { candidate_version: decision.candidate_version, action: decision.action },
          ]),
        ))
      } else {
        setDecisionSet(null)
        setPendingTheoryDecisions({})
      }
    } else if (mode === 'match') {
      setMatchRun(null)
      setDecisionSet(null)
      setPendingTheoryDecisions({})
    }
    if (!result.data) return
    const latestNavigation = navigationResult.data ?? navigation
    const current = latestNavigation
      ? selectCurrentDocument(result.data.items, latestNavigation, mode, initialDocumentId)
      : (initialDocumentId ? result.data.items.find((item) => item.document_id === initialDocumentId) : undefined) ?? result.data.items[0] ?? null
    setDocument(existing => mode === 'framework' && current && isOlderDocumentRead(current, existing)
      ? existing : current)
    const taskProposals = await reads.readProposals()
    if (!isCurrent()) return
    if (taskProposals.data) setProposalSnapshot({ visit: proposalVisit, items: taskProposals.data.items })
    // Keep the current visit's saved history when this older list was already
    // superseded. A newer or different document still refreshes normally.
    if (current && !(mode === 'framework' && isOlderDocumentRead(current, displayedServerDocument.current))) {
      setHistoryRefreshGeneration(generation => generation + 1)
    }
  }, [initialDocumentId, mode, navigation, proposalVisit])
  const refreshDocumentState = useCallback(async () => {
    if (!taskId || activeRouteDocumentRequest.current !== routeDocumentRequest) return false
    refreshRead.current?.cancel()
    const read = readOwner('background', ({ signal, isRetired }) =>
      readBackgroundDocumentState(taskId, signal, () =>
        !isRetired() && activeRouteDocumentRequest.current === routeDocumentRequest))
    refreshRead.current = read
    try {
      await read.result
      return !read.isRetired() && refreshRead.current === read && activeRouteDocumentRequest.current === routeDocumentRequest
    } catch (reason) {
      if (!read.isRetired()) throw reason
      return false
    } finally {
      if (refreshRead.current === read) refreshRead.current = null
    }
  }, [readBackgroundDocumentState, readOwner, routeDocumentRequest, taskId])

  const previousRefreshKey = useRef(refreshKey)
  useEffect(() => {
    if (previousRefreshKey.current === refreshKey) return
    previousRefreshKey.current = refreshKey
    void refreshDocumentState()
  }, [refreshDocumentState, refreshKey])

  const resumeFromServer = useCallback(async () => {
    if (!taskId) return
    const latest = await readResearchTaskNavigationViaApi(taskId)
    if (activeRouteDocumentRequest.current !== routeDocumentRequest) return
    setNavigation(latest)
    if (!embedded && latest.resume_path !== location.pathname) {
      navigate(latest.resume_path, { replace: true })
    }
  }, [embedded, location.pathname, navigate, routeDocumentRequest, taskId])

  const saveSection = useCallback((explicit = false, autoVerify = true): Promise<ResearchDocumentResponse | null> => {
    if (activeEditorSession.current !== editorSession) return Promise.resolve(null)
    if (!editor || !document || !activeSection || (dormantRecovery && !explicit)) return Promise.resolve(document)
    const stillActive = () => {
      return activeEditorSession.current === editorSession && activeEditorSection.current === activeSection.section_id
        && ownsDocumentRoute(routeDocumentRequest, activeRouteDocumentRequest.current, document.document_id)
    }
    if (!stillActive() || mustResolveDraft) return Promise.resolve(null)
    if (autosavePaused && !explicit) return Promise.reject(new Error('请先决定如何处理未保存的草稿。'))
    if (editorSession.saveInFlight) return editorSession.saveInFlight
    const deliveryOrigin = m5Authenticated ? m5Scope : null
    const base = editorSession.saveBase && editorSession.saveBase.version > document.version
      ? editorSession.saveBase : document
    const content = editor.getMarkdown()
    if (content === base.sections.find(section => section.section_id === activeSection.section_id)?.content) {
      const local = draftScope && draftRuntime?.read(draftScope)
      if (local?.content === content) draftRuntime?.discard(local)
      setSaveState('saved')
      setDocument(base)
      return Promise.resolve(base)
    }
    setSaveState('saving')
    let request: Promise<ResearchDocumentResponse | null>
    request = (async () => {
      try {
        let latest = base
        // 等待网络时仍可能继续输入；逐版保存，直到服务器版本包含当前编辑内容。
        // 中途不回填旧正文，否则会覆盖请求发出后新输入的文字。
        while (true) {
          const pendingContent = editor.getMarkdown()
          const local = draftScope && draftRuntime?.read(draftScope)
          const sent = local?.content === pendingContent && sameDraftRevision(local.base, documentDraftRevision(latest)) ? local : null
          const nextSections = latest.sections.map(section => section.section_id === activeSection.section_id
            ? { ...section, content: pendingContent }
            : section)
          const result = await updateResearchDocument({
            path: { document_id: latest.document_id },
            headers: { 'Idempotency-Key': key() },
            body: { expected_version: latest.version, sections: nextSections, change_summary: '用户直接编辑正文', source: 'user_edit' },
          })
          // A sent write may finish for its original document; it may neither
          // read from a replacement editor nor publish into that session.
          if (sent && result.data?.document_id === latest.document_id && result.data.task_id === latest.task_id) {
            draftRuntime?.acknowledge(sent, documentDraftRevision(result.data), result.data.sections.find(section => section.section_id === activeSection.section_id)?.content)
          }
          if (!stillActive()) return null
          if (!result.data) throw new Error('自动保存失败，请重试。')
          const advanced = isSavedDraftAdvance(latest, result.data)
          latest = result.data
          if (advanced) rememberVersion(latest)
          editorSession.saveBase = latest
          if (editor.getMarkdown() !== pendingContent) continue
          setDocument(latest)
          setSaveState('saved')
          if (advanced) publishDraftReceipt(deliveryOrigin, latest, autoVerify)
          return latest
        }
      } catch (error) {
        if (!stillActive()) return null
        throw error
      } finally {
        if (editorSession.saveInFlight === request) editorSession.saveInFlight = null
      }
    })()
    editorSession.saveInFlight = request
    return request
  }, [activeSection, autosavePaused, document, dormantRecovery, draftRuntime, draftScope, editor, editorSession, m5Authenticated, m5Scope, mustResolveDraft, publishDraftReceipt, rememberVersion, routeDocumentRequest])

  useEffect(() => {
    if (saveState !== 'unsaved' || !editor || autosavePaused || mustResolveDraft) return
    const timer = window.setTimeout(() => {
      void saveSection().catch((reason: unknown) => {
        if (activeEditorSession.current !== editorSession) return
        setSaveState('unsaved')
        if (draftScope && draftRuntime?.read(draftScope)) setAutosavePaused(true)
        setError(reason instanceof Error ? reason.message : '自动保存失败。')
      })
    }, 900)
    return () => window.clearTimeout(timer)
  }, [autosavePaused, draftRuntime, draftScope, editor, editorSession, mustResolveDraft, saveSection, saveState])

  async function startMatching() {
    const phenomenon = navigation?.phenomenon_summary
    if (
      !taskId
      || mode !== 'match'
      || matchingInFlightRef.current
      || !navigation?.allowed_actions?.includes('start_matching')
      || !phenomenon
      || !navigation.knowledge_release_id
    ) return
    const idempotencyKey = matchingAttemptKeyRef.current ?? key()
    matchingAttemptKeyRef.current = idempotencyKey
    matchingInFlightRef.current = true
    setMatchingActionState('loading')
    setMatchingActionError(null)
    try {
      const result = await createMatchRun({
        path: { task_id: taskId },
        headers: { 'Idempotency-Key': idempotencyKey },
        body: {
          expected_task_version: navigation.version,
          phenomenon_query_id: phenomenon.phenomenon_query_id,
          phenomenon_version: phenomenon.version,
          knowledge_release_id: navigation.knowledge_release_id,
        },
      })
      if (!result.data) throw new Error('理论匹配暂时未能启动。')
      matchingAttemptKeyRef.current = null
      setMatchRun(result.data)
      setNavigation((current) => current
        ? {
            ...current,
            version: current.version === navigation.version ? current.version + 1 : current.version,
            current_match_run_id: result.data!.match_run_id,
          }
        : current)
      const latest = await getResearchTaskNavigation({ path: { task_id: taskId } })
      if (latest.data) {
        setNavigation(latest.data)
        setMatchingActionState('idle')
      } else {
        setMatchingActionState('error')
        setMatchingActionError('匹配结果已保存，但进度刷新失败。刷新页面即可从服务端恢复。')
      }
    } catch (reason: unknown) {
      setMatchingActionState('error')
      setMatchingActionError(
        reason instanceof Error
          ? reason.message
          : '理论匹配暂时未能启动，研究状态和固定知识发布均已保留。',
      )
    } finally {
      matchingInFlightRef.current = false
    }
  }

  async function acceptProposal(proposal: ResearchDocumentProposalResponse) {
    if (saveState !== 'saved' || dormantRecovery || mustResolveDraft || autosavePaused) {
      setError('请等待当前编辑保存完成，再检查并接受修改建议。')
      return
    }
    if (proposal.status !== 'pending') return
    if (proposal.kind !== 'create' && !document) return
    if (proposal.kind !== 'create' && proposal.base_document_version !== document!.version) return
    const result = await acceptResearchDocumentProposal({
      path: { proposal_id: proposal.proposal_id },
      headers: { 'Idempotency-Key': key() },
      body: { expected_document_version: proposal.kind === 'create' ? null : document!.version },
    })
    if (result.data && activeEditorSession.current === editorSession) {
      setDocument(result.data.document)
      replaceProposal(result.data.proposal)
      const refreshed = await refreshDocumentState()
      if (!refreshed || activeRouteDocumentRequest.current !== routeDocumentRequest) return
      await resumeFromServer()
    }
  }

  async function rejectProposal(proposal: ResearchDocumentProposalResponse) {
    if (proposal.status !== 'pending') return
    const result = await rejectResearchDocumentProposal({
      path: { proposal_id: proposal.proposal_id },
      headers: { 'Idempotency-Key': key() },
      body: { reason: '用户拒绝本次局部修改建议。' },
    })
    if (result.data) replaceProposal(result.data)
  }

  async function confirmDocument() {
    if (!document || loadState !== 'ready' || dormantRecovery || mustResolveDraft || autosavePaused) return
    const routeEpoch = confirmationRouteEpoch.current.number
    const deliveryOrigin = m5Scope
    const attempt = Symbol()
    confirmationAttempt.current = attempt
    confirmationRead.current?.controller.abort()
    confirmationRead.current = null
    setConfirmationNotice(null)
    const isCurrent = () => confirmationRouteEpoch.current.number === routeEpoch && activeEditorSession.current === editorSession
      && ownsDocumentRoute(routeDocumentRequest, activeRouteDocumentRequest.current, document.document_id)
    await confirmSavedResearchDocument({
      origin: document,
      ownResponse: readOwner,
      // Confirmation has its own gate check. If it flushes a pending save,
      // show that persisted draft immediately without racing a redundant read.
      saveCurrentSection: () => saveSection(false, false),
      isCurrent,
      idempotencyKey: key,
      async onRejected(saved, failure) {
        const isCurrentRevision = () => {
          const visible = displayedServerDocument.current
          return isCurrent() && confirmationAttempt.current === attempt && visible?.status === 'draft'
            && visible.document_id === saved.document_id && visible.task_id === saved.task_id
            && (visible.version === saved.version || (visible.version < saved.version
              && editorSession.saveBase?.version === saved.version))
        }
        if (!isCurrentRevision()) return
        const notice = {
          route: routeDocumentRequest, routeEpoch, lineage: editorSession.draftLineage,
          documentId: saved.document_id, version: saved.version,
        }
        setConfirmationNotice({ ...notice, kind: failure === 'unavailable' ? 'unavailable' : 'failed' })
        const canRead = () => isCurrentRevision() && Boolean(principal && deliveryOrigin
          && activeM5Scope.current === deliveryOrigin && deliveryOrigin.documentId === saved.document_id
          && deliveryOrigin.taskId === saved.task_id && displayedServerDocument.current?.theory_plan_id === deliveryOrigin.theoryPlanId)
        if (failure !== 'check-completion' || !canRead()) return
        const read = { controller: new AbortController(), isCurrent: canRead }
        confirmationRead.current = read
        try {
          const gate = await readM5CompletionGate({ documentId: saved.document_id, status: 'draft', version: saved.version }, read.controller.signal)
          if (!read.controller.signal.aborted && canRead() && gate.ready === false
            && gate.checks.some(check => check.code === 'critical_provenance' && check.passed === false)) {
            setConfirmationNotice({ ...notice, kind: 'evidence' })
          }
        } catch {
          // Keep the neutral failure; a missing diagnostic is not a source finding.
        } finally {
          if (confirmationRead.current === read) confirmationRead.current = null
        }
      },
      async onConfirmed(confirmed, expectedVersion) {
        if (deliveryOrigin && (confirmed.status !== 'confirmed' || confirmed.version !== expectedVersion + 1
          || !confirmed.revision_id || confirmed.document_id !== deliveryOrigin.documentId
          || confirmed.task_id !== deliveryOrigin.taskId || confirmed.theory_plan_id !== deliveryOrigin.theoryPlanId)) return
        setDocument(confirmed)
        rememberVersion(confirmed)
        if (principal && deliveryOrigin && activeM5Scope.current === deliveryOrigin) {
          setM5RevisionReceipt({ scope: deliveryOrigin, document: mapM5ResearchDocument(confirmed) })
        }
        await resumeFromServer()
      },
    })
  }

  async function restoreVersion(version: number) {
    if (!document || loadState !== 'ready' || version === document.version) return
    const deliveryOrigin = m5Authenticated ? m5Scope : null
    const origin = {
      route: routeDocumentRequest,
      routeEpoch: confirmationRouteEpoch.current.number,
      lineage: editorSession.draftLineage,
      documentId: document.document_id,
    }
    const isCurrent = () => activeEditorSession.current === editorSession
      && confirmationRouteEpoch.current.number === origin.routeEpoch
      && ownsDocumentRoute(origin.route, activeRouteDocumentRequest.current, origin.documentId)
    if (!isCurrent()) return
    setRestoreNotice(null)
    try {
      const result = await restoreResearchDocument({
        path: { document_id: document.document_id },
        headers: { 'Idempotency-Key': key() },
        body: { source_version: version, expected_version: document.version, reason: `恢复到第 ${version} 版` },
      })
      if (!isCurrent()) return
      if (result.data) {
        if (result.data.document_id !== origin.documentId || result.data.task_id !== document.task_id) return
        setDocument(result.data)
        rememberVersion(result.data)
        if (isSavedDraftAdvance(document, result.data) && result.data.restored_from_version === version) {
          publishDraftReceipt(deliveryOrigin, result.data, true)
        }
        setRestoreNotice(null)
      } else {
        setRestoreNotice({ ...origin, kind: result.response?.status === 409 ? 'conflict' : 'failed' })
      }
    } catch {
      if (isCurrent()) setRestoreNotice({ ...origin, kind: 'failed' })
    }
  }

  async function applyFormatting() {
    if (!document || dormantRecovery || mustResolveDraft || autosavePaused) return
    const latestDocument = await saveSection() ?? document
    if (activeEditorSession.current !== editorSession) return
    if (
      latestDocument.formatting.template_id === formattingDraft.template_id
      && latestDocument.formatting.csl_style_id === formattingDraft.csl_style_id
      && latestDocument.formatting.locale === formattingDraft.locale
      && latestDocument.formatting.custom_csl === formattingDraft.custom_csl
      && latestDocument.formatting.custom_css === formattingDraft.custom_css
    ) return
    const result = await updateResearchDocument({
      path: { document_id: latestDocument.document_id },
      headers: { 'Idempotency-Key': key() },
      body: {
        expected_version: latestDocument.version,
        sections: latestDocument.sections,
        change_summary: '切换论文模板与引用格式',
        source: 'user_edit',
        formatting: formattingDraft,
      },
    })
    if (result.data && activeEditorSession.current === editorSession) {
      setDocument(result.data)
      rememberVersion(result.data)
    }
  }

  async function importCsl(file: File | undefined) {
    if (!file) return
    const xml = await file.text()
    const styleId = registerCustomCslStyle(`custom-${file.name.replace(/\.csl$/i, '')}`, xml)
    setFormattingDraft((current) => ({ ...current, csl_style_id: styleId, custom_csl: xml }))
  }

  async function importPrintCss(file: File | undefined) {
    if (!file) return
    const css = await file.text()
    setFormattingDraft((current) => ({ ...current, template_id: 'custom', custom_css: css }))
  }

  const { state: exportState, start: exportFormalDocument } = useResearchDocumentExport({
    principal,
    document: loadState === 'ready' && !dormantRecovery && !mustResolveDraft && !autosavePaused ? document : null,
    citationMetadataResolver,
    renderPreparedBibliography,
    async readSavedSnapshot() {
      const latest = saveState === 'saved' ? document : await saveSection()
      return activeEditorSession.current === editorSession ? latest : null
    },
  })

  function openSectionNode(nodeId: string) {
    setSelectedMapNodeId(nodeId)
    if (nodeId.startsWith(sectionNodePrefix) && nodeId !== manuscriptNodeId) setActiveSectionId(nodeId.slice(sectionNodePrefix.length))
    const node = mapProjection.nodes.find(item => item.id === nodeId)
    if (node && node.kind !== 'document') discuss({ nodeId: node.id, title: node.title, content: node.summary || node.title, sectionId: null })
  }

  function recordTheoryDecision(candidateId: string, candidateVersion: number, action: TheoryDecisionAction) {
    setPendingTheoryDecisions((current) => ({ ...current, [candidateId]: { candidate_version: candidateVersion, action } }))
  }

  async function submitTheoryDecisions() {
    if (!matchRun) return
    const candidates = matchRun.candidate_page.candidates
    if (candidates.some((candidate) => !pendingTheoryDecisions[candidate.candidate_id])) return
    const adoptedCandidateIds = candidates.filter((candidate) => ['adopt', 'combine'].includes(pendingTheoryDecisions[candidate.candidate_id].action)).map((candidate) => candidate.candidate_id)
    if (adoptedCandidateIds.length > 1 && !multiTheoryRelationReady) return
    let expectedMatchVersion = matchRun.version
    if (matchRun.failed_candidate_ids.length && !matchRun.partial_completion_acknowledged) {
      const acknowledged = await acknowledgePartialMatch({
        path: { match_run_id: matchRun.match_run_id },
        headers: { 'Idempotency-Key': key() },
        body: {
          expected_version: matchRun.version,
          failed_candidate_ids: matchRun.failed_candidate_ids,
          acknowledged_candidate_ids: candidates.map((candidate) => candidate.candidate_id),
          reason: '用户确认以当前可用候选继续理论判断。',
        },
      })
      if (!acknowledged.data) return
      setMatchRun(acknowledged.data)
      expectedMatchVersion = acknowledged.data.version
    }
    const result = await createTheoryDecisions({
      path: { match_run_id: matchRun.match_run_id },
      headers: { 'Idempotency-Key': key() },
      body: {
        expected_match_run_version: expectedMatchVersion,
        completion_basis: matchRun.failed_candidate_ids.length ? 'partial_with_user_ack' : 'complete',
        decisions: candidates.map((candidate) => ({ candidate_id: candidate.candidate_id, candidate_version: pendingTheoryDecisions[candidate.candidate_id].candidate_version, action: pendingTheoryDecisions[candidate.candidate_id].action, reason: '用户在理论判断工作台确认。', related_candidate_ids: pendingTheoryDecisions[candidate.candidate_id].action === 'combine' ? adoptedCandidateIds.filter((id) => id !== candidate.candidate_id) : [], related_source_ids: [] })),
        relations: adoptedCandidateIds.length > 1 ? [{ candidate_ids: adoptedCandidateIds, relation_kind: 'complementary', explanation: relationDraft.explanation.trim(), premise_compatibility: relationDraft.premise.trim(), supporting_evidence: [relationDraft.supporting.trim()], excluding_evidence: [relationDraft.excluding.trim()], distinguishing_evidence: [relationDraft.distinguishing.trim()] }] : [],
        use_assignments: candidates.filter((candidate) => ['adopt', 'retain', 'combine'].includes(pendingTheoryDecisions[candidate.candidate_id].action)).map((candidate) => ({ candidate_id: candidate.candidate_id, role_code: pendingTheoryDecisions[candidate.candidate_id].action === 'adopt' ? 'primary' : 'secondary', responsibility: pendingTheoryDecisions[candidate.candidate_id].action === 'adopt' ? '核心解释视角' : '补充解释视角' })),
      },
    })
    if (result.data) {
      setDecisionSet(result.data)
      setPendingTheoryDecisions(Object.fromEntries(result.data.decisions.map((decision) => [decision.candidate_id, { candidate_version: decision.candidate_version, action: decision.action }])))
      const refreshed = await getMatchRun({ path: { match_run_id: matchRun.match_run_id } })
      if (refreshed.data) setMatchRun(refreshed.data)
      await resumeFromServer()
    }
  }

  async function confirmTheoryPlanChoice() {
    if (!decisionSet) return
    const result = await confirmTheoryPlan({
      path: { decision_set_id: decisionSet.decision_set_id },
      headers: { 'Idempotency-Key': key() },
      body: { expected_decision_set_version: decisionSet.version },
    })
    if (result.data) {
      setDecisionSet(null)
      await resumeFromServer()
    }
  }

  const restoreFailure = loadState === 'ready' && restoreNotice?.lineage === editorSession.draftLineage
    && restoreNotice.routeEpoch === confirmationRouteEpoch.current.number
    && ownsDocumentRoute(restoreNotice.route, routeDocumentRequest, restoreNotice.documentId)
    ? restoreNotice.kind === 'conflict' ? historyCopy.restoreConflict : historyCopy.restoreFailed
    : null
  const confirmationFailure = loadState === 'ready' && document?.status === 'draft'
    && confirmationNotice?.lineage === editorSession.draftLineage
    && confirmationNotice.routeEpoch === confirmationRouteEpoch.current.number
    && document.document_id === confirmationNotice.documentId && document.version === confirmationNotice.version
    && ownsDocumentRoute(confirmationNotice.route, routeDocumentRequest, confirmationNotice.documentId)
    ? toolbarCopy.confirmationFailure[confirmationNotice.kind] : null
  const runtimeBoundary = loadState === 'error'
  const statusText = autosavePaused ? toolbarCopy.waitingOnDraft : saveState === 'saving' ? toolbarCopy.saving : saveState === 'unsaved' || dormantRecovery ? toolbarCopy.unsaved : null
  const cannotUseSavedActions = dormantRecovery || mustResolveDraft || autosavePaused
  const reviewSection = draft.review?.draft.scope.sectionId
  const comparedDraft = draft.review?.kind === 'compare' ? draft.drafts.find(item => item.scope.sectionId === reviewSection) : null
  function capturePassage(container: HTMLElement) {
    if (restoringSection) { setSelectedPassage(null); return }
    const selection = window.getSelection()
    if (!selection || !container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) return
    const content = selection.toString().trim().slice(0, 2400)
    if (!content) { setSelectedPassage(null); return }
    const element = selection.anchorNode?.nodeType === 1 ? selection.anchorNode as Element : selection.anchorNode?.parentElement
    const endElement = selection.focusNode?.nodeType === 1 ? selection.focusNode as Element : selection.focusNode?.parentElement
    const startSection = element?.closest('[data-research-section]')?.getAttribute('data-research-section')
    const endSection = endElement?.closest('[data-research-section]')?.getAttribute('data-research-section')
    const selectedSection = wholeDocument ? (startSection === endSection ? sections.find(section => section.section_id === startSection) : null) : activeSection
    setSelectedPassage({ title: selectedSection?.title ?? document?.title ?? '研究方案文稿', content, sectionId: selectedSection?.section_id ?? null })
  }

  function retryOpening() {
    if (activeRouteDocumentRequest.current !== routeDocumentRequest) return
    setOpeningAttempt((current) => current === openingAttempt ? current + 1 : current)
  }

  const documentNodeContent = loadState === 'error' && settledDocumentLoad?.retryable ? (
    <DocumentOpeningRetry
      english={locale === 'en-US'}
      regionLabel={toolbarCopy.documentRegion}
      collapseLabel={toolbarCopy.collapse}
      onRetry={retryOpening}
      onCollapse={() => setSelectedMapNodeId(null)}
    />
  ) : (
    <section className="qx-surface research-document-node" aria-label={toolbarCopy.documentRegion}>
      <header>
        {exportState.exportFailure ? <p className="document-boundary" role="alert">
          <span>{toolbarCopy.exportFailure[exportState.exportFailure.kind]}
            {exportState.exportFailure.requestId ? ` ${toolbarCopy.exportRequestReference(exportState.exportFailure.requestId)}` : null}
          </span>
        </p> : null}
        <div className="research-document-node__topbar">
          <span className="research-document-node__chapter-status">
            {activeSection?.status === 'confirmed' || activeSection?.status === 'reviewed' ? <><CheckCircleIcon /> {toolbarCopy.reviewed}</> : null}
          </span>
          <div className="research-document-node__actions">
            {statusText ? <span className={`document-save-status document-save-status--${saveState}`} role="status">{statusText}</span> : null}
            <details className="document-export-menu">
              <summary className="qx-tool-control" aria-label={toolbarCopy.exportLabel}><DownloadSimpleIcon /> {toolbarCopy.export}</summary>
              <div>
                <button className="qx-tool-control" type="button" disabled={!document || !principal || loadState !== 'ready' || exportState.working || cannotUseSavedActions} onClick={() => void exportFormalDocument('markdown')}>{toolbarCopy.markdown}</button>
                <button className="qx-tool-control" type="button" disabled={!document || !principal || loadState !== 'ready' || exportState.working || cannotUseSavedActions} onClick={() => void exportFormalDocument('docx')}>{toolbarCopy.docx}</button>
                <button className="qx-tool-control" type="button" disabled={!document || !principal || loadState !== 'ready' || exportState.working || cannotUseSavedActions} onClick={() => void exportFormalDocument('pdf')}>{toolbarCopy.pdf}</button>
                <button className="qx-tool-control" type="button" disabled={!document || !principal || loadState !== 'ready' || exportState.working || cannotUseSavedActions} onClick={() => void exportFormalDocument('audit')}>{toolbarCopy.audit}</button>
                {exportState.docxFailed ? <p role="alert">{toolbarCopy.docxFailed}</p> : null}
                {exportState.bibliographyFailed ? <p role="alert">{toolbarCopy.bibliographyFailed}</p> : null}
              </div>
            </details>
            <button className="qx-tool-control" type="button" onClick={() => void confirmDocument()} disabled={!document || loadState !== 'ready' || document.status === 'confirmed' || cannotUseSavedActions}>{document?.status === 'confirmed' ? toolbarCopy.confirmed : toolbarCopy.confirm}</button>
            {mode === 'framework' && document?.status === 'confirmed' && taskId ? <a href={embedded ? `/research/${taskId}/workspace/method` : `/research/${taskId}/method`}>{toolbarCopy.researchMethods}</a> : null}
            <button type="button" className="qx-tool-control research-document-node__collapse" onClick={(event) => { event.stopPropagation(); setSelectedMapNodeId(null) }}>{toolbarCopy.collapse}</button>
          </div>
        </div>
        {confirmationFailure ? <p className="document-boundary" role="alert">{confirmationFailure}</p> : null}
      </header>

      <div className="research-document-node__body" onMouseUp={(event) => capturePassage(event.currentTarget)} onKeyUp={(event) => capturePassage(event.currentTarget)}>
        <nav className="research-manuscript-sections" aria-label="文稿章节">
          <button className="qx-tool-control" type="button" aria-pressed={wholeDocument} onClick={async () => { if (saveState !== 'saved') { try { await saveSection() } catch { setError('请先保存当前修改。'); return } } if (activeEditorSession.current === editorSession) { draft.close(); setWholeDocument(true) } }}>全文</button>
          {sections.map(section => <button className="qx-tool-control" type="button" key={section.section_id} aria-label={`研究章节：${section.title}`} aria-pressed={!wholeDocument && activeSectionId === section.section_id} onClick={async () => {
            if (saveState !== 'saved') { try { await saveSection() } catch { setError('请先保存当前修改。'); return } }
            if (activeEditorSession.current !== editorSession) return
            draft.close(); setActiveSectionId(section.section_id); setSelectedPassage(null); setWholeDocument(false)
          }}>{section.title}</button>)}
        </nav>
        {draft.notice ? <p role="status">{draft.notice}</p> : null}
        {visibleDrafts.length || restoringSection || autosavePaused ? (
          <aside className="document-boundary" aria-label="本地草稿">
            <div>
              <strong>本地草稿只保留在当前标签页，刷新或关闭可能丢失。</strong>
              {visibleDrafts.map(item => (
                <p key={item.scope.sectionId}>
                  {sections.find(section => section.section_id === item.scope.sectionId)?.title ?? '本节'}有未同步草稿。
                  <button className="qx-tool-control" type="button" disabled={draft.pending || saveState !== 'saved' || dormantRecovery}
                    onClick={() => void draft.open(item, sectionId => {
                      setActiveSectionId(sectionId)
                      setSelectedPassage(null)
                      setWholeDocument(false)
                    })}>{document && sameDraftRevision(item.base, documentDraftRevision(document)) ? '恢复本节草稿' : '查看本节草稿'}</button>
                  <button className="qx-tool-control" type="button" disabled={draft.pending} onClick={() => {
                    draftRuntime?.discard(item)
                    if (item.scope.sectionId === reviewSection) draft.close()
                  }}>放弃本节草稿</button>
                </p>
              ))}
              {comparedDraft ? <>
                <p>服务器文稿已更新。下面的本地草稿没有覆盖服务器，可以手动复制。</p>
                <textarea className="qx-field-control" aria-label="本地草稿（只读）" readOnly value={comparedDraft.content} />
              </> : null}
              {dormantRecovery || autosavePaused ? <button className="qx-tool-control" type="button" disabled={saveState === 'saving' || mustResolveDraft}
                onClick={() => void saveSection(true).catch(() => {
                  if (activeEditorSession.current !== editorSession) return
                  setSaveState('unsaved')
                  setAutosavePaused(true)
                })}>保存本节草稿</button> : null}
              {dormantRecovery ? <button className="qx-tool-control" type="button" onClick={() => {
                draft.close()
                setSelectedPassage(null)
              }}>返回服务器正文</button> : null}
            </div>
          </aside>
        ) : null}
        {selectedPassage ? <button className="qx-tool-control" type="button" onMouseDown={event => event.preventDefault()} onClick={() => discuss(selectedPassage)}>讨论选中段落</button> : null}
        <button className="qx-tool-control" type="button" onClick={() => discuss({ title: document?.title ?? '研究方案文稿', sectionId: null, content: document ? '请阅读当前文稿，结合研究地图检查尚缺的论证和依据，先提出下一步研究任务；需要修改时提交可确认的局部修订建议。' : '请承接已确认研究起点和前期调研，一起形成研究方案。先检查研究状态，已有内容直接复用；明确需要我决定什么，先提供依据再用 Ask 提问。理论取舍确认后，整理为可审批的完整研究方案文稿。' })}>围绕文稿继续研究</button>
        {wholeDocument && document ? <div className="research-manuscript-full" aria-label="研究文稿全文">{document.sections.map(section => <section key={section.section_id} data-research-section={section.section_id}><h2>{section.title}</h2><ReactMarkdown remarkPlugins={[remarkGfm]}>{section.content || '这一节尚待共同补充。'}</ReactMarkdown><button className="qx-tool-control" type="button" onClick={() => { setActiveSectionId(section.section_id); setWholeDocument(false); setSelectedPassage(null) }}>编辑本节</button><button className="qx-tool-control" type="button" onClick={() => { setActiveSectionId(section.section_id); discuss({ title: section.title, content: section.content, sectionId: section.section_id }) }}>讨论本节</button></section>)}</div> : null}

        {m5Scope && navigation ? (
          <div className="research-document-workbench__delivery">
            <M5ResearchDeliveryController
              scope={m5Scope}
              displayed={m5Displayed}
              receipt={m5RevisionReceipt}
              readInitialHistory={readInitialHistory}
              knownHistory={knownDeliveryHistory}
              conversationId={navigation.conversation_id}
              saveState={cannotUseSavedActions ? 'unsaved' : saveState}
              onChanged={() => { void refreshDocumentState() }}
            />
          </div>
        ) : null}
        {proposals.some((proposal) => proposal.status === 'pending') ? (
          <section className="document-proposals" aria-label={proposalCopy.title}>
            <header><span>{proposalCopy.title}</span><small>{proposalCopy.confirmBeforeWrite}</small></header>
            {proposals.filter((proposal) => proposal.status === 'pending').map((proposal) => (
              <article className="proposal-card" key={proposal.proposal_id}>
                <header>
                  <strong>{proposalCopy.base(proposal.base_document_version ?? null)}</strong>
                  {proposal.kind !== 'create' && proposal.base_document_version !== document?.version
                    ? <span className="proposal-card__conflict">{proposalCopy.conflict(document?.version)}</span>
                    : null}
                </header>
                <p>{proposal.rationale}</p>
                {proposal.proposed_sections.map((proposedSection) => {
                  const baseVersion = rebasedProposalIds.has(proposal.proposal_id)
                    ? document
                    : versions.find((version) => version.version === proposal.base_document_version) ?? document
                  const baseSection = baseVersion?.sections.find((section) => section.section_id === proposedSection.section_id)
                  return <div className="proposal-card__diff" key={proposedSection.section_id} aria-label={proposalCopy.diffLabel(proposedSection.title)}>
                    {createDocumentDiff(baseSection?.content ?? '', proposedSection.content).map((part, index) => part.kind === 'deleted'
                      ? <del key={index}>{part.text}</del>
                      : part.kind === 'inserted'
                        ? <ins key={index}>{part.text}</ins>
                        : <span key={index}>{part.text}</span>)}
                  </div>
                })}
                <div>
                  <button className="qx-tool-control" type="button" disabled={cannotUseSavedActions || (proposal.kind !== 'create' && proposal.base_document_version !== document?.version)} onClick={() => void acceptProposal(proposal)}>{proposalCopy.accept}</button>
                  <button className="qx-tool-control" type="button" onClick={() => void rejectProposal(proposal)}>{proposalCopy.reject}</button>
                  {proposal.kind !== 'create' && proposal.base_document_version !== document?.version
                    ? <button className="qx-tool-control" type="button" onClick={() => setRebasedProposalIds((current) => new Set(current).add(proposal.proposal_id))}>{proposalCopy.compareCurrent}</button>
                    : null}
                </div>
              </article>
            ))}
          </section>
        ) : null}

        {loadState === 'loading' ? <BrandLoading message="正在恢复文档版本…" /> : (
          <>
            <h2 id="research-document-heading" aria-label="研究文档正文">{activeSection?.title ?? '研究文档正文'}</h2>
            {runtimeBoundary && <div className="document-boundary"><WarningCircleIcon /> {error ?? '当前 Agent 运行环境未连接；不会把静态示例当作真实研究结果。'}</div>}
            {mode === 'match' && activeSection?.section_id === 'candidate_theories' && navigation?.allowed_actions?.includes('start_matching') && (!matchRun || matchRun.status === 'no_reliable_candidate') ? (
              <section className="document-boundary document-boundary--action" aria-label="理论匹配操作" aria-busy={matchingActionState === 'loading'}>
                <WarningCircleIcon />
                <div>
                  <strong>{navigation.blocker?.message ?? '现象已确认，可以开始理论匹配。'}</strong>
                  {matchingActionError ? <p role="alert">{matchingActionError}</p> : null}
                  <button className="qx-tool-control" type="button" disabled={matchingActionState === 'loading'} onClick={() => void startMatching()}>
                    {matchingActionState === 'loading' ? <><CircleNotchIcon className="spin" /> 正在匹配…</> : navigation.retry?.label ?? (matchRun?.status === 'no_reliable_candidate' ? '重新匹配' : '开始理论匹配')}
                  </button>
                </div>
              </section>
            ) : null}
            {mode === 'match' && activeSection?.section_id === 'candidate_theories' && matchRun && matchRun.status !== 'no_reliable_candidate' ? <section className="theory-candidates" aria-label="候选理论">
              <div className="theory-candidates__heading"><span>候选理论</span><small>{matchRun.candidate_page.candidates.length} 个候选</small></div>
              {matchRun.retrieval ? <dl className="theory-retrieval-provenance" role="group" aria-label="匹配发布与检索证据链">
                <div><dt>固定发布</dt><dd><code>{matchRun.knowledge_release_id}</code></dd></div>
                <div><dt>检索模式</dt><dd>{matchRun.retrieval.mode}</dd></div>
                <div><dt>索引</dt><dd><code>{matchRun.retrieval.retrieval_index_id ?? '未记录'}</code></dd></div>
                <div><dt>Embedding</dt><dd>{matchRun.retrieval.embedding_model ?? '未记录'}</dd></div>
                <div><dt>Reranker</dt><dd>{matchRun.retrieval.reranker_model ?? '未记录'}</dd></div>
              </dl> : null}
              {matchRun.candidate_page.candidates.map((candidate) => <article key={candidate.candidate_id} className="theory-candidate">
                <div><h3>{candidate.title}</h3><p>{candidate.applicability_rationale}</p></div>
                <div className="theory-candidate__actions"><button type="button" aria-pressed={pendingTheoryDecisions[candidate.candidate_id]?.action === 'adopt'} onClick={() => recordTheoryDecision(candidate.candidate_id, candidate.version, 'adopt')}>采用</button><button type="button" aria-pressed={pendingTheoryDecisions[candidate.candidate_id]?.action === 'combine'} onClick={() => recordTheoryDecision(candidate.candidate_id, candidate.version, 'combine')}>组合</button><button type="button" aria-pressed={pendingTheoryDecisions[candidate.candidate_id]?.action === 'retain'} onClick={() => recordTheoryDecision(candidate.candidate_id, candidate.version, 'retain')}>保留</button><button type="button" aria-pressed={pendingTheoryDecisions[candidate.candidate_id]?.action === 'exclude'} onClick={() => recordTheoryDecision(candidate.candidate_id, candidate.version, 'exclude')}>排除</button></div>
              </article>)}
              {selectedTheoryIds.length > 1 ? <fieldset className="theory-relation-editor"><legend>说明组合理论的关系</legend><textarea aria-label="组合关系说明" value={relationDraft.explanation} onChange={(event) => setRelationDraft((current) => ({ ...current, explanation: event.target.value }))} placeholder="两个理论如何共同解释研究问题" /><textarea aria-label="前提兼容性" value={relationDraft.premise} onChange={(event) => setRelationDraft((current) => ({ ...current, premise: event.target.value }))} placeholder="两者前提在哪些条件下兼容" /><textarea aria-label="支持证据要求" value={relationDraft.supporting} onChange={(event) => setRelationDraft((current) => ({ ...current, supporting: event.target.value }))} placeholder="什么证据支持组合解释" /><textarea aria-label="排除证据要求" value={relationDraft.excluding} onChange={(event) => setRelationDraft((current) => ({ ...current, excluding: event.target.value }))} placeholder="什么证据会排除组合解释" /><textarea aria-label="区分证据要求" value={relationDraft.distinguishing} onChange={(event) => setRelationDraft((current) => ({ ...current, distinguishing: event.target.value }))} placeholder="什么证据能区分各理论贡献" /></fieldset> : null}
              <button type="button" disabled={Object.keys(pendingTheoryDecisions).length !== matchRun.candidate_page.candidates.length || !multiTheoryRelationReady} onClick={() => void submitTheoryDecisions()}>保存完整理论决定</button>
              {decisionSet ? <button type="button" disabled={!decisionSet.allowed_actions.includes('confirm_theory_plan')} onClick={() => void confirmTheoryPlanChoice()}>
                {embedded ? theoryConfirmationCopy.confirmEmbedded : theoryConfirmationCopy.confirmStandalone}
              </button> : null}
              {embedded && (decisionSet ? decisionSet.allowed_actions.includes('confirm_theory_plan') : navigation?.current_theory_plan_id)
                ? <p>{theoryConfirmationCopy.continueInWriting}</p>
                : null}
            </section> : null}
            {document ? <>
              <section className="document-formatting" aria-label="论文与引用格式">
                <label>论文模板<select className="qx-field-control" aria-label="论文模板" value={formattingDraft.template_id} onChange={(event) => setFormattingDraft((current) => ({ ...current, template_id: event.target.value }))}><option value="chinese-social-science">中文社会科学</option><option value="asa">ASA</option><option value="custom">自定义 CSS</option></select></label>
                <label>引用样式<select className="qx-field-control" aria-label="引用样式" value={formattingDraft.csl_style_id} onChange={(event) => setFormattingDraft((current) => ({ ...current, csl_style_id: event.target.value }))}><option value="china-national-standard-gb-t-7714-2015-author-date">GB/T 7714</option><option value="american-sociological-association">ASA</option><option value="chicago-author-date">Chicago</option>{formattingDraft.csl_style_id.startsWith('custom-') ? <option value={formattingDraft.csl_style_id}>自定义 CSL</option> : null}</select></label>
                <label>引用语言<select className="qx-field-control" aria-label="引用语言" value={formattingDraft.locale} onChange={(event) => setFormattingDraft((current) => ({ ...current, locale: event.target.value }))}><option value="zh-CN">简体中文</option><option value="en-US">English (US)</option></select></label>
                <label className="qx-field-control document-formatting__file">导入 .csl<input aria-label="导入 CSL 样式" type="file" accept=".csl,application/xml,text/xml" onChange={(event) => void importCsl(event.target.files?.[0])} /></label>
                <label className="qx-field-control document-formatting__file">导入模板 CSS<input aria-label="导入模板 CSS" type="file" accept=".css,text/css" onChange={(event) => void importPrintCss(event.target.files?.[0])} /></label>
                <button className="qx-tool-control" type="button" disabled={cannotUseSavedActions} onClick={() => void applyFormatting()}>应用格式并形成新版本</button>
              </section>
              {!wholeDocument ? <RecoverableResearchEditor editor={editor} scope={`${document.document_id}:${activeSectionId}`} /> : null}
              {activeSection?.citation_refs?.length ? <aside className="document-citations" aria-label="结构化引用">
                <span>结构化引用</span>
                <ul>{activeSection.citation_refs.map((citation) => <li key={citation.citation_id}>
                  <strong>{citation.kind === 'scholarly' ? '学术' : citation.kind === 'empirical' ? '经验' : '分析'}</strong>
                  <code>{citation.source_id}</code>
                  {citation.locator ? <small>{Object.entries(citation.locator).map(([label, value]) => `${label}: ${String(value)}`).join(' · ')}</small> : null}
                  <em>{citation.state === 'verified' ? '已核实' : citation.state === 'needs_verification' ? '待核实' : citation.state === 'broken' ? '断链' : '来源已删除'}</em>
                </li>)}</ul>
              </aside> : null}
              {document.research_analysis ? <aside className="document-analysis-basis" role="note" aria-label="分析依据">
                <span>分析依据</span><code>{document.research_analysis.content_hash}</code>
              </aside> : null}
              <div className="document-evidence">
                <span>证据边注</span>
                {activeSection?.evidence_refs?.length ? activeSection.evidence_refs.map((ref) => <code key={ref.evidence_ref_id}>{ref.source_id}</code>) : <em>本节尚未引用来源</em>}
              </div>
              {restoreFailure ? <p className="document-boundary" role="alert">{restoreFailure}</p> : null}
              <details className="document-versions">
                <summary>{historyCopy.title(historyStatus === 'ready' ? versions.length : undefined)}</summary>
                {historyStatus === 'pending' ? <p role="status">{historyCopy.loading}</p> : null}
                {historyStatus === 'unavailable' ? <p role="status">{historyCopy.unavailable}</p> : null}
                <ol>
                  {(versions.length ? versions : [document]).map((version) => <li key={version.version}>
                    <span>v{version.version} · {version.actor}</span>
                    <button type="button" disabled={version.version === document.version} onClick={() => void restoreVersion(version.version)}>{version.version === document.version ? historyCopy.current : historyCopy.restore}</button>
                  </li>)}
                </ol>
              </details>
            </> : <div className="document-empty" role="status">{activeSection?.section_id === 'candidate_theories' ? '在这个节点开始理论匹配，候选会直接回到画布。' : '这一部分会随着研究推进形成可编辑内容。'}</div>}
          </>
        )}
      </div>

    </section>
  )

  const workbench = (
        <main className={`research-document-workbench${embedded ? ' research-document-workbench--embedded' : ''}`} data-stage={mode}>
          <h1 className="research-document-workbench__title">
            {mode === 'framework' ? '研究框架文档' : '理论判断文档'}
          </h1>
          <div
            ref={workspaceRef}
            className="research-document-workbench__workspace"
            data-resizing={resizingAgentPanel}
            style={{ '--rdw-agent-width': `${agentPanelWidth}px` } as CSSProperties}
          >
            <ResearchMapCanvas
              projection={mapProjection}
              conversation={mapConversation}
              onConversationChange={setEditedConversation}
              selectedNodeId={selectedMapNodeId}
              onSelectNode={(node) => node.kind === 'document' ? openSectionNode(node.id) : setSelectedMapNodeId(node.id)}
              onClearSelection={() => setSelectedMapNodeId(null)}
              onContinueNode={(node) => openSectionNode(node.id)}
              onOpenCitation={(id) => { setCitationRequest({ id, key: Date.now() }); onOpenCitation?.(id) }}
              expandedNodeContent={selectedMapNodeId?.startsWith(sectionNodePrefix) ? { [selectedMapNodeId]: documentNodeContent } : {}}
            />

            {!embedded ? (
              <>
                <div
                  className="research-document-workbench__resize-handle"
                  role="separator"
                  tabIndex={0}
                  aria-label="调整 Agent 对话栏宽度"
                  aria-orientation="vertical"
                  aria-valuemin={MIN_AGENT_PANEL_WIDTH}
                  aria-valuemax={agentPanelMaxWidth}
                  aria-valuenow={agentPanelWidth}
                  onKeyDown={handleResizeKey}
                  onMouseDown={startMouseResize}
                  onPointerDown={startPointerResize}
                  onPointerMove={movePointerResize}
                  onPointerUp={finishPointerResize}
                  onPointerCancel={finishPointerResize}
                />

                <ResearchAgentConversationPage
                  embedded
                  userId={userId}
                  conversationId={navigation?.conversation_id ?? null}
                  knowledgeReleaseId={navigation?.knowledge_release_id ?? document?.knowledge_release_id ?? null}
                  workspace="research"
                  taskId={taskId ?? null}
                  documentId={document?.document_id ?? null}
                  sectionId={activeSection?.section_id ?? null}
                  documentVersion={document?.version ?? null}
                  theoryPlanId={navigation?.current_theory_plan_id ?? null}
                  onConversationChange={setAgentConversation}
                  discussion={discussion}
                  onClearDiscussion={() => setDiscussion(null)}
                  citationRequest={citationRequest}
                  enableResearchGuidance={Boolean(navigation?.phenomenon_summary)}
                  onTurnCompleted={() => { void refreshDocumentState() }}
                />
              </>
            ) : null}
          </div>
        </main>
  )

  if (embedded) return workbench

  return (
    <PageShell workspace wide>
      <PageContent>
        {workbench}
      </PageContent>
    </PageShell>
  )
}

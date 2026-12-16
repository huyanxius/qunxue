import { BrandLoading } from '../../ui/BrandLoading'
import { prefersReducedMotion } from '../../styles/appearanceSubscriptions'
import { CourseReferenceSelector } from '../courses/CourseReferenceSelector'
import { composeResearchDiscussion, latestResearchAsk, resolveResearchCitation, type ResearchDiscussion } from '../../modules/research-workspace'
import {
  ArrowUpIcon,
  CaretDownIcon,
  CaretRightIcon,
  CheckIcon,
  DotsThreeIcon,
  DownloadSimpleIcon,
  FilePdfIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeHemisphereWestIcon,
  LinkSimpleIcon,
  ListIcon,
  MagnifyingGlassIcon,
  TreeStructureIcon,
  PencilLineIcon,
  PlusIcon,
  SidebarSimpleIcon,
  StopIcon,
  TrashIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type SetStateAction,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import {
  attachLocalToolSteps,
  DELETED_MATERIAL_ANSWER,
  formatToolPayload,
  interruptedSteps,
  reduceStreamingTurn,
  reduceToolSteps,
  type AgentToolEvent,
  type ResearchToolStep,
  type StreamingTurn,
  type StreamingTurnAction,
} from './conversationEventReducer'
import { createConversationStreamController } from './conversationStreamController'
import { useConversationAttachments } from './useConversationAttachments'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'

import {
  ResearchContextRail,
  ToolDetailDisclosure,
  type ResearchActivity,
  type ResearchCitation,
  type ResearchContextTab,
} from '../research-workspace/ResearchContextRail'
import { getResearchContextRailCopy } from '../research-workspace/researchContextRailCopy'
import { PageContent, PageShell } from '../ui/PageShell'
import {
  deleteAgentConversation,
  getAgentConversation,
  getResearchStartJourney,
  listAgentConversations,
  renameAgentConversation,
  stopAgentRun,
  streamAgentTurn,
  type AgentCitation,
  type AgentConversation,
  type AgentConversationSummary,
  type AgentRuntimeMode,
  type AgentToolStep,
  type AgentToolTrace,
  type AgentTurn,
  type AgentTurnRequest,
  type AgentRunRecovery,
  buildResearchReport,
  collectReferences,
  conclusionDigest,
  createResearchReportDocx,
  formatElapsed,
  openResearchReportPrintWindow,
  researchReportDocxFilename,
} from '../../modules/research-agent'
import type { ResearchCanvasStreamingTurn } from '../../modules/research-workspace'
import {
  AgentMaterialAttachmentPicker,
  formatMaterialLocator,
  normalizeMaterialLocator,
  RESEARCH_MATERIAL_ACCEPT,
  ResearchMaterialsPanel,
  type ResearchMaterial,
  type ResearchMaterialLocator,
} from '../../modules/research-materials'
import { ProjectCreatePopover } from './ProjectCreatePopover'
import { ProjectScopeMenu } from './ProjectScopeMenu'
import { agentProjectShellCopy } from './projectShellCopy'
import { conversationHistoryCopy } from './conversationHistoryCopy'
import { agentComposerCopy } from './agentComposerCopy'
import { getAgentAttachmentCopy } from './agentAttachmentCopy'
import { agentOperationCopy } from './agentOperationCopy'
import { agentEvidenceCopy } from './agentEvidenceCopy'
import { getCompletedResearchReportCopy } from './agentCompletedResearchReportCopy'
import { ProjectConversationList } from './ProjectConversationList'
import { deleteResearchProject, listResearchProjects, type ResearchProject } from '../../modules/research-projects'
import { createMaterialFirstResearchProject } from '../../modules/socio-match-workspace'
import { ResearchAgentBot } from './ResearchAgentBot'
import { ResearchAgentShader } from './ResearchAgentShader'
import { ResearchPromptCarousel } from './ResearchPromptCarousel'
import deepResearchGuidance from '../../assets/agent/new-research-guidance.webp'
import { useAppLocale } from '../../i18n/appLocale'
import type { AppLocale } from '../i18n/AppLocaleProvider'
import { AssistantTurn } from './ConversationTurn'
import { useTheoryPlanConfirmation } from './useTheoryPlanConfirmation'
import {
  citationDimension,
  citationKindLabel,
  localizedToolDetail,
  localizedToolLabel,
  objectRecord,
  resultItemsFromOutput,
  type AgentPageStatus,
} from './conversationPresentation'
import './agent-conversation-history.css'
import './research-agent-page.css'
import './research-agent-conversation.css'
import './new-research-workspace.css'

// The conversation controller is shared by the standalone Agent and embedded
// research workspaces. Embedded callers provide the research context explicitly;
// the standalone route remains isolated in the read-only Agent workspace.
const MAX_AGENT_MESSAGE_LENGTH = 12_000
const DRAFT_STORAGE_KEY = 'qunxue.agent.composer-draft.v2'
const PENDING_TURN_STORAGE_KEY = 'qunxue.agent.pending-turn.v2'
const INTERRUPTED_TURN_STORAGE_KEY = 'qunxue.agent.interrupted-turn.v2'
const KNOWLEDGE_RELEASE_STORAGE_KEY = 'qunxue.agent.knowledge-releases.v1'
const AGENT_RUNTIME_STORAGE_KEY = 'qunxue.agent.runtime-modes.v1'
const DEEP_RESEARCH_INTRO_SESSION_KEY = 'qunxue.agent.deep-research-intro-session.v1'
const DEEP_RESEARCH_INTRO_TIMEOUT_MS = 10_000
// 退场动画时长，和 research-agent-conversation.css 里 agent-rail-leave 保持一致。
const RAIL_EXIT_MS = 220

type AgentComposerMode = 'standard' | 'deep-research'
type DeepResearchMockStage = 'idle' | 'clarifying' | 'planning' | 'researching' | 'completed'
type DeepResearchExportState = 'idle' | 'docx' | 'pdf'

function attachmentStatusLabel(material: ResearchMaterial, locale: 'zh-CN' | 'en-US') {
  const { status } = getAgentAttachmentCopy(locale)
  if (material.unavailableReason === 'ocr_required') return status.ocrRequired
  if (material.unavailableReason === 'transcription_unavailable') return status.transcriptionUnavailable
  if (material.unavailableReason === 'transcription_required') return status.transcriptionRequired
  if (material.ingestionStatus === 'queued') return status.queued
  if (material.ingestionStatus === 'failed' || material.status === 'failed') return status.failed
  return status.processing
}

const DEEP_RESEARCH_MOCK_STEPS = [
  '拆解研究问题',
  '检索知识库与个人材料',
  '补充并阅读公开网页',
  '核对来源，整理研究结论',
]

function DeepResearchMockFlow({
  stage,
  question,
  stepIndex,
  options = ['概念与理论背景', '现实案例与最新资料', '不同观点之间的争议', '研究方法与数据'],
  onChooseIntent,
  onSkip,
  onConfirmPlan,
  onEdit,
  knowledgeCount,
  webCount,
  toolSteps = [],
  elapsedSeconds = 0,
  conclusion,
  exportState = 'idle',
  onExport,
  onContinueResearch,
  researchEntryBusy = false,
  collaboration = false,
}: {
  collaboration?: boolean
  stage: DeepResearchMockStage
  question: string
  stepIndex: number
  options?: string[]
  onChooseIntent: (intent: string) => void
  onSkip: () => void
  onConfirmPlan: () => void
  onEdit: () => void
  knowledgeCount?: number
  webCount?: number
  toolSteps?: AgentToolStep[]
  elapsedSeconds?: number
  conclusion?: string
  exportState?: DeepResearchExportState
  onExport?: (kind: 'docx' | 'pdf') => void
  onContinueResearch?: () => void
  researchEntryBusy?: boolean
}) {
  const { locale } = useAppLocale()
  const completedCopy = getCompletedResearchReportCopy(locale)
  const [customIntent, setCustomIntent] = useState('')
  const [detailsOpen, setDetailsOpen] = useState(false)
  // 选完到计划卡出现之间要等一次往返，中间没有反馈就像点空了。
  const [chosenIntent, setChosenIntent] = useState<string | null>(null)
  if (stage === 'idle') return null

  if (stage === 'clarifying') {
    return (
      <section
        className={`deep-research-mock-card deep-research-mock-card--question${collaboration ? ' research-flow-card' : ''}${chosenIntent ? ' is-answered' : ''}`}
        aria-label={collaboration ? "研究下一步" : "确认研究意图"}
      >
        <h2>{question}</h2>
        <div className="deep-research-mock-card__options" role="radiogroup" aria-label="研究角度">
          {options.filter((option) => option !== '更多自定义').map((option, index) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={chosenIntent === option}
              disabled={chosenIntent !== null}
              className={chosenIntent === option ? 'is-chosen' : undefined}
              onClick={() => { setChosenIntent(option); onChooseIntent(option) }}
            >
              <b>{chosenIntent === option ? <CheckIcon size={14} weight="bold" /> : String.fromCharCode(65 + index)}</b>
              {option}
              {chosenIntent === option ? <em>已选择</em> : null}
            </button>
          ))}
        </div>
        <div className="deep-research-mock-card__options deep-research-mock-card__options--custom">
          <button
            type="button"
            role="radio"
            aria-checked={chosenIntent === customIntent.trim() && customIntent.trim() !== ''}
            disabled={chosenIntent !== null}
            onClick={() => setCustomIntent((current) => current || ' ')}
          >
            <b>E</b>更多自定义
          </button>
          <button type="button" disabled={chosenIntent !== null} onClick={() => { setChosenIntent('跳过'); onSkip() }}>跳过</button>
        </div>
        {customIntent !== '' && chosenIntent === null ? (
          <label className="deep-research-mock-card__other">
            <span>补充方向</span>
            <input autoFocus value={customIntent.trim()} onChange={(event) => setCustomIntent(event.target.value)} placeholder="写下你想研究的方向" />
            <button type="button" disabled={!customIntent.trim()} onClick={() => { setChosenIntent(customIntent.trim()); onChooseIntent(customIntent.trim()) }}>继续</button>
          </label>
        ) : null}
        {chosenIntent ? (
          <p className="deep-research-mock-card__answered" aria-live="polite">
            {collaboration ? <>正在根据你的选择继续讨论。</> : <>已按<strong>{chosenIntent}</strong>这个角度整理研究计划，稍等一下。</>}
          </p>
        ) : null}
      </section>
    )
  }

  if (stage === 'planning') {
    return (
      <section className="deep-research-mock-card" aria-label="研究计划">
        <h2>研究：{question}</h2>
        <div className="deep-research-mock-card__plan">
          {options.map((step, index) => <div key={`${step}-${index}`}><strong>{index + 1}</strong><span>{step}</span></div>)}
        </div>
        <div className="deep-research-mock-card__actions">
          <button type="button" className="is-primary" onClick={onConfirmPlan}>开始深入研究</button>
          <button type="button" onClick={onEdit}>返回修改</button>
        </div>
      </section>
    )
  }

  // 完成后以结论和后续操作替代过程清单，详细过程仍可展开工具调用查看。
  const done = stage === 'completed'
  const percent = done
    ? 100
    : Math.round(((Math.min(stepIndex, DEEP_RESEARCH_MOCK_STEPS.length - 1) + 0.5) / DEEP_RESEARCH_MOCK_STEPS.length) * 100)
  const reachedIndex = done ? DEEP_RESEARCH_MOCK_STEPS.length : stepIndex
  const toolCalls = toolSteps.length
    ? toolSteps.map((step) => ({ tool: step.tool, label: step.label, detail: step.detail || '' }))
    : [{ tool: 'research', label: done ? completedCopy.toolsComplete : '等待工具调用', detail: done ? '' : '研究即将开始' }]
  return (
    <section
      className={`deep-research-mock-card deep-research-mock-card--progress${done ? ' deep-research-mock-card--done' : ''}`}
      aria-label={done ? completedCopy.region : '研究进度'}
      aria-live="polite"
    >
      <div className="deep-research-mock-card__eyebrow">{done ? completedCopy.eyebrow : '正在深入研究'}</div>
      <h2>{done ? completedCopy.heading : '我正在逐步核对证据'}</h2>
      <div className="deep-research-mock-card__progress-meta">
        <span>{elapsedSeconds > 0
          ? (done ? completedCopy.time(elapsedSeconds) : `已运行 ${formatElapsed(elapsedSeconds)}`)
          : done ? completedCopy.completed : '正在开始'}</span>
        <span>{percent}%</span>
      </div>
      <div className="deep-research-mock-card__progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <span style={{ width: `${percent}%` }} />
      </div>
      {!done ? <div className="deep-research-mock-card__steps">
        {DEEP_RESEARCH_MOCK_STEPS.map((step, index) => (
          <div key={step} className={index < reachedIndex ? 'is-complete' : index === reachedIndex ? 'is-active' : ''}>
            <span aria-hidden="true">{index < reachedIndex ? '✓' : index === reachedIndex ? '•' : '○'}</span>{step}
          </div>
        ))}
      </div> : null}
      {done ? (
        <div className="deep-research-mock-card__conclusion">
          <div className="deep-research-mock-card__eyebrow">{completedCopy.region}</div>
          <p>{conclusion || completedCopy.missingConclusion}</p>
          <div className="deep-research-mock-card__result-meta">
            <span>{completedCopy.knowledgeCount(knowledgeCount ?? 0)}</span>
            <span>{completedCopy.webCount(webCount ?? 0)}</span>
          </div>
        </div>
      ) : null}
      <button type="button" className="deep-research-mock-card__details-toggle" onClick={() => setDetailsOpen((open) => !open)} aria-expanded={detailsOpen}>
        {done ? (detailsOpen ? completedCopy.hideTools : completedCopy.showTools)
          : (detailsOpen ? '收起工具调用' : '查看工具调用')}<CaretDownIcon size={13} weight="bold" className={detailsOpen ? 'is-open' : ''} />
      </button>
      {detailsOpen ? (
        <div className="deep-research-mock-card__tool-calls">
          {toolCalls.map((call, index) => (
            <div key={`${call.tool}-${index}`} className={toolSteps[index]?.status === 'completed' || index < reachedIndex ? 'is-complete' : index === reachedIndex ? 'is-active' : ''}>
              <span>{toolSteps[index]?.status === 'completed' || index < reachedIndex ? '✓' : index === reachedIndex ? '•' : '○'}</span>
              <strong>{call.label}</strong>
              <small>{call.detail}</small>
            </div>
          ))}
        </div>
      ) : null}
      {done ? (
        <div className="deep-research-mock-card__export">
          <p>{completedCopy.exportHint}</p>
          <div className="deep-research-mock-card__export-actions">
            {onExport ? <>
              <button type="button" disabled={exportState !== 'idle'} onClick={() => onExport('docx')}>
                <DownloadSimpleIcon size={14} weight="bold" />{exportState === 'docx' ? completedCopy.generatingWord : completedCopy.exportWord}
              </button>
              <button type="button" disabled={exportState !== 'idle'} onClick={() => onExport('pdf')}>
                <FilePdfIcon size={14} />{exportState === 'pdf' ? completedCopy.generatingPdf : completedCopy.exportPdf}
              </button>
            </> : null}
            <button type="button" className="deep-research-mock-card__continue"
              disabled={researchEntryBusy} onClick={onContinueResearch}>
              {researchEntryBusy ? completedCopy.preparingResearch : completedCopy.continueResearch}<CaretRightIcon size={14} />
            </button>
          </div>
        </div>
      ) : null}
    </section>
  )
}

function localizedTurnFailure(code: string, message: string, locale: AppLocale) {
  if (locale !== 'en-US') return message
  if (code === 'not_found') return 'This conversation does not exist or you do not have access.'
  if (code === 'run_in_progress' || code === 'credit_run_in_progress') return 'A response is already being generated. Please wait.'
  return 'This response did not finish. Your message is still here and can be sent again.'
}

type PendingTurnAttempt = {
  question: string
  idempotencyKey: string
  conversationId: string | null
  runId?: string | null
  materialIds: string[]
  request?: AgentTurnRequest
}

type SelectedCitationContext = {
  citation: AgentCitation
  knowledgeReleaseId: string | null
}

function conversationStorageScope(userId: string | null, conversationId: string | null, taskId: string | null, workspace: string) {
  return userId ? `${encodeURIComponent(userId)}.${conversationId ? `conversation.${encodeURIComponent(conversationId)}` : `draft.${workspace}.${encodeURIComponent(taskId ?? 'independent')}`}` : null
}

function scopedSessionKey(base: string, userId: string | null) {
  return userId ? `${base}.${userId}` : null
}

function readStoredDraft(userId: string | null) {
  if (typeof window === 'undefined') return ''
  try {
    const storageKey = scopedSessionKey(DRAFT_STORAGE_KEY, userId)
    return storageKey
      ? window.localStorage.getItem(storageKey)?.slice(0, MAX_AGENT_MESSAGE_LENGTH) ?? ''
      : ''
  } catch {
    return ''
  }
}

function persistDraft(userId: string | null, value: string) {
  if (typeof window === 'undefined') return
  try {
    const storageKey = scopedSessionKey(DRAFT_STORAGE_KEY, userId)
    if (!storageKey) return
    if (value) window.localStorage.setItem(storageKey, value)
    else window.localStorage.removeItem(storageKey)
  } catch {
    // Storage recovery is optional; the controlled composer remains usable.
  }
}

function readPendingTurnAttempt(userId: string | null): PendingTurnAttempt | null {
  if (typeof window === 'undefined') return null
  try {
    const storageKey = scopedSessionKey(PENDING_TURN_STORAGE_KEY, userId)
    if (!storageKey) return null
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<PendingTurnAttempt>
    if (
      typeof value.question !== 'string'
      || !value.question.trim()
      || value.question.length > MAX_AGENT_MESSAGE_LENGTH
      || typeof value.idempotencyKey !== 'string'
      || !value.idempotencyKey
      || (value.conversationId !== null && typeof value.conversationId !== 'string')
    ) return null
    return {
      question: value.question,
      idempotencyKey: value.idempotencyKey,
      conversationId: value.conversationId ?? null,
      runId: typeof value.runId === 'string' && value.runId ? value.runId : null,
      request: value.request && typeof value.request.message === 'string' ? value.request : undefined,
      materialIds: Array.isArray(value.materialIds)
        ? value.materialIds.filter((item): item is string => typeof item === 'string').slice(0, 20)
        : [],
    }
  } catch {
    return null
  }
}

function persistPendingTurnAttempt(userId: string | null, value: PendingTurnAttempt | null) {
  if (typeof window === 'undefined') return
  try {
    const storageKey = scopedSessionKey(PENDING_TURN_STORAGE_KEY, userId)
    if (!storageKey) return
    if (value) window.localStorage.setItem(storageKey, JSON.stringify(value))
    else window.localStorage.removeItem(storageKey)
  } catch {
    // The in-memory idempotency key still protects the active retry.
  }
}

function readInterruptedTurn(userId: string | null): StreamingTurn | null {
  if (typeof window === 'undefined') return null
  try {
    const storageKey = scopedSessionKey(INTERRUPTED_TURN_STORAGE_KEY, userId)
    if (!storageKey) return null
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return null
    const value = objectRecord(JSON.parse(raw))
    if (
      !value
      || typeof value.question !== 'string'
      || !value.question.trim()
      || value.question.length > MAX_AGENT_MESSAGE_LENGTH
      || typeof value.answer !== 'string'
      || value.interrupted !== true
      || !Array.isArray(value.citations)
      || !Array.isArray(value.toolSteps)
      || !Array.isArray(value.canvasPatches)
    ) return null
    const toolSteps = value.toolSteps.filter((item): item is ResearchToolStep => {
      const step = objectRecord(item)
      return Boolean(
        step
        && typeof step.id === 'string'
        && typeof step.tool === 'string'
        && typeof step.label === 'string'
        && (step.status === 'running' || step.status === 'completed' || step.status === 'failed'),
      )
    })
    return {
      runId: typeof value.runId === 'string' ? value.runId : null,
      question: value.question,
      answer: value.answer,
      citations: value.citations as AgentCitation[],
      toolSteps,
      canvasPatches: value.canvasPatches as ResearchCanvasStreamingTurn['canvasPatches'],
      startedAt: typeof value.startedAt === 'number' && Number.isFinite(value.startedAt) ? value.startedAt : Date.now(),
      interrupted: true,
      failure: typeof value.failure === 'string' && value.failure ? value.failure : undefined,
      creditsDepleted: value.creditsDepleted === true,
    }
  } catch {
    return null
  }
}

function persistInterruptedTurn(userId: string | null, value: StreamingTurn | null) {
  if (typeof window === 'undefined') return
  try {
    const storageKey = scopedSessionKey(INTERRUPTED_TURN_STORAGE_KEY, userId)
    if (!storageKey) return
    if (value) window.localStorage.setItem(storageKey, JSON.stringify(value))
    else window.localStorage.removeItem(storageKey)
  } catch {
    // The stopped turn remains visible in memory when storage is unavailable.
  }
}

function readStringMap(userId: string | null, base: string): Record<string, string> {
  if (typeof window === 'undefined') return {}
  try {
    const storageKey = scopedSessionKey(base, userId)
    if (!storageKey) return {}
    const raw = window.sessionStorage.getItem(storageKey)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>)
        .filter((entry): entry is [string, string] => (
          Boolean(entry[0]) && typeof entry[1] === 'string' && Boolean(entry[1].trim())
        ))
        .slice(-100),
    )
  } catch {
    return {}
  }
}

function persistStringMap(userId: string | null, base: string, values: Record<string, string>) {
  if (typeof window === 'undefined') return
  try {
    const storageKey = scopedSessionKey(base, userId)
    if (storageKey) window.sessionStorage.setItem(storageKey, JSON.stringify(values))
  } catch {
    // URL state and persisted turns remain authoritative when storage is disabled.
  }
}

function readStoredRuntimeModes(userId: string | null): Record<string, AgentRuntimeMode> {
  const stored = readStringMap(userId, AGENT_RUNTIME_STORAGE_KEY)
  return Object.fromEntries(
    Object.entries(stored).filter((entry): entry is [string, AgentRuntimeMode] => (
      entry[1] === 'mock' || entry[1] === 'base' || entry[1] === 'sft'
    )),
  )
}

type MaterialCitationFields = {
  material_id?: unknown
  materialId?: unknown
  parse_id?: unknown
  parseId?: unknown
  segment_id?: unknown
  segmentId?: unknown
  locator?: unknown
}

function materialCitationFields(citation: AgentCitation | null): {
  materialId: string | null
  parseId: string | null
  segmentId: string | null
  locator: ResearchMaterialLocator | null
} {
  if (!citation || (citation.kind !== 'material' && citation.kind !== 'research_material')) {
    return { materialId: null, parseId: null, segmentId: null, locator: null }
  }
  const fields = citation as AgentCitation & MaterialCitationFields
  const materialId = typeof fields.material_id === 'string'
    ? fields.material_id
    : typeof fields.materialId === 'string' ? fields.materialId : null
  const segmentId = typeof fields.segment_id === 'string'
    ? fields.segment_id
    : typeof fields.segmentId === 'string' ? fields.segmentId : null
  const parseId = typeof fields.parse_id === 'string'
    ? fields.parse_id
    : typeof fields.parseId === 'string' ? fields.parseId : null
  return {
    materialId,
    parseId,
    segmentId,
    locator: fields.locator ? normalizeMaterialLocator(fields.locator) : null,
  }
}

function tombstoneMaterialCitation(citation: AgentCitation, materialId: string): AgentCitation {
  if (materialCitationFields(citation).materialId !== materialId) return citation
  return { ...citation, deleted: true, excerpt: null }
}

function tombstoneConversationMaterial(conversation: AgentConversation, materialId: string): AgentConversation {
  let changed = false
  const turns = conversation.turns.map((turn) => {
    const citations = turn.assistant.citations.map((citation) => {
      return tombstoneMaterialCitation(citation, materialId)
    })
    const affected = citations.some((citation, index) => citation !== turn.assistant.citations[index])
    if (!affected) return turn
    changed = true
    return {
      ...turn,
      assistant: { ...turn.assistant, content: DELETED_MATERIAL_ANSWER, citations },
    }
  })
  return changed ? { ...conversation, turns } : conversation
}


// 网页来源的副标题给域名，比统一写"来源"更能让人判断这条证据可不可信。
function citationHost(citation: AgentCitation) {
  if (citation.source_kind !== 'web' || !citation.source_id) return null
  try {
    return new URL(citation.source_id).host.replace(/^www\./, '')
  } catch {
    return null
  }
}

function citationToRail(citation: AgentCitation, locale: AppLocale): ResearchCitation {
  const material = materialCitationFields(citation)
  const materialLocator = material.locator ? formatMaterialLocator(material.locator) : null
  const host = citationHost(citation)
  // 知识条目号形如 D1:C213，前缀就是知识库的维度，用它取和知识库页面同一套色。
  const dimension = citationDimension(citation)
  return {
    id: citation.citation_id,
    title: citation.label,
    kind: citation.kind,
    subtitle: host ?? `${citationKindLabel(citation.kind, locale)}${materialLocator ? ` · ${materialLocator}` : citation.knowledge_id ? ` · ${citation.knowledge_id}` : ''}`,
    excerpt: citation.excerpt,
    knowledgeId: citation.knowledge_id,
    group: citation.source_kind === 'web'
      ? 'web'
      : citation.kind === 'material' || citation.kind === 'research_material' ? 'material' : 'knowledge',
    dimension,
  }
}

function toActivity(step: ResearchToolStep, locale: AppLocale): ResearchActivity {
  return {
    id: step.id,
    tool: step.tool,
    label: localizedToolLabel(step.tool, locale, step.label),
    status: step.status,
    interrupted: step.interrupted,
    input: step.input,
    detail: step.detail ? localizedToolDetail(step.detail, locale) : step.detail,
    resultItems: resultItemsFromOutput(step.output),
  }
}

function researchStepForTools(steps: ResearchToolStep[]): number {
  const active = [...steps].reverse().find((step) => step.status === 'running')
  const tool = active?.tool || steps[steps.length - 1]?.tool
  if (!tool) return 0
  if (['search_knowledge', 'browse_knowledge_directory', 'search_research_materials'].includes(tool)) return 1
  if (['search_web', 'read_web_page'].includes(tool)) return 2
  if (['read_knowledge_entry', 'read_sources', 'read_research_material_context'].includes(tool)) return 2
  return 3
}

const DEEP_RESEARCH_TRACE = 'deep_research'

type DeepResearchRecord = { elapsedSeconds: number; knowledgeCount: number; webCount: number }

/** 深入研究完成时后端留在工具轨迹里的一条记录，重开对话靠它还原那张卡片。 */
function deepResearchRecord(turn: AgentTurn | undefined): DeepResearchRecord | null {
  const trace = turn?.tool_traces?.find((item) => item.tool === DEEP_RESEARCH_TRACE)
  const output = trace?.output
  if (!output || typeof output !== 'object') return null
  const value = output as Record<string, unknown>
  if (value.schema_version !== 1) return null
  return {
    elapsedSeconds: typeof value.elapsed_seconds === 'number' ? value.elapsed_seconds : 0,
    knowledgeCount: typeof value.knowledge_count === 'number' ? value.knowledge_count : 0,
    webCount: typeof value.web_count === 'number' ? value.web_count : 0,
  }
}

function persistedToolSteps(traces: AgentToolTrace[] | undefined): ResearchToolStep[] {
  let steps: ResearchToolStep[] = []
  for (const trace of traces ?? []) {
    if (trace.tool === DEEP_RESEARCH_TRACE) continue
    const event: AgentToolEvent = trace.phase === 'started'
      ? { type: 'tool_started', tool: trace.tool, call_id: trace.call_id, input: trace.input ?? undefined, detail: trace.detail }
      : trace.phase === 'failed'
        ? {
            type: 'tool_failed',
            tool: trace.tool,
            call_id: trace.call_id,
            input: trace.input ?? undefined,
            message: trace.detail ?? '工具调用失败',
            error_code: trace.error ?? null,
            detail: trace.detail ?? null,
          }
        : { type: 'tool_finished', tool: trace.tool, call_id: trace.call_id, output: trace.output, detail: trace.detail }
    steps = reduceToolSteps(steps, event)
  }
  return steps
}

function AgentConversationHistoryRail({
  projects,
  setProjects,
  projectListError = null,
  selectedTaskId = null,
  activeConversationId,
  conversations,
  loading,
  onDelete,
  onDeleteProject,
  onNewConversation,
  onOpen,
  onRename,
}: {
  projects: ResearchProject[]
  setProjects: (projects: ResearchProject[]) => void
  projectListError?: string | null

  selectedTaskId?: string | null
  activeConversationId: string | null
  conversations: AgentConversationSummary[]
  loading: boolean
  onDelete: (conversation: AgentConversationSummary) => Promise<void>
  onDeleteProject: (taskId: string) => Promise<void>
  onNewConversation: (taskId?: string) => void
  onOpen: (conversation: AgentConversationSummary) => void
  onRename: (conversation: AgentConversationSummary, title: string) => Promise<void>
}) {
  const { locale } = useAppLocale()
  const { create: { title: newProject }, cancel } = agentProjectShellCopy(locale)
  const copy = conversationHistoryCopy(locale).rail
  const safeConversations = Array.isArray(conversations) ? conversations : []
  const [projectError, setProjectError] = useState<string | null>(null)
  const [projectCreateAnchor, setProjectCreateAnchor] = useState<HTMLElement | null>(null)
  const [projectTitle, setProjectTitle] = useState('')
  const [savingProject, setSavingProject] = useState(false)
  async function createProject(event: FormEvent) {
    event.preventDefault()
    if (!projectTitle.trim() || savingProject) return
    setSavingProject(true)
    try {
      const project = await createMaterialFirstResearchProject(crypto.randomUUID(), projectTitle.trim())
      setProjects([{ task_id: project.taskId, project_title: projectTitle.trim(), status: project.status }, ...projects])
      setProjectCreateAnchor(null)
      setProjectTitle('')
      onNewConversation(project.taskId)
    } catch (cause) {
      setProjectError(cause instanceof Error ? cause.message : copy.projectCreationFailed)
    } finally { setSavingProject(false) }
  }
  const railRef = useRef<HTMLElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [actionView, setActionView] = useState<{
    conversationId: string
    left: number
    top: number
    mode: 'menu' | 'rename' | 'delete'
  } | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const actionConversation = actionView
    ? safeConversations.find((conversation) => conversation.conversation_id === actionView.conversationId) ?? null
    : null

  useLayoutEffect(() => {
    if (!actionView?.conversationId || window.innerWidth > 760) return
    const place = () => {
      const viewport = window.visualViewport
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0
      const width = viewport?.width ?? window.innerWidth, height = viewport?.height ?? window.innerHeight
      const anchor = railRef.current?.querySelector<HTMLElement>('.agent-conversation-history__actions[aria-expanded="true"]')
      const rect = anchor?.getBoundingClientRect()
      const panel = popoverRef.current
      setActionView(current => {
        if (!current) return current
        const nextLeft = Math.max(left + 8, Math.min(rect?.right ?? current.left, left + width - (panel?.offsetWidth || 244) - 8))
        const nextTop = Math.max(top + 8, Math.min(rect?.top ?? current.top, top + height - (panel?.offsetHeight || 180) - 8))
        return current.left === nextLeft && current.top === nextTop ? current : { ...current, left: nextLeft, top: nextTop }
      })
    }
    place()
    const viewport = window.visualViewport
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    return () => { viewport?.removeEventListener('resize', place); viewport?.removeEventListener('scroll', place); window.removeEventListener('resize', place) }
  }, [actionView?.conversationId, actionView?.mode, actionError])

  useEffect(() => {
    if (!actionView) return undefined
    const closePopover = (event: globalThis.PointerEvent) => {
      const target = event.target as Node
      if (!railRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
        setActionView(null)
      }
    }
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        const trigger = railRef.current?.querySelector<HTMLElement>('.agent-conversation-history__actions[aria-expanded="true"]')
        setActionView(null); trigger?.focus({ preventScroll: true })
      }
    }
    const closeOnViewportChange = () => { if (window.innerWidth > 760) setActionView(null) }
    document.addEventListener('pointerdown', closePopover)
    document.addEventListener('keydown', closeOnEscape)
    window.addEventListener('resize', closeOnViewportChange)
    window.addEventListener('scroll', closeOnViewportChange, true)
    globalThis.requestAnimationFrame?.(() => {
      popoverRef.current?.querySelector<HTMLElement>('button, input')?.focus()
    })
    return () => {
      document.removeEventListener('pointerdown', closePopover)
      document.removeEventListener('keydown', closeOnEscape)
      window.removeEventListener('resize', closeOnViewportChange)
      window.removeEventListener('scroll', closeOnViewportChange, true)
    }
  }, [actionView])

  function switchActionMode(mode: 'rename' | 'delete') {
    setActionView((current) => current ? { ...current, mode } : null)
    setDraftTitle(actionConversation?.title ?? '')
    setActionError(null)
  }

  async function submitRename(conversation: AgentConversationSummary) {
    const title = draftTitle.trim()
    if (!title || title === conversation.title) {
      setActionView(null)
      return
    }
    setBusyId(conversation.conversation_id)
    setActionError(null)
    try {
      await onRename(conversation, title)
      setActionView(null)
    } catch (cause: unknown) {
      setActionError(cause instanceof Error ? cause.message : copy.conversationRenameFailed)
    } finally {
      setBusyId(null)
    }
  }

  async function confirmDelete(conversation: AgentConversationSummary) {
    setBusyId(conversation.conversation_id)
    setActionError(null)
    try {
      await onDelete(conversation)
      setActionView(null)
    } catch (cause: unknown) {
      setActionError(cause instanceof Error ? cause.message : copy.conversationDeleteFailed)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <section ref={railRef} className="agent-conversation-history" aria-label={copy.label}>
      <div className="agent-conversation-history__heading">
        <h2>{copy.projects}</h2>
        <button type="button" className="agent-conversation-history__new" aria-label={newProject} title={newProject} aria-expanded={Boolean(projectCreateAnchor)} onClick={(event) => { setProjectError(null); setActionView(null); setProjectCreateAnchor(projectCreateAnchor ? null : event.currentTarget) }}><PlusIcon size={16} /></button>
      </div>
      {projectCreateAnchor ? <ProjectCreatePopover anchor={projectCreateAnchor} title={projectTitle} saving={savingProject} error={projectError}
        onTitleChange={setProjectTitle} onCancel={() => setProjectCreateAnchor(null)} onSubmit={(event) => { void createProject(event) }} /> : null}
      {projectListError ? <p role="alert">{projectListError}</p> : null}
      {loading ? <BrandLoading compact message={copy.loading} /> : (
        <ProjectConversationList projects={projects} conversations={safeConversations} onDeleteProject={onDeleteProject}
          activeTaskId={safeConversations.find((item) => item.conversation_id === activeConversationId)?.task_id ?? selectedTaskId}
          onStart={onNewConversation} onStartIndependent={() => onNewConversation()} renderConversation={(conversation) => {
            const conversationId = conversation.conversation_id
            return (
              <div className="agent-conversation-history__item" key={conversationId}>
                <div className="agent-conversation-history__row" data-current={conversationId === activeConversationId ? 'true' : undefined}>
                  <button
                    className="agent-conversation-history__open"
                    type="button"
                    aria-current={conversationId === activeConversationId ? 'true' : undefined}
                    onClick={() => onOpen(conversation)}
                    title={conversation.title}
                  >
                    <span>{conversation.title}</span>
                  </button>
                  <button
                    className="agent-conversation-history__actions"
                    type="button"
                    aria-label={copy.openActions}
                    aria-haspopup="menu"
                    aria-expanded={actionView?.conversationId === conversationId}
                    onClick={(event) => {
                      if (actionView?.conversationId === conversationId) {
                        setActionView(null)
                        return
                      }
                      const rect = event.currentTarget.getBoundingClientRect()
                      setActionError(null)
                      setActionView({
                        conversationId,
                        left: Math.min(rect.right + 8, window.innerWidth - 260),
                        top: Math.min(rect.top - 4, window.innerHeight - 160),
                        mode: 'menu',
                      })
                    }}
                  >
                    <DotsThreeIcon size={18} weight="bold" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )
          }} />
      )}
      </section>
      {actionView && actionConversation ? createPortal(
        <div
          ref={popoverRef}
          className={`agent-conversation-history__popover is-${actionView.mode}`}
          style={{ left: actionView.left, top: actionView.top }}
        >
          {actionView.mode === 'menu' ? (
            <div role="menu">
              <button type="button" role="menuitem" onClick={() => switchActionMode('rename')}>
                <PencilLineIcon size={14} aria-hidden="true" />{copy.rename}
              </button>
              <button className="is-danger" type="button" role="menuitem" onClick={() => switchActionMode('delete')}>
                <TrashIcon size={14} aria-hidden="true" />{copy.deleteConversation}
              </button>
            </div>
          ) : actionView.mode === 'rename' ? (
            <form aria-label={copy.renameTitle} onSubmit={(event) => { event.preventDefault(); void submitRename(actionConversation) }}>
              <input
                aria-label={copy.renameTitle}
                disabled={busyId === actionConversation.conversation_id}
                maxLength={120}
                value={draftTitle}
                onChange={(event) => setDraftTitle(event.target.value)}
              />
              <div>
                <button type="button" disabled={busyId === actionConversation.conversation_id} onClick={() => setActionView(null)}>{cancel}</button>
                <button className="is-primary" type="submit" aria-label={copy.saveName} disabled={busyId === actionConversation.conversation_id || !draftTitle.trim()}>{copy.save}</button>
              </div>
            </form>
          ) : (
            <div role="dialog" aria-label={copy.deleteConversation}>
              <strong>{copy.deleteTitle}</strong>
              <div>
                <button type="button" disabled={busyId === actionConversation.conversation_id} onClick={() => setActionView(null)}>{cancel}</button>
                <button className="is-danger" type="button" disabled={busyId === actionConversation.conversation_id} aria-label={copy.confirmDelete} onClick={() => { void confirmDelete(actionConversation) }}>{copy.delete}</button>
              </div>
            </div>
          )}
          {actionError ? <p role="alert">{actionError}</p> : null}
        </div>,
        (window.innerWidth <= 760 ? railRef.current?.closest('.desktop-rail') : null) ?? railRef.current?.closest('.app-frame') ?? document.body,
      ) : null}
    </>
  )
}

function ConversationHistory({
  projects,
  setProjects,
  onNewConversation,
  onRename,
  onDelete,
  onDeleteProject,
  selectedTaskId,
  conversations,
  activeConversationId,
  loading,
  onOpen,
  onClose,
}: {
  projects: ResearchProject[]
  setProjects: (projects: ResearchProject[]) => void

  onNewConversation: (taskId?: string) => void
  onRename: (conversation: AgentConversationSummary, title: string) => Promise<void>
  onDelete: (conversation: AgentConversationSummary) => Promise<void>
  onDeleteProject: (taskId: string) => Promise<void>
  selectedTaskId: string | null

  conversations: AgentConversationSummary[]
  activeConversationId: string | null
  loading: boolean
  onOpen: (conversation: AgentConversationSummary) => void
  onClose: () => void
}) {
  const { locale } = useAppLocale()
  const copy = conversationHistoryCopy(locale).dialog
  const [query, setQuery] = useState('')
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const filtered = conversations.filter((conversation) => (
    conversation.title.toLowerCase().includes(query.trim().toLowerCase())
  ))

  useEffect(() => {
    closeButtonRef.current?.focus()
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  }, [onClose])

  return (
    <div className="new-research__history" role="dialog" aria-modal="true" aria-label={copy.label}>
      <header>
        <div><span>{copy.title}</span><strong>{copy.subtitle}</strong></div>
        <button ref={closeButtonRef} type="button" aria-label={copy.close} onClick={onClose}><XIcon size={16} /></button>
      </header>
      <label className="new-research__history-search">
        <MagnifyingGlassIcon size={15} />
        <input aria-label={copy.search} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={copy.searchPlaceholder} />
      </label>
      <div className="new-research__history-list">
        <AgentConversationHistoryRail projects={projects} setProjects={setProjects} conversations={filtered} activeConversationId={activeConversationId}
          selectedTaskId={selectedTaskId} loading={loading} onOpen={onOpen}
          onNewConversation={onNewConversation} onRename={onRename} onDelete={onDelete} onDeleteProject={onDeleteProject} />
      </div>
    </div>
  )
}

type ResearchAgentConversationPageProps = {
  userId: string | null
  embedded?: boolean
  referenceKnowledgeBaseId?: string | null
  onOpenCourseCitation?: (citation: AgentCitation) => void
  conversationId?: string | null
  knowledgeReleaseId?: string | null
  workspace?: 'agent' | 'research'
  taskId?: string | null
  documentId?: string | null
  sectionId?: string | null
  documentVersion?: number | null
  theoryPlanId?: string | null
  onTurnCompleted?: () => void
  onTheoryPlanApplied?: () => void
  onConversationStarted?: (identity: { conversation_id: string; task_id: string | null }) => void
  onConversationChange?: (conversation: AgentConversation) => void
  onStreamingTurnChange?: (turn: ResearchCanvasStreamingTurn | null) => void
  conversationTail?: ReactNode
  composerPrefix?: ReactNode
  showConversationManagement?: boolean
  historyRailTarget?: HTMLElement | null
  composerAriaLabel?: string
  suggestedPrompt?: string | null
  suggestedPromptKey?: number
  introSessionId?: string | null
  discussion?: ResearchDiscussion | null
  onClearDiscussion?: () => void
  citationRequest?: { id: string; key: number } | null
  enableResearchGuidance?: boolean
}

export function ResearchAgentConversationPage({
  userId,
  embedded = false,
  referenceKnowledgeBaseId: boundReferenceKnowledgeBaseId = null,
  onOpenCourseCitation,
  conversationId: boundConversationId = null,
  knowledgeReleaseId: boundKnowledgeReleaseId = null,
  workspace: boundWorkspace = 'agent',
  taskId: boundTaskId = null,
  documentId = null,
  sectionId = null,
  documentVersion = null,
  theoryPlanId = null,
  onTurnCompleted,
  onTheoryPlanApplied,
  onConversationChange,
  onConversationStarted,
  onStreamingTurnChange,
  conversationTail,
  composerPrefix,
  showConversationManagement = !embedded,
  historyRailTarget = null,
  composerAriaLabel,
  suggestedPrompt = null,
  suggestedPromptKey = 0,
  introSessionId = null,
  discussion = null,
  onClearDiscussion,
  citationRequest = null,
  enableResearchGuidance = false,
}: ResearchAgentConversationPageProps) {
  const { locale, text } = useAppLocale()
  const location = useLocation()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedConversationId = embedded ? boundConversationId : searchParams.get('conversation_id')
  const requestedKnowledgeReleaseId = embedded ? boundKnowledgeReleaseId : searchParams.get('knowledge_release_id')
  const storageWorkspace = embedded && boundReferenceKnowledgeBaseId ? `course:${boundReferenceKnowledgeBaseId}` : embedded ? boundWorkspace : 'agent'
  const requestedScope = conversationStorageScope(userId, requestedConversationId, embedded ? boundTaskId : searchParams.get('task_id'), storageWorkspace)
  const storageScope = useRef(requestedScope)
  const restoredPendingTurn = useRef<PendingTurnAttempt | null>(readPendingTurnAttempt(storageScope.current))
  const restoredInterruptedTurn = useRef<StreamingTurn | null>(readInterruptedTurn(storageScope.current))
  const [draft, setDraft] = useState(() => readStoredDraft(storageScope.current) || restoredPendingTurn.current?.question || '')
  const [conversations, setConversations] = useState<AgentConversationSummary[]>([])
  const [activeConversation, setActiveConversation] = useState<AgentConversation | null>(null)
  const taskId = embedded ? boundTaskId : (
    activeConversation?.conversation_id === requestedConversationId && activeConversation.task_id !== undefined
      ? activeConversation.task_id : searchParams.get('task_id')
  )
  const workspace = embedded ? boundWorkspace : taskId ? 'research' : 'agent'
  const [projects, setProjects] = useState<ResearchProject[]>([])
  const [projectListError, setProjectListError] = useState<string | null>(null)
  const projectScopeKey = conversations.map((item) => item.task_id ?? '').join(',')
  useEffect(() => {
    const controller = new AbortController()
    void listResearchProjects(controller.signal).then((items) => {
      if (!controller.signal.aborted) { setProjects(items); setProjectListError(null) }
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted && (cause as { name?: string })?.name !== 'AbortError') setProjectListError(text(...agentOperationCopy.projectsUnavailable))
    })
    return () => controller.abort()
  }, [projectScopeKey, text])

  const [streamingTurn, setStreamingTurnState] = useState<StreamingTurn | null>(restoredInterruptedTurn.current)
  const streamingTurnRef = useRef(streamingTurn)
  const setStreamingTurn = useCallback((update: SetStateAction<StreamingTurn | null>) => {
    const next = typeof update === 'function' ? update(streamingTurnRef.current) : update
    streamingTurnRef.current = next
    setStreamingTurnState(next)
  }, [])
  const [toolStepsByTurnId, setToolStepsByTurnId] = useState<Record<string, ResearchToolStep[]>>({})
  const [knowledgeReleaseByConversationId, setKnowledgeReleaseByConversationId] = useState<Record<string, string>>(() => {
    const stored = readStringMap(userId, KNOWLEDGE_RELEASE_STORAGE_KEY)
    return requestedConversationId && requestedKnowledgeReleaseId
      ? { ...stored, [requestedConversationId]: requestedKnowledgeReleaseId }
      : stored
  })
  const [runtimeModeByConversationId, setRuntimeModeByConversationId] = useState<Record<string, AgentRuntimeMode>>(() => readStoredRuntimeModes(userId))
  const [runtimeMode, setRuntimeMode] = useState<AgentRuntimeMode | null>(() => (
    requestedConversationId ? readStoredRuntimeModes(userId)[requestedConversationId] ?? null : null
  ))
  const [status, setStatus] = useState<AgentPageStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const [historyLoading, setHistoryLoading] = useState(!embedded)
  const [contextOpen, setContextOpen] = useState(false)
  // 研究工作区里内嵌的面板仍然保留这个浮层入口，独立 Agent 页已经由左侧对话记录栏取代它。
  const [historyOpen, setHistoryOpen] = useState(false)
  const closeHistory = useCallback(() => setHistoryOpen(false), [])
  // 用户手动收起研究面板后就不再自动弹出，直到换一段对话。
  const researchPanelDismissed = useRef(false)
  // 收起时先播完退场动画再卸载，所以挂载状态比 contextOpen 多活一小会儿。
  const [railMounted, setRailMounted] = useState(false)
  const [contextTab, setContextTab] = useState<ResearchContextTab>('agent')
  const [materialsOpen, setMaterialsOpen] = useState(false)
  const [materialMenuOpen, setMaterialMenuOpen] = useState(false)
  const [modeMenuOpen, setModeMenuOpen] = useState(false)
  const [composerMode, setComposerMode] = useState<AgentComposerMode>(() => restoredPendingTurn.current?.request?.mode === 'deep_research' ? 'deep-research' : 'standard')
  const [deepResearchIntroVisible, setDeepResearchIntroVisible] = useState(false)
  const deepResearchIntroShown = useRef(false)
  const [deepResearchMockStage, setDeepResearchMockStage] = useState<DeepResearchMockStage>('idle')
  const [deepResearchMockQuestion, setDeepResearchMockQuestion] = useState('')
  const [deepResearchMockOptions, setDeepResearchMockOptions] = useState<string[]>([])
  const [deepResearchMockStep, setDeepResearchMockStep] = useState(0)
  const [deepResearchElapsedSeconds, setDeepResearchElapsedSeconds] = useState(0)
  const deepResearchStartedAt = useRef<number | null>(null)
  const [deepResearchResult, setDeepResearchResult] = useState<{ summary?: string; knowledgeCount?: number; webCount?: number }>({})
  const deepResearchLifecycleStarted = useRef(false)
  const [reportExportState, setReportExportState] = useState<DeepResearchExportState>('idle')
  const [researchEntryBusy, setResearchEntryBusy] = useState(false)
  const researchEntryAbortController = useRef<AbortController | null>(null)
  const hasDeepResearchMockConversation = deepResearchMockStage !== 'idle'
  const [webSearchEnabled, setWebSearchEnabled] = useState(true)
  const [materialLocatorTarget, setMaterialLocatorTarget] = useState<{ taskId?: string; materialId: string; parseId: string | null; segmentId: string | null } | null>(null)
  const [selectedCitationContext, setSelectedCitationContext] = useState<SelectedCitationContext | null>(null)
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null)
  const [landingBackdropPhase, setLandingBackdropPhase] = useState<'visible' | 'leaving' | 'hidden'>('visible')
  const [stream] = useState(() => createConversationStreamController({ stream: streamAgentTurn, stop: stopAgentRun }))
  const conversationLoadAbortController = useRef<AbortController | null>(null)
  const conversationLoadGeneration = useRef(0)
  const pendingToolSteps = useRef<ResearchToolStep[]>([])
  const failedTurnAttempt = useRef<PendingTurnAttempt | null>(restoredPendingTurn.current)
  const activeTurnAttempt = useRef<PendingTurnAttempt | null>(null)
  const materialsOpenRef = useRef(false)
  const locallyDeletedMaterialIds = useRef(new Set<string>())
  const redactedStreamingMaterialIds = useRef(new Set<string>())
  const pendingConversationId = useRef<string | null>(requestedConversationId ?? restoredPendingTurn.current?.conversationId ?? null)
  const loadedConversationId = useRef<string | null>(null)
  const transcriptEndRef = useRef<HTMLDivElement>(null)
  const composerInputRef = useRef<HTMLTextAreaElement>(null)
  const materialMenuRef = useRef<HTMLDivElement>(null)
  const materialMenuButtonRef = useRef<HTMLButtonElement>(null)
  const modeMenuRef = useRef<HTMLDivElement>(null)
  const modeMenuButtonRef = useRef<HTMLButtonElement>(null)

  const {
    materialPickerOpen, materialPickerLoading, availableMaterials, attachedMaterials,
    materialUploading, materialFileInputRef, uploadTaskId,
    openMaterialAttachmentPicker, closeMaterialAttachmentPicker, toggleAttachedMaterial,
    removeAttachedMaterial, clearAttachedMaterials, resetAttachments, uploadComposerMaterials,
  } = useConversationAttachments({
    taskId,
    conversationId: activeConversation?.conversation_id,
    pendingConversationId,
    conversationLoadGeneration,
    setError,
    errorCopy: getAgentAttachmentCopy(locale).errors,
  })

  useLayoutEffect(() => {
    const input = composerInputRef.current
    if (!input) return
    const resize = () => {
      input.style.height = 'auto'
      input.style.height = `${input.scrollHeight}px`
    }
    resize()
    let width = input.clientWidth
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (input.clientWidth === width) return
      width = input.clientWidth
      resize()
    })
    observer?.observe(input)
    return () => observer?.disconnect()
  }, [draft])


  function openMaterials() {
    materialsOpenRef.current = true
    setMaterialsOpen(true)
  }

  function closeMaterials() {
    materialsOpenRef.current = false
    setMaterialsOpen(false)
  }

  useEffect(() => {
    if (!materialMenuOpen) return undefined

    function closeMaterialMenu(event: globalThis.KeyboardEvent | PointerEvent) {
      if (event instanceof globalThis.KeyboardEvent) {
        if (event.key !== 'Escape') return
        setMaterialMenuOpen(false)
        materialMenuButtonRef.current?.focus()
        return
      }
      if (!materialMenuRef.current?.contains(event.target as Node)) setMaterialMenuOpen(false)
    }

    document.addEventListener('keydown', closeMaterialMenu)
    document.addEventListener('pointerdown', closeMaterialMenu)
    return () => {
      document.removeEventListener('keydown', closeMaterialMenu)
      document.removeEventListener('pointerdown', closeMaterialMenu)
    }
  }, [materialMenuOpen])

  useEffect(() => {
    if (!modeMenuOpen) return undefined

    function closeModeMenu(event: globalThis.KeyboardEvent | PointerEvent) {
      if (event instanceof globalThis.KeyboardEvent) {
        if (event.key !== 'Escape') return
        setModeMenuOpen(false)
        modeMenuButtonRef.current?.focus()
        return
      }
      if (!modeMenuRef.current?.contains(event.target as Node)) setModeMenuOpen(false)
    }

    document.addEventListener('keydown', closeModeMenu)
    document.addEventListener('pointerdown', closeModeMenu)
    return () => {
      document.removeEventListener('keydown', closeModeMenu)
      document.removeEventListener('pointerdown', closeModeMenu)
    }
  }, [modeMenuOpen])

  function openResearchMaterials() {
    setMaterialMenuOpen(false)
    if (workspace === 'research' && taskId) {
      setMaterialLocatorTarget(null)
      openMaterials()
      return
    }
    navigate('/research/materials')
  }

  const turns = useMemo(() => activeConversation?.turns ?? [], [activeConversation])
  const [guidanceDismissed, setGuidanceDismissed] = useState(false)
  const researchAsk = latestResearchAsk(activeConversation)
  const hasResearchWork = turns.some(turn => turn.tool_traces?.some(trace =>
    ['ask_research_question', 'get_research_state', 'start_theory_matching', 'propose_document_revision', 'propose_document_creation'].includes(trace.tool)))
  const currentResearchAsk = researchAsk ?? (!hasResearchWork && !guidanceDismissed ? {
    question: '已有研究起点，接下来你想先推进什么？',
    options: ['把研究方案搭起来', '先查清依据', '再推敲研究问题'],
  } : null)
  const lastTurnId = turns.at(-1)?.turn_id
  useEffect(() => { setGuidanceDismissed(false) }, [requestedConversationId, lastTurnId])
  useEffect(() => {
    if (!citationRequest || !activeConversation) return
    const resolved = resolveResearchCitation(activeConversation, citationRequest.id)
    if (resolved) {
      setSelectedCitationContext(resolved)
      setContextTab('sources')
      setContextOpen(true)
    } else setError('这条依据未在当前对话中找到，暂时无法打开原文。')
  }, [citationRequest, activeConversation])

  const canStopGeneration = status === 'thinking' || status === 'retrieving' || status === 'answering'
  const isBusy = status === 'loading' || status === 'pausing' || status === 'pause-failed' || canStopGeneration
  const canSubmit = draft.trim().length > 0
    && !isBusy
    && !researchEntryBusy
    && !materialUploading
    && attachedMaterials.every((material) => material.status === 'ready')
  const isEmpty = !turns.length && !streamingTurn && !hasDeepResearchMockConversation
  const theoryConfirmation = useTheoryPlanConfirmation({
    conversation: activeConversation, requestedConversationId, taskId, userId,
    researchStandardUnfocused: embedded && workspace === 'research' && composerMode === 'standard'
      && !boundReferenceKnowledgeBaseId && !discussion,
    localTurnPresent: Boolean(streamingTurn),
    localProposalTrace: Boolean(streamingTurn?.toolSteps.some(step => step.tool === 'propose_theory_plan')),
    locale,
  })

  useEffect(() => {
    if (embedded || !isEmpty || composerMode !== 'standard' || deepResearchIntroShown.current) return undefined
    if (introSessionId && window.localStorage.getItem(DEEP_RESEARCH_INTRO_SESSION_KEY) === introSessionId) return undefined
    deepResearchIntroShown.current = true
    if (introSessionId) window.localStorage.setItem(DEEP_RESEARCH_INTRO_SESSION_KEY, introSessionId)
    setDeepResearchIntroVisible(true)
    const timeout = window.setTimeout(
      () => setDeepResearchIntroVisible(false),
      introSessionId ? DEEP_RESEARCH_INTRO_TIMEOUT_MS : 5000,
    )
    return () => window.clearTimeout(timeout)
  }, [composerMode, embedded, introSessionId, isEmpty])

  useEffect(() => {
    onStreamingTurnChange?.(streamingTurn)
  }, [onStreamingTurnChange, streamingTurn])

  useEffect(() => {
    if (!suggestedPrompt) return
    updateDraft(suggestedPrompt)
    globalThis.requestAnimationFrame?.(() => composerInputRef.current?.focus())
  }, [suggestedPrompt, suggestedPromptKey])

  useEffect(() => {
    if (isEmpty) {
      setLandingBackdropPhase('visible')
      return
    }
    setLandingBackdropPhase((current) => current === 'hidden' ? 'hidden' : 'leaving')
    const timeout = window.setTimeout(() => setLandingBackdropPhase('hidden'), 680)
    return () => window.clearTimeout(timeout)
  }, [isEmpty])

  function updateDraft(value: string) {
    setDraft(value)
    persistDraft(storageScope.current, value)
  }

  async function revealFirstStreamingTurn(turn: StreamingTurn, isCurrent: () => boolean) {
    const transitionDocument = document as Document & {
      startViewTransition?: (update: () => void) => { ready: Promise<void> }
    }
    const reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const homeBot = document.querySelector(
      '.research-agent-conversation.is-empty .research-agent-page__empty-copy [data-research-agent-bot]',
    )
    if (!homeBot || reducedMotion || !transitionDocument.startViewTransition) {
      if (isCurrent()) setStreamingTurn(turn)
      return
    }

    let updated = false
    try {
      const transition = transitionDocument.startViewTransition(() => {
        if (!isCurrent()) return
        updated = true
        flushSync(() => setStreamingTurn(turn))
      })
      await transition.ready
    } catch {
      if (!updated && isCurrent()) setStreamingTurn(turn)
    }
  }

  const rememberKnowledgeRelease = useCallback((conversationId: string, releaseId: string) => {
    if (!conversationId || !releaseId) return
    setKnowledgeReleaseByConversationId((current) => {
      const next = { ...current, [conversationId]: releaseId }
      persistStringMap(userId, KNOWLEDGE_RELEASE_STORAGE_KEY, next)
      return next
    })
  }, [userId])

  const rememberRuntimeMode = useCallback((conversationId: string, mode: AgentRuntimeMode) => {
    if (!conversationId) return
    setRuntimeModeByConversationId((current) => {
      const next = { ...current, [conversationId]: mode }
      persistStringMap(userId, AGENT_RUNTIME_STORAGE_KEY, next)
      return next
    })
  }, [userId])

  function retainUnfinishedTurn(attempt: PendingTurnAttempt, turn: StreamingTurn) {
    if (!attempt.runId || !attempt.conversationId || !attempt.request) return
    const saved: AgentRunRecovery = {
      run_id: attempt.runId,
      idempotency_key: attempt.idempotencyKey,
      status: turn.failure || turn.creditsDepleted ? 'failed' : 'interrupted',
      request: attempt.request,
      partial_answer: turn.answer,
      tool_summary: turn.toolSteps.map((step) => ({
        tool: step.tool,
        phase: step.status === 'completed' ? 'finished' : step.status === 'failed' ? 'failed' : 'started',
        call_id: step.id,
        input: objectRecord(step.input),
        output: step.output,
        detail: step.detail,
      })),
      updated_at: new Date().toISOString(),
      cancel_requested: true,
      credits_depleted: turn.creditsDepleted,
    }
    setActiveConversation((current) => {
      const conversation = current ?? {
        conversation_id: attempt.conversationId!, title: attempt.question,
        task_id: attempt.request?.task_id ?? null,
        created_at: new Date(turn.startedAt).toISOString(), updated_at: saved.updated_at,
        turn_count: 0, turns: [],
      }
      return { ...conversation, unfinished_runs: [...(conversation.unfinished_runs ?? []).filter((run) => run.run_id !== saved.run_id), saved] }
    })
  }

  function recoveryAttempt(run: AgentRunRecovery): PendingTurnAttempt {
    return {
      question: run.request.message,
      idempotencyKey: run.idempotency_key,
      conversationId: run.request.conversation_id ?? null,
      runId: run.run_id,
      materialIds: run.request.material_ids ?? [],
      request: run.request,
    }
  }

  const recoveryTurn = useCallback((run: AgentRunRecovery): StreamingTurn => {
    const traces = (run.tool_summary ?? []).filter((item) => typeof item.tool === 'string' && typeof item.phase === 'string') as AgentToolTrace[]
    return {
      runId: run.run_id,
      question: run.request.message,
      answer: run.partial_answer,
      citations: [],
      toolSteps: run.status === 'running' ? persistedToolSteps(traces) : interruptedSteps(persistedToolSteps(traces), locale),
      canvasPatches: [],
      startedAt: Date.parse(run.updated_at) || Date.now(),
      interrupted: run.status !== 'running' && !run.status.startsWith('awaiting_'),
      creditsDepleted: run.credits_depleted,
      failure: run.status === 'failed' && !run.credits_depleted ? text(...agentOperationCopy.recoveryUnfinished) : undefined,
    }
  }, [locale, text])

  const restoreRecovery = useCallback((run: AgentRunRecovery) => {
    const attempt = recoveryAttempt(run)
    const turn = recoveryTurn(run)
    failedTurnAttempt.current = attempt
    activeTurnAttempt.current = run.status === 'running' || run.status.startsWith('awaiting_') ? attempt : null
    stream.restoreRun(run.status === 'running' ? run.run_id : null)
    pendingToolSteps.current = turn.toolSteps
    setStreamingTurn(turn)
    setComposerMode(run.request.mode === 'deep_research' ? 'deep-research' : 'standard')
    persistPendingTurnAttempt(storageScope.current, attempt)
    persistInterruptedTurn(storageScope.current, { ...turn, interrupted: true })
    const waiting = (run.tool_summary ?? []).find((item) => 'kind' in item && item.kind === 'deep_research_pending') as Record<string, unknown> | undefined
    if (run.status.startsWith('awaiting_') && waiting) {
      setDeepResearchMockStage(run.status === 'awaiting_clarification' ? 'clarifying' : 'planning')
      setDeepResearchMockQuestion(String(waiting.question ?? waiting.title ?? run.request.message))
      const options = waiting.options ?? waiting.steps
      setDeepResearchMockOptions(Array.isArray(options) ? options.filter((item): item is string => typeof item === 'string') : [])
      deepResearchLifecycleStarted.current = true
    }
    setStatus(run.status === 'running' ? 'thinking' : 'idle')
  }, [recoveryTurn, setComposerMode, setDeepResearchMockOptions, setDeepResearchMockQuestion, setDeepResearchMockStage, setStatus, setStreamingTurn, stream])

  function resumeRecovery(run: AgentRunRecovery) {
    if (isBusy) return
    failedTurnAttempt.current = recoveryAttempt(run)
    void submitQuestion(run.request.message, run.idempotency_key)
  }

  const loadConversation = useCallback(async (conversationId: string) => {
    if (activeTurnAttempt.current?.conversationId === conversationId && stream.connected) return
    if (loadedConversationId.current === conversationId && activeConversation?.conversation_id === conversationId) return
    conversationLoadAbortController.current?.abort()
    const controller = new AbortController()
    conversationLoadAbortController.current = controller
    const requestGeneration = conversationLoadGeneration.current + 1
    conversationLoadGeneration.current = requestGeneration
    setError(null)
    setStatus('loading')
    try {
      const conversation = await getAgentConversation(conversationId, controller.signal)
      if (controller.signal.aborted || requestGeneration !== conversationLoadGeneration.current) return
      const persistedReleaseId = [...conversation.turns]
        .reverse()
        .map((turn) => turn.knowledge_release_id?.trim() || null)
        .find((releaseId): releaseId is string => Boolean(releaseId)) || null
      const releaseId = knowledgeReleaseByConversationId[conversationId]
        || (conversationId === requestedConversationId ? requestedKnowledgeReleaseId : null)
        || persistedReleaseId
      setActiveConversation(conversation)
      if (conversation.unfinished_runs) {
        const unfinished = conversation.unfinished_runs
        const selected = unfinished.find((run) => run.status === 'running' || run.status.startsWith('awaiting_'))
          ?? unfinished.find((run) => run.run_id === failedTurnAttempt.current?.runId)
          ?? unfinished.at(-1)
        if (selected) restoreRecovery(selected)
        else {
          setStreamingTurn(null)
          failedTurnAttempt.current = null
          persistPendingTurnAttempt(storageScope.current, null)
          persistInterruptedTurn(storageScope.current, null)
        }
      }
      onConversationChange?.(conversation)
      setRuntimeMode(runtimeModeByConversationId[conversationId] ?? null)
      loadedConversationId.current = conversationId
      pendingConversationId.current = conversationId
      if (releaseId) rememberKnowledgeRelease(conversationId, releaseId)
      if (!embedded) {
        setSearchParams((current) => {
          const next = new URLSearchParams(current)
          next.set('conversation_id', conversationId)
          if (releaseId) next.set('knowledge_release_id', releaseId)
          else next.delete('knowledge_release_id')
          return next
        }, { replace: true })
      }
    } catch (cause: unknown) {
      if (controller.signal.aborted || requestGeneration !== conversationLoadGeneration.current) return
      if ((cause as { name?: string } | null)?.name !== 'AbortError') {
        setError(text(...agentOperationCopy.conversationUnavailable))
      }
    } finally {
      if (!controller.signal.aborted && requestGeneration === conversationLoadGeneration.current) setStatus((current) => current === 'loading' ? 'idle' : current)
      if (conversationLoadAbortController.current === controller) conversationLoadAbortController.current = null
    }
  }, [activeConversation?.conversation_id, embedded, knowledgeReleaseByConversationId, onConversationChange, rememberKnowledgeRelease, requestedConversationId, requestedKnowledgeReleaseId, restoreRecovery, runtimeModeByConversationId, setSearchParams, setStreamingTurn, stream, text])

  useEffect(() => {
    if (!showConversationManagement) {
      setHistoryLoading(false)
      return undefined
    }
    const controller = new AbortController()
    listAgentConversations(controller.signal)
      .then((items) => setConversations(items))
      .catch((cause: unknown) => {
        if ((cause as { name?: string } | null)?.name !== 'AbortError' && !controller.signal.aborted) {
          setError(text(...agentOperationCopy.historyUnavailable))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setHistoryLoading(false)
      })
    return () => controller.abort()
  }, [showConversationManagement, text, userId])

  useEffect(() => {
    if (requestedConversationId) void loadConversation(requestedConversationId)
    else {
      conversationLoadAbortController.current?.abort()
      conversationLoadGeneration.current += 1
      setStatus((current) => current === 'loading' ? 'idle' : current)
    }
  }, [loadConversation, requestedConversationId])

  useEffect(() => {
    const endpoint = transcriptEndRef.current
    if (endpoint && typeof endpoint.scrollIntoView === 'function') {
      // Read the current preference when following content, not on preference-only changes.
      endpoint.scrollIntoView({ behavior: prefersReducedMotion() ? 'instant' : 'smooth', block: 'nearest' })
    }
  }, [streamingTurn?.answer, streamingTurn?.toolSteps.length, turns.length])

  const leaveConversation = useRef<() => void>(() => undefined)
  leaveConversation.current = () => {
    researchEntryAbortController.current?.abort()
    const attempt = activeTurnAttempt.current ?? failedTurnAttempt.current
    if (attempt && streamingTurnRef.current) {
      const saved = { ...streamingTurnRef.current, interrupted: true, toolSteps: interruptedSteps(pendingToolSteps.current, locale) }
      persistPendingTurnAttempt(storageScope.current, attempt)
      persistInterruptedTurn(storageScope.current, saved)
    }
    stream.leave()
    conversationLoadGeneration.current += 1
    conversationLoadAbortController.current?.abort()
  }

  useEffect(() => {
    const onPageHide = () => {
      leaveConversation.current()
      failedTurnAttempt.current = activeTurnAttempt.current ?? failedTurnAttempt.current
      activeTurnAttempt.current = null
      setStreamingTurn(readInterruptedTurn(storageScope.current))
      resetDeepResearchMock()
      setStatus('idle')
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      leaveConversation.current()
    }
  }, [setStreamingTurn])

  useLayoutEffect(() => {
    if (storageScope.current === requestedScope) return
    leaveConversation.current()
    storageScope.current = requestedScope
    const pending = readPendingTurnAttempt(requestedScope)
    failedTurnAttempt.current = pending
    activeTurnAttempt.current = null
    pendingConversationId.current = requestedConversationId
    loadedConversationId.current = null
    setActiveConversation(null)
    setStreamingTurn(readInterruptedTurn(requestedScope))
    setDraft(readStoredDraft(requestedScope))
    setStatus('idle')
    setError(null)
    clearAttachedMaterials()
    setToolStepsByTurnId({})
    setRuntimeMode(null)
    setKnowledgeReleaseByConversationId(readStringMap(userId, KNOWLEDGE_RELEASE_STORAGE_KEY))
    setRuntimeModeByConversationId(readStoredRuntimeModes(userId))
    pendingToolSteps.current = []
    resetDeepResearchMock()
    setComposerMode(pending?.request?.mode === 'deep_research' ? 'deep-research' : 'standard')
  }, [requestedScope, requestedConversationId, setStreamingTurn, userId, clearAttachedMaterials])

  function cancelActiveStream() {
    leaveConversation.current()
    researchEntryAbortController.current = null
    setResearchEntryBusy(false)
    pendingToolSteps.current = []
    failedTurnAttempt.current = null
    activeTurnAttempt.current = null
    setStreamingTurn(null)
  }

  function prepareConversationSwitch() {
    resetAttachments()
    cancelActiveStream()
    resetDeepResearchMock()
    conversationLoadAbortController.current?.abort()
    conversationLoadGeneration.current += 1
    loadedConversationId.current = null
    pendingConversationId.current = null
    setActiveConversation(null)
    setRuntimeMode(null)
    setToolStepsByTurnId({})
    setSelectedCitationContext(null)
    setSelectedActivityId(null)
    setContextOpen(false)
    setContextTab('agent')
    researchPanelDismissed.current = false
    closeMaterials()
    setMaterialLocatorTarget(null)
  }

  function openConversation(summary: AgentConversationSummary) {
    if (location.pathname !== '/research/new' && embedded) {
      const next = new URLSearchParams({ conversation_id: summary.conversation_id })
      if (summary.task_id) next.set('task_id', summary.task_id)
      navigate(`/research/new?${next}`)
      return
    }
    prepareConversationSwitch()
    setHistoryOpen(false)
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.set('conversation_id', summary.conversation_id)
      if (summary.task_id) next.set('task_id', summary.task_id)
      else next.delete('task_id')
      next.delete('knowledge_release_id')
      return next
    }, { replace: true })
  }

  async function renameSavedConversation(
    summary: AgentConversationSummary,
    title: string,
  ) {
    const updated = await renameAgentConversation(summary.conversation_id, title)
    setConversations((current) => current.map((conversation) => (
      conversation.conversation_id === updated.conversation_id ? updated : conversation
    )))
    setActiveConversation((current) => current?.conversation_id === updated.conversation_id
      ? { ...current, title: updated.title, updated_at: updated.updated_at }
      : current)
  }

  async function deleteSavedConversation(summary: AgentConversationSummary) {
    await deleteAgentConversation(summary.conversation_id)
    setConversations((current) => current.filter((conversation) => (
      conversation.conversation_id !== summary.conversation_id
    )))
    if (
      activeConversation?.conversation_id === summary.conversation_id
      || requestedConversationId === summary.conversation_id
    ) {
      newConversation()
    }
  }

  async function deleteSavedProject(projectId: string) {
    if (taskId === projectId && (isBusy || materialUploading)) throw new Error(text(...agentOperationCopy.projectDeleteBusy))
    await deleteResearchProject(projectId)
    setProjects((current) => current.filter((project) => project.task_id !== projectId))
    setConversations((current) => current.map((conversation) => conversation.task_id === projectId
      ? { ...conversation, task_id: null } : conversation))
    setActiveConversation((current) => current?.task_id === projectId ? { ...current, task_id: null } : current)
    if (taskId === projectId) {
      clearAttachedMaterials()
      if (embedded) {
        navigate(requestedConversationId ? `/agent?conversation_id=${encodeURIComponent(requestedConversationId)}` : '/agent')
      } else {
        setSearchParams((current) => {
          const next = new URLSearchParams(current)
          next.delete('task_id')
          return next
        }, { replace: true })
      }
    }
  }

  function newConversation(projectId?: string) {
    if (location.pathname !== '/research/new' && embedded) {
      navigate(projectId ? `/research/new?task_id=${encodeURIComponent(projectId)}` : '/research/new')
      return
    }
    prepareConversationSwitch()
    storageScope.current = conversationStorageScope(userId, null, projectId || null, storageWorkspace)
    updateDraft('')
    setError(null)
    setStatus('idle')
    setHistoryOpen(false)
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.delete('conversation_id')
      next.delete('knowledge_release_id')
      if (projectId) next.set('task_id', projectId)
      else next.delete('task_id')
      return next
    }, { replace: true })
    globalThis.requestAnimationFrame?.(() => composerInputRef.current?.focus())
  }

  function switchComposerProject(projectId: string) {
    const pendingDraft = !activeConversation?.turn_count ? draft : ''
    newConversation(projectId || undefined)
    storageScope.current = conversationStorageScope(userId, null, projectId || null, storageWorkspace)
    if (pendingDraft) updateDraft(pendingDraft)
  }

  async function continueResearch() {
    const conversation = activeConversation
    if (!conversation || isBusy || materialUploading || attachedMaterials.some((material) => material.status !== 'ready') || researchEntryAbortController.current) return
    const controller = new AbortController()
    researchEntryAbortController.current = controller
    setResearchEntryBusy(true)
    setError(null)
    try {
      let journey = await getResearchStartJourney(conversation.conversation_id, controller.signal)
      if (controller.signal.aborted) return
      let completed = conversation
      if (!journey.proposal && !journey.phenomenonConfirmed) {
        // 两个入口都走普通 Agent 的同一工具，深入研究仅在已有对话中多一份调研参照。
        const hasResearchReference = conversation.turns.some((turn) => deepResearchRecord(turn))
        const prompt = '请基于这段对话整理待确认的研究起点，包括现象、研究意图与情境，等待我确认。不要重新运行深入研究，不要替我确认或开展理论匹配。'
          + (hasResearchReference ? '前面已完成的调研报告及其引用是参考资料，请沿用已有成果和来源，不要从零追问，也不要把初步结论当作我已确认的研究判断。' : '')
        setComposerMode('standard')
        const retryKey = failedTurnAttempt.current?.question === prompt ? failedTurnAttempt.current.idempotencyKey : undefined
        const result = await submitQuestion(prompt, retryKey, undefined, true)
        if (!result || controller.signal.aborted) return
        completed = result
        journey = await getResearchStartJourney(conversation.conversation_id, controller.signal)
      }
      if (controller.signal.aborted) return
      if (!journey.proposal && !journey.phenomenonConfirmed) {
        setError('尚未形成待确认的研究起点，请根据 Agent 的回复补充信息后再继续。')
        return
      }
      const releaseId = journey.knowledgeReleaseId || completed.turns.at(-1)?.knowledge_release_id
        || knowledgeReleaseByConversationId[conversation.conversation_id] || requestedKnowledgeReleaseId
      const query = new URLSearchParams({ conversation_id: conversation.conversation_id })
      if (releaseId) query.set('knowledge_release_id', releaseId)
      if (journey.taskId) query.set('task_id', journey.taskId)
      navigate(`/research/new?${query.toString()}`)
    } catch (cause: unknown) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '研究起点暂时无法恢复，请重试。')
    } finally {
      if (researchEntryAbortController.current === controller) {
        researchEntryAbortController.current = null
        setResearchEntryBusy(false)
      }
    }
  }

  function applyStreamingTurn(action: StreamingTurnAction) {
    setStreamingTurn((current) => reduceStreamingTurn(current, action))
  }

  async function submitQuestion(rawQuestion: string, retryIdempotencyKey?: string, deepAction?: { action: 'clarify' | 'confirm' | 'skip'; selection?: string }, researchEntry = false): Promise<AgentConversation | null> {
    const question = retryIdempotencyKey || deepAction || researchEntry ? rawQuestion.trim() : composeResearchDiscussion(rawQuestion.trim(), discussion)
    if (!rawQuestion.trim()) return null
    if (question.length > MAX_AGENT_MESSAGE_LENGTH) {
      setError('讨论内容过长，请缩短问题或重新选择较短的段落。')
      return null
    }
    if (!question || isBusy || stream.connected || (!researchEntry && researchEntryAbortController.current)) return null
    const turnMode = researchEntry ? 'standard' : (failedTurnAttempt.current?.idempotencyKey === retryIdempotencyKey && failedTurnAttempt.current?.request ? failedTurnAttempt.current.request.mode === 'deep_research' ? 'deep-research' : 'standard' : composerMode)
    let resultConversation: AgentConversation | null = null
    const idempotencyKey = retryIdempotencyKey
      ?? globalThis.crypto?.randomUUID?.()
      ?? `agent-${Date.now()}`
    const resumableAttempt = failedTurnAttempt.current?.idempotencyKey === idempotencyKey
      ? failedTurnAttempt.current
      : activeTurnAttempt.current?.idempotencyKey === idempotencyKey
        ? activeTurnAttempt.current
        : null
    const attempt: PendingTurnAttempt = {
      question,
      idempotencyKey,
      conversationId: activeConversation?.conversation_id ?? pendingConversationId.current,
      runId: resumableAttempt?.runId ?? null,
      materialIds: resumableAttempt?.materialIds ?? attachedMaterials.map((item) => item.materialId),
      request: resumableAttempt?.request,
    }
    const previousAttempt = failedTurnAttempt.current ?? activeTurnAttempt.current
    const previousTurn = streamingTurnRef.current
    if (previousAttempt && previousAttempt.idempotencyKey !== idempotencyKey && previousTurn && (previousTurn.interrupted || previousTurn.failure)) {
      retainUnfinishedTurn(previousAttempt, previousTurn)
    }
    activeTurnAttempt.current = attempt
    failedTurnAttempt.current = null
    persistInterruptedTurn(storageScope.current, null)
    persistPendingTurnAttempt(storageScope.current, attempt)
    updateDraft('')
    setError(null)
    setStatus('thinking')
    pendingToolSteps.current = []
    redactedStreamingMaterialIds.current.clear()
    const firstStreamingTurn: StreamingTurn = { runId: attempt.runId, question, answer: '', citations: [], toolSteps: [], canvasPatches: [], startedAt: Date.now() }
    const connection = stream.begin()
    if (isEmpty) await revealFirstStreamingTurn(firstStreamingTurn, connection.isCurrent)
    else setStreamingTurn(firstStreamingTurn)
    if (!connection.isCurrent()) return null

    const request: AgentTurnRequest = attempt.request ? { ...attempt.request, conversation_id: attempt.conversationId } : {
          conversation_id: activeConversation?.conversation_id ?? pendingConversationId.current,
          message: question,
          mode: turnMode === 'deep-research' ? 'deep_research' : 'standard',
          workspace,
          web_search: webSearchEnabled,
          task_id: workspace === 'research' ? taskId : null,
          document_id: workspace === 'research' ? documentId : null,
          section_id: workspace === 'research' ? (discussion && 'sectionId' in discussion ? discussion.sectionId : sectionId) : null,
          document_version: workspace === 'research' ? documentVersion : null,
          theory_plan_id: workspace === 'research' ? theoryPlanId : null,
          material_ids: attempt.materialIds,
          reference_knowledge_base_id: activeConversation ? activeConversation.reference_knowledge_base_id ?? null : embedded ? boundReferenceKnowledgeBaseId : searchParams.get('reference_knowledge_base_id'),
          deep_research_run_id: deepAction ? (activeTurnAttempt.current?.runId ?? null) : null,
          deep_research_action: deepAction?.action ?? null,
          deep_research_selection: deepAction?.selection ?? null,
    }
    if (deepAction) {
      request.deep_research_run_id = attempt.runId ?? null
      request.deep_research_action = deepAction.action
      request.deep_research_selection = deepAction.selection ?? null
    }
    attempt.request = request
    persistPendingTurnAttempt(storageScope.current, attempt)
    await connection.connect({ ...request, idempotencyKey }, (event) => {
      if (event.type === 'turn_started') {
        pendingConversationId.current = event.conversation_id
        const startedAttempt = {
          ...attempt,
          conversationId: event.conversation_id,
          runId: event.run_id,
        }
        startedAttempt.request = { ...request, conversation_id: event.conversation_id }
        activeTurnAttempt.current = startedAttempt
        const nextScope = conversationStorageScope(userId, event.conversation_id, taskId, embedded && boundReferenceKnowledgeBaseId ? storageWorkspace : workspace)
        if (storageScope.current !== nextScope) {
          persistPendingTurnAttempt(storageScope.current, null)
          persistInterruptedTurn(storageScope.current, null)
          persistDraft(storageScope.current, '')
          storageScope.current = nextScope
        }
        applyStreamingTurn(event)
        persistPendingTurnAttempt(storageScope.current, startedAttempt)
        setConversations((current) => current.some((item) => item.conversation_id === event.conversation_id) ? current : [{
          conversation_id: event.conversation_id, task_id: taskId,
          title: question.slice(0, 100), updated_at: new Date().toISOString(), turn_count: 0,
        }, ...current])
        if (!embedded) setSearchParams((current) => {
          const next = new URLSearchParams(current)
          next.set('conversation_id', event.conversation_id)
          return next
        }, { replace: true })
        else onConversationStarted?.({ conversation_id: event.conversation_id, task_id: taskId })
        if (event.runtime_mode) {
          setRuntimeMode(event.runtime_mode)
          rememberRuntimeMode(event.conversation_id, event.runtime_mode)
        }
        if (event.replayed) {
          pendingToolSteps.current = []
          applyStreamingTurn({ type: 'turn_replayed' })
        }
        if (!stream.pausing) setStatus('thinking')
      } else if (event.type === 'agent_status') {
        if (!stream.pausing) setStatus(event.status === 'answering' ? 'answering' : 'thinking')
      } else if (event.type === 'research_ask') {
        deepResearchLifecycleStarted.current = true
        setDeepResearchMockQuestion(event.question)
        setDeepResearchMockOptions(event.options)
        setDeepResearchMockStep(0)
        setDeepResearchMockStage('clarifying')
      } else if (event.type === 'research_plan') {
        deepResearchLifecycleStarted.current = true
        setDeepResearchMockQuestion(event.title)
        setDeepResearchMockOptions(event.steps)
        setDeepResearchMockStep(0)
        setDeepResearchMockStage('planning')
      } else if (event.type === 'research_step') {
        deepResearchLifecycleStarted.current = true
        setDeepResearchMockStage('researching')
        setDeepResearchMockStep(Math.min(Math.max(0, DEEP_RESEARCH_MOCK_STEPS.indexOf(event.step)), DEEP_RESEARCH_MOCK_STEPS.length - 1))
      } else if (event.type === 'research_result') {
        deepResearchLifecycleStarted.current = true
        setDeepResearchResult({ summary: event.summary, knowledgeCount: event.knowledge_count, webCount: event.web_count })
        settleDeepResearchElapsed()
        setDeepResearchMockStage('completed')
      } else if (event.type === 'tool_started' || event.type === 'tool_finished' || event.type === 'tool_failed') {
        const next = reduceToolSteps(pendingToolSteps.current, event)
        pendingToolSteps.current = next
        if (turnMode === 'deep-research' && event.type === 'tool_started') {
          if (deepResearchStartedAt.current === null) deepResearchStartedAt.current = Date.now()
          setDeepResearchMockStage('researching')
          setDeepResearchMockStep(researchStepForTools(next))
        }
        if (!stream.pausing) setStatus(event.type === 'tool_started' ? 'retrieving' : 'thinking')
        applyStreamingTurn({ type: 'tool_steps_updated', toolSteps: next, captureProgress: event.type === 'tool_started' })
      } else if (event.type === 'assistant_delta') {
        if (!stream.pausing) setStatus('answering')
        if (!redactedStreamingMaterialIds.current.size) {
          applyStreamingTurn(event)
        }
      } else if (event.type === 'citation_added') {
        const materialId = materialCitationFields(event.citation).materialId
        const citation = materialId && locallyDeletedMaterialIds.current.has(materialId)
          ? tombstoneMaterialCitation(event.citation, materialId)
          : event.citation
        if (materialId && citation.deleted) redactedStreamingMaterialIds.current.add(materialId)
        applyStreamingTurn({ type: 'citation_added', citation })
      } else if (event.type === 'research_waiting') {
        deepResearchLifecycleStarted.current = true
        const waitingAttempt = { ...(activeTurnAttempt.current ?? attempt), runId: event.run_id }
        activeTurnAttempt.current = waitingAttempt
        persistPendingTurnAttempt(storageScope.current, waitingAttempt)
        setDeepResearchMockQuestion(event.question ?? event.title ?? question)
        setDeepResearchMockOptions(event.options ?? event.steps ?? [])
        setDeepResearchMockStep(0)
        setDeepResearchMockStage(event.state === 'awaiting_clarification' ? 'clarifying' : 'planning')
        // Keep the question card in the transcript while waiting for the
        // user's answer; it is part of the conversation history.
        setStatus('idle')
      } else if (event.type === 'canvas_patch') {
        applyStreamingTurn(event)
      } else if (event.type === 'turn_completed') {
        if (turnMode === 'deep-research' && deepResearchLifecycleStarted.current) {
          settleDeepResearchElapsed()
          setDeepResearchMockStage('completed')
        }
        else if (turnMode === 'deep-research') resetDeepResearchMock()
        failedTurnAttempt.current = null
        activeTurnAttempt.current = null
        persistPendingTurnAttempt(storageScope.current, null)
        persistInterruptedTurn(storageScope.current, null)
        persistDraft(storageScope.current, '')
        const localToolSteps = pendingToolSteps.current
        const completedConversation = [...locallyDeletedMaterialIds.current].reduce(
          (conversation, materialId) => tombstoneConversationMaterial(conversation, materialId),
          attachLocalToolSteps(event.conversation, localToolSteps),
        )
        resultConversation = completedConversation
        const completedTurn = completedConversation.turns.at(-1)
        const releaseId = event.knowledge_release_id.trim()
        if (releaseId) rememberKnowledgeRelease(completedConversation.conversation_id, releaseId)
        if (completedTurn && localToolSteps.length) {
          setToolStepsByTurnId((current) => ({ ...current, [completedTurn.turn_id]: localToolSteps }))
        }
        pendingToolSteps.current = []
        redactedStreamingMaterialIds.current.clear()
        setActiveConversation(completedConversation)
        onConversationChange?.(completedConversation)
        loadedConversationId.current = completedConversation.conversation_id
        pendingConversationId.current = completedConversation.conversation_id
        setConversations((current) => [
          {
            task_id: completedConversation.task_id ?? null,
            conversation_id: completedConversation.conversation_id,
            title: completedConversation.title,
            updated_at: completedConversation.updated_at,
            turn_count: completedConversation.turn_count,
          },
          ...current.filter((item) => item.conversation_id !== completedConversation.conversation_id),
        ])
        applyStreamingTurn({ type: 'turn_completed' })
        clearAttachedMaterials()
        setStatus('idle')
        if (!embedded) {
          setSearchParams((current) => {
            const next = new URLSearchParams(current)
            next.set('conversation_id', completedConversation.conversation_id)
            if (releaseId) next.set('knowledge_release_id', releaseId)
            else next.delete('knowledge_release_id')
            return next
          }, { replace: true })
        }
        onTurnCompleted?.()
      } else if (event.type === 'turn_interrupted') {
        settleInterruptedTurn()
      } else if (event.type === 'turn_failed') {
        const failedAttempt = { ...(activeTurnAttempt.current ?? attempt) }
        failedTurnAttempt.current = failedAttempt
        activeTurnAttempt.current = null
        persistPendingTurnAttempt(storageScope.current, failedAttempt)
        updateDraft(question)
        const creditsDepleted = event.code === 'credits_depleted'
        const failure = creditsDepleted
          ? undefined
          : localizedTurnFailure(event.code, event.message, locale)
        setStreamingTurn((current) => {
          const failed = reduceStreamingTurn(current, { type: 'turn_failed', failure, creditsDepleted })
          if (failed) persistInterruptedTurn(storageScope.current, failed)
          return failed
        })
        setStatus('error')
      }
    }, (cause) => {
      const causeMessage = cause instanceof Error ? cause.message : ''
      const message = locale === 'en-US'
        ? (causeMessage.includes('完成前中断')
            ? 'The connection ended before the answer completed. Retry this turn; no answer has been fabricated.'
            : 'The Agent is unavailable. Check the model service and retry; no answer has been fabricated.')
        : causeMessage.includes('完成前中断')
          ? '连接在回答完成前中断。请重试，这一轮不会伪造回答。'
          : causeMessage && causeMessage !== 'Agent 暂时无法连接'
            ? causeMessage
            : 'Agent 暂时无法连接。请检查模型服务后重试，这一轮不会伪造回答。'
      const failedAttempt = { ...(activeTurnAttempt.current ?? attempt) }
      failedTurnAttempt.current = failedAttempt
      activeTurnAttempt.current = null
      persistPendingTurnAttempt(storageScope.current, failedAttempt)
      updateDraft(question)
      setStreamingTurn((current) => {
        const failed = reduceStreamingTurn(current, { type: 'transport_failed', failure: message })
        if (failed) persistInterruptedTurn(storageScope.current, { ...failed, interrupted: true })
        return failed
      })
      setError(message)
      setStatus('error')
    })
    return connection.isCurrent() ? resultConversation : null
  }

  useEffect(() => {
    if (deepResearchMockStage !== 'researching' || deepResearchStartedAt.current === null) return undefined
    const updateElapsed = () => setDeepResearchElapsedSeconds(Math.max(0, Math.floor((Date.now() - (deepResearchStartedAt.current ?? Date.now())) / 1000)))
    updateElapsed()
    const timer = window.setInterval(updateElapsed, 1000)
    return () => window.clearInterval(timer)
  }, [deepResearchMockStage])

  function submitDraft(trustedHumanActivation: boolean) {
    // Enter and the form submit through the same readiness check as the button.
    if (!canSubmit) return
    const normalized = draft.trim()
    if (theoryConfirmation.intercept(normalized, trustedHumanActivation && !stream.connected
      && !researchEntryAbortController.current && !streamingTurnRef.current, {
      blocked: setError,
      accepted: (appliedTheoryPlanId) => {
        setError(null)
        updateDraft('')
        if (appliedTheoryPlanId) onTheoryPlanApplied?.()
      },
    })) return
    const attempt = failedTurnAttempt.current
    void submitQuestion(normalized, attempt?.question === normalized ? attempt.idempotencyKey : undefined)
  }

  // 计时器一秒一跳，收尾时按真实起止时间再算一次，卡片上不会出现少一秒的用时。
  function settleDeepResearchElapsed() {
    const startedAt = deepResearchStartedAt.current
    if (startedAt === null) return
    setDeepResearchElapsedSeconds(Math.max(1, Math.round((Date.now() - startedAt) / 1000)))
  }

  async function exportResearchReport(kind: 'docx' | 'pdf') {
    const conversation = activeConversation
    if (!conversation || reportExportState !== 'idle') return
    setReportExportState(kind)
    try {
      const report = buildResearchReport({
        conversation,
        elapsedSeconds: deepResearchElapsedSeconds,
        fallbackTitle: deepResearchMockQuestion,
      })
      if (kind === 'pdf') {
        openResearchReportPrintWindow(report)
        return
      }
      const blob = await createResearchReportDocx(report)
      const url = URL.createObjectURL(blob)
      const anchor = globalThis.document.createElement('a')
      anchor.href = url
      anchor.download = researchReportDocxFilename(report)
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : '导出研究报告失败，请重试。')
    } finally {
      setReportExportState('idle')
    }
  }

  function resetDeepResearchMock() {
    setDeepResearchMockStage('idle')
    setDeepResearchMockQuestion('')
    setDeepResearchMockOptions([])
    setDeepResearchMockStep(0)
    setDeepResearchResult({})
    setDeepResearchElapsedSeconds(0)
    deepResearchStartedAt.current = null
    deepResearchLifecycleStarted.current = false
  }

  function continueDeepResearch(action: 'clarify' | 'confirm' | 'skip', selection?: string) {
    const attempt = activeTurnAttempt.current
    if (!attempt?.runId) return
    if (action === 'confirm') {
      deepResearchLifecycleStarted.current = true
      deepResearchStartedAt.current = Date.now()
      setDeepResearchElapsedSeconds(0)
      setDeepResearchMockStage('researching')
      setDeepResearchMockStep(0)
    }
    void submitQuestion(attempt.question, attempt.idempotencyKey, { action, selection })
  }

  function retryFailedTurn(question: string) {
    const attempt = failedTurnAttempt.current
    void submitQuestion(question, attempt?.question === question ? attempt.idempotencyKey : undefined)
  }

  function settleInterruptedTurn({ resumable = true }: { resumable?: boolean } = {}) {
    const attempt = activeTurnAttempt.current
    if (attempt && resumable) {
      failedTurnAttempt.current = attempt
      activeTurnAttempt.current = null
      persistPendingTurnAttempt(storageScope.current, attempt)
      updateDraft(attempt.question)
    } else if (attempt) {
      failedTurnAttempt.current = null
      activeTurnAttempt.current = null
      persistPendingTurnAttempt(storageScope.current, null)
      updateDraft(attempt.question)
    }
    const next = interruptedSteps(pendingToolSteps.current, locale)
    pendingToolSteps.current = next
    setStreamingTurn((current) => {
      const interrupted = reduceStreamingTurn(current, { type: 'turn_interrupted', toolSteps: next })
      if (interrupted) persistInterruptedTurn(storageScope.current, interrupted)
      return interrupted
    })
    setStatus('idle')
  }

  function stopGeneration() {
    if (status === 'pausing') return
    return stream.pause(activeTurnAttempt.current?.runId ?? failedTurnAttempt.current?.runId, {
      onRequested: () => {
        setStatus('pausing')
        setError(null)
      },
      onCompleted: async (disconnect) => {
        if (pendingConversationId.current) {
          disconnect()
          activeTurnAttempt.current = null
          loadedConversationId.current = null
          await loadConversation(pendingConversationId.current)
        }
      },
      onFailure: (cause) => {
        setError(cause instanceof Error ? cause.message : text(...agentOperationCopy.pauseUnconfirmed))
        setStatus('pause-failed')
      },
      onInterrupted: () => {
        resetDeepResearchMock()
        settleInterruptedTurn()
      },
    })
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submitDraft(theoryConfirmation.consumeForm(event.nativeEvent as SubmitEvent))
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submitDraft(event.nativeEvent.isTrusted)
    }
  }

  function choosePrompt(question: string) {
    updateDraft(question)
    globalThis.requestAnimationFrame?.(() => composerInputRef.current?.focus())
  }

  const allToolSteps = useMemo(() => {
    const values = [
      ...turns.flatMap((turn) => toolStepsByTurnId[turn.turn_id] ?? persistedToolSteps(turn.tool_traces)),
      ...(streamingTurn?.toolSteps ?? []),
    ]
    return [...new Map(values.map((step) => [step.id, step])).values()]
  }, [streamingTurn?.toolSteps, toolStepsByTurnId, turns])
  const activities = useMemo(() => allToolSteps.map((step) => toActivity(step, locale)), [allToolSteps, locale])
  const citationContexts = useMemo(() => {
    const conversationReleaseId = activeConversation?.conversation_id
      ? knowledgeReleaseByConversationId[activeConversation.conversation_id] ?? null
      : null
    const values: SelectedCitationContext[] = turns.flatMap((turn) => turn.assistant.citations.map((citation) => ({
      citation,
      knowledgeReleaseId: turn.knowledge_release_id?.trim() || (embedded ? conversationReleaseId : null),
    })))
    values.push(...(streamingTurn?.citations ?? []).map((citation) => ({ citation, knowledgeReleaseId: null })))
    return [...new Map(values.map((context) => [context.citation.citation_id, context])).values()]
  }, [activeConversation?.conversation_id, embedded, knowledgeReleaseByConversationId, streamingTurn?.citations, turns])
  const citations = useMemo(() => citationContexts.map((context) => context.citation), [citationContexts])

  // 深入研究是这段对话的既成事实，重开时要连卡片带输入器模式一起回来；只认最后一轮，
  // 后面接了普通提问就不该再把研究完成卡片挂在末尾。
  useEffect(() => {
    if (streamingTurn) return
    const record = deepResearchRecord(turns.at(-1))
    if (!record) return
    deepResearchLifecycleStarted.current = true
    // 恢复历史报告只改变展示，研究画布仍使用共同的协作模式。
    if (workspace !== 'research' && !researchEntryAbortController.current) setComposerMode('deep-research')
    setDeepResearchMockStage('completed')
    setDeepResearchMockStep(DEEP_RESEARCH_MOCK_STEPS.length)
    setDeepResearchElapsedSeconds(record.elapsedSeconds)
    setDeepResearchResult((current) => ({
      ...current,
      knowledgeCount: record.knowledgeCount,
      webCount: record.webCount,
    }))
  }, [streamingTurn, turns, workspace])

  // 这一轮结束后 streamingTurn 已清空，卡片上"查看工具调用"要改从落库的这一轮里取。
  const lastTurnToolSteps = useMemo(() => {
    const lastTurn = turns.at(-1)
    if (!lastTurn) return []
    return toolStepsByTurnId[lastTurn.turn_id] ?? persistedToolSteps(lastTurn.tool_traces)
  }, [toolStepsByTurnId, turns])

  // 结论优先取深度研究事件带回的正文；普通轮次没有这个事件，就退回最后一轮回答。
  const deepResearchConclusion = useMemo(() => {
    const summary = deepResearchResult.summary ?? turns.at(-1)?.assistant.content ?? ''
    return summary ? conclusionDigest(summary) : ''
  }, [deepResearchResult.summary, turns])

  // research_result 只在确认计划的深度研究里发出，条数缺席时按整段对话的引用现算。
  const reportReferenceCounts = useMemo(() => {
    const references = collectReferences(citations)
    return {
      knowledge: references.filter((reference) => reference.group === 'knowledge').length,
      web: references.filter((reference) => reference.group === 'web').length,
    }
  }, [citations])
  const citationsForRail = useMemo(() => citations.map((citation) => citationToRail(citation, locale)), [citations, locale])
  const selectedCitation = selectedCitationContext?.citation ?? null
  const selectedCitationId = selectedCitation?.citation_id ?? null
  const selectedCitationReleaseId = selectedCitationContext?.knowledgeReleaseId ?? null
  const selectedMaterialCitation = materialCitationFields(selectedCitation)
  const selectedActivity = allToolSteps.find((activity) => activity.id === selectedActivityId)
  // 只有能并排显示的桌面宽度才自动展开；窄屏浮层须由用户打开，以免打断阅读。
  useEffect(() => {
    if (embedded || researchPanelDismissed.current) return
    if (window.matchMedia?.('(max-width: 1180px)').matches) return
    if (!citationsForRail.length && !activities.length) return
    setContextOpen(true)
  }, [activities.length, citationsForRail.length, embedded])

  useEffect(() => {
    if (contextOpen) {
      setRailMounted(true)
      return undefined
    }
    if (!railMounted) return undefined
    const timer = setTimeout(() => setRailMounted(false), RAIL_EXIT_MS)
    return () => clearTimeout(timer)
  }, [contextOpen, railMounted])

  function toggleResearchPanel() {
    if (contextOpen) {
      researchPanelDismissed.current = true
      setContextOpen(false)
      return
    }
    researchPanelDismissed.current = false
    setContextTab('sources')
    setContextOpen(true)
  }

  function closeResearchPanel() {
    researchPanelDismissed.current = true
    setContextOpen(false)
  }

  function backToResearchPanel() {
    setSelectedActivityId(null)
    setSelectedCitationContext(null)
    setContextTab('sources')
  }

  function openCitation(citation: AgentCitation, knowledgeReleaseId: string | null) {
    if (citation.source_kind === 'shared_material' && !citation.deleted && onOpenCourseCitation) { onOpenCourseCitation(citation); return }
    const conversationReleaseId = activeConversation?.conversation_id
      ? knowledgeReleaseByConversationId[activeConversation.conversation_id] ?? null
      : null
    setSelectedActivityId(null)
    setSelectedCitationContext({ citation, knowledgeReleaseId: knowledgeReleaseId?.trim() || (embedded ? conversationReleaseId : null) })
    setContextTab('sources')
    setContextOpen(true)
  }

  function handleMaterialDeleted(materialId: string) {
    locallyDeletedMaterialIds.current.add(materialId)
    if (streamingTurn?.citations.some((citation) => materialCitationFields(citation).materialId === materialId)) {
      redactedStreamingMaterialIds.current.add(materialId)
    }
    setActiveConversation((current) => current ? tombstoneConversationMaterial(current, materialId) : current)
    setStreamingTurn((current) => {
      if (!current) return current
      const citations = current.citations.map((citation) => tombstoneMaterialCitation(citation, materialId))
      if (!citations.some((citation, index) => citation !== current.citations[index])) return current
      const next = { ...current, answer: DELETED_MATERIAL_ANSWER, citations }
      if (next.interrupted) persistInterruptedTurn(storageScope.current, next)
      return next
    })
    setSelectedCitationContext((current) => current
      ? { ...current, citation: tombstoneMaterialCitation(current.citation, materialId) }
      : current)
  }

  function knowledgeEntryHref(citation: AgentCitation, releaseId: string | null) {
    if (!citation.knowledge_id || !releaseId) return null
    const conversationId = activeConversation?.conversation_id ?? ''
    const returnParams = new URLSearchParams({ conversation_id: conversationId, knowledge_release_id: releaseId })
    const query = new URLSearchParams({
      knowledge_release_id: releaseId,
      return_to: `${location.pathname}?${returnParams.toString()}`,
    })
    return `/knowledge/${encodeURIComponent(citation.knowledge_id)}?${query.toString()}`
  }

  function knowledgeGraphHref(citation: AgentCitation, releaseId: string | null) {
    if (!citation.knowledge_id || !releaseId) return null
    const query = new URLSearchParams({
      knowledge_release_id: releaseId,
      center: citation.knowledge_id,
      query: citation.label,
    })
    return `/knowledge/graph?${query.toString()}`
  }

  function webSourceHref(citation: AgentCitation) {
    if (citation.source_kind !== 'web' || !citation.source_id) return null
    try {
      const url = new URL(citation.source_id)
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
    } catch {
      return null
    }
  }

  const selectedKnowledgeEntryHref = selectedCitation
    ? knowledgeEntryHref(selectedCitation, selectedCitationReleaseId)
    : null
  const selectedKnowledgeGraphHref = selectedCitation
    ? knowledgeGraphHref(selectedCitation, selectedCitationReleaseId)
    : null
  const selectedWebSourceHref = selectedCitation ? webSourceHref(selectedCitation) : null

  const basisContent = selectedActivity ? (
    <div className="new-research__basis">
      <span>{text(...agentEvidenceCopy.currentActivity)} · {selectedActivity.status === 'running' ? text(...agentEvidenceCopy.activityRunning) : selectedActivity.status === 'failed' ? text(...agentEvidenceCopy.activityFailed) : text(...agentEvidenceCopy.activityCompleted)}</span>
      <strong>{localizedToolLabel(selectedActivity.tool, locale, selectedActivity.label)}</strong>
      {selectedActivity.input ? <p>{formatToolPayload(selectedActivity.input)}</p> : null}
      {selectedActivity.detail ? <ToolDetailDisclosure detail={localizedToolDetail(selectedActivity.detail, locale)} /> : <p>{text(...agentEvidenceCopy.noActivityDetail)}</p>}
      {resultItemsFromOutput(selectedActivity.output).map((item) => <p key={item.id}><b>{item.title}</b>{item.excerpt ? ` · ${item.excerpt}` : ''}</p>)}
    </div>
  ) : selectedCitation ? (
    <div className="new-research__basis">
      <span>{text(...agentEvidenceCopy.currentEvidence)} · {citationKindLabel(selectedCitation.kind, locale)}</span>
      <strong>{selectedCitation.label}</strong>
      <p>{selectedCitation.deleted
        ? text(...agentEvidenceCopy.materialDeleted)
        : selectedCitation.excerpt || text(...agentEvidenceCopy.excerptUnavailable)}</p>
      {selectedCitation.source_kind === 'shared_material' && selectedCitation.knowledge_base_id && selectedCitation.material_id ? <Link
        className="qx-button"
        to={`/courses?view=student&kb_id=${encodeURIComponent(selectedCitation.knowledge_base_id)}&document_id=${encodeURIComponent(selectedCitation.material_id)}&segment_id=${encodeURIComponent(selectedCitation.segment_id ?? '')}`}>{text(...agentEvidenceCopy.openCourseSource)}</Link> : null}
      {selectedMaterialCitation.locator
        ? <p className="new-research__basis-locator">{formatMaterialLocator(selectedMaterialCitation.locator)}</p>
        : null}
      {selectedCitation.source_kind !== 'shared_material' && (typeof selectedCitation.locator?.task_id === 'string' || taskId || uploadTaskId.current) && selectedMaterialCitation.materialId && !selectedCitation.deleted
        ? <div className="research-agent-basis-actions">
            <button
              type="button"
              onClick={() => {
                setMaterialLocatorTarget({
                  taskId: typeof selectedCitation.locator?.task_id === 'string' ? selectedCitation.locator.task_id : taskId ?? uploadTaskId.current ?? undefined,
                  materialId: selectedMaterialCitation.materialId as string,
                  parseId: selectedMaterialCitation.parseId,
                  segmentId: selectedMaterialCitation.segmentId,
                })
                setContextOpen(false)
                openMaterials()
              }}
            >
              {text(...agentEvidenceCopy.openSourceLocation)} <ArrowUpIcon size={13} />
            </button>
          </div>
        : null}
      {selectedKnowledgeEntryHref
        ? <div className="research-agent-basis-actions">
            <a href={selectedKnowledgeEntryHref}>{text(...agentEvidenceCopy.openKnowledgeEntry)} <ArrowUpIcon size={13} /></a>
            {selectedKnowledgeGraphHref
              ? <a className="is-graph" href={selectedKnowledgeGraphHref}>{text(...agentEvidenceCopy.openKnowledgeGraph)} <TreeStructureIcon size={13} /></a>
              : null}
          </div>
        : selectedCitation.knowledge_id
          ? <span className="new-research__basis-note">{text(...agentEvidenceCopy.knowledgeReleaseUnconfirmed)}</span>
          : null}
      {selectedWebSourceHref
        ? <div className="research-agent-basis-actions">
            <a href={selectedWebSourceHref} target="_blank" rel="noreferrer">{text(...agentEvidenceCopy.openWebPage)} <ArrowUpIcon size={13} /></a>
          </div>
        : null}
    </div>
  ) : undefined

  const composerCopy = agentComposerCopy(locale)
  const { shell: shellCopy } = composerCopy
  const researchPanelTitle = getResearchContextRailCopy(locale).panel.title
  const conversationSurface = (
        <section
          className={`research-agent-page new-research research-agent-conversation${embedded ? ' research-agent-conversation--embedded new-research__agent-panel is-agent-synced' : ''} ${isEmpty ? 'is-empty' : 'is-conversation'}${landingBackdropPhase === 'leaving' ? ' is-transitioning' : ''}${!embedded && railMounted ? ' is-rail-mounted' : ''}${!embedded && contextOpen ? ' is-rail-open' : ''}`}
          aria-label={embedded ? shellCopy.embeddedLabel : shellCopy.standaloneLabel}
          role={embedded ? 'complementary' : undefined}
          data-runtime-mode={runtimeMode ?? 'unknown'}
        >
          {!embedded && showConversationManagement ? (
            <button type="button" className="mobile-only mobile-agent-history" aria-label={shellCopy.openHistory} onClick={() => setHistoryOpen(true)}><ListIcon size={18} />{shellCopy.history}</button>
          ) : null}
          {!embedded && landingBackdropPhase !== 'hidden' ? (
            <div className={`research-agent-conversation__landing-backdrop is-${landingBackdropPhase}`}>
              <ResearchAgentShader />
            </div>
          ) : null}
          {isEmpty && !embedded ? <div aria-hidden="true" className="research-agent-page__heading-placeholder" /> : (
            <header className="research-agent-page__conversation-heading new-research__agent-header" aria-label={shellCopy.actions}>
              <div className="new-research__agent-actions">
                {workspace === 'research' && !embedded ? (
                  <button
                    type="button"
                    aria-label={shellCopy.materials}
                    aria-pressed={materialsOpen}
                    title={shellCopy.materials}
                    onClick={() => {
                      if (!taskId) {
                        navigate('/research/materials')
                        return
                      }
                      setMaterialLocatorTarget(null)
                      openMaterials()
                    }}
                  >
                    <FileTextIcon size={16} />
                  </button>
                ) : null}
                <button type="button" aria-label={researchPanelTitle} aria-pressed={contextOpen} aria-expanded={contextOpen} title={researchPanelTitle} onClick={toggleResearchPanel}><SidebarSimpleIcon size={16} />{citations.length ? <i>{citations.length}</i> : null}</button>
              </div>
            </header>
          )}

          <main className="research-agent-page__scroll-region new-research__conversation" aria-label={shellCopy.content} role="log">
            {status === 'loading' ? <BrandLoading compact message={shellCopy.loading} /> : null}
            {isEmpty ? (
              <div className="research-agent-page__empty-state">
                <div className="research-agent-page__empty-copy">
                  <ResearchAgentBot />
                  <ResearchPromptCarousel onSelect={choosePrompt} />
                </div>
              </div>
            ) : (
              <div className="research-agent-page__transcript new-research__transcript">
                {turns.map((turn) => (
                  <AssistantTurn
                    key={turn.turn_id}
                    answerMarkdownRef={turn === theoryConfirmation.latest ? theoryConfirmation.markdownRef : undefined}
                    question={turn.user.content}
                    answer={turn.assistant.content}
                    citations={turn.assistant.citations}
                  toolSteps={toolStepsByTurnId[turn.turn_id] ?? persistedToolSteps(turn.tool_traces)}
                  conversationId={activeConversation?.conversation_id ?? null}
                  knowledgeReleaseId={turn.knowledge_release_id?.trim() || null}
                  embedded={embedded}
                  showResearchHandoff={!embedded}
                  onContinueResearch={() => { void continueResearch() }}
                  researchEntryBusy={researchEntryBusy || isBusy || materialUploading || attachedMaterials.some((material) => material.status !== 'ready')}
                    onOpenActivity={() => { setContextTab('activity'); setContextOpen(true) }}
                    onSelectCitation={openCitation}
                    onRegenerate={() => { void submitQuestion(turn.user.content) }}
                  />
                ))}
                {(activeConversation?.unfinished_runs ?? []).filter((run) => run.run_id !== streamingTurn?.runId).map((run) => {
                  const saved = recoveryTurn(run)
                  return <AssistantTurn
                    key={run.run_id}
                    question={saved.question}
                    answer={saved.answer}
                    citations={saved.citations}
                    toolSteps={saved.toolSteps}
                    conversationId={activeConversation?.conversation_id ?? null}
                    knowledgeReleaseId={null}
                    interrupted={saved.interrupted}
                    failure={saved.failure}
                    creditsDepleted={saved.creditsDepleted}
                    embedded={embedded}
                    onOpenActivity={() => { setContextTab('activity'); setContextOpen(true) }}
                    onSelectCitation={openCitation}
                    onRegenerate={isBusy ? undefined : () => resumeRecovery(run)}
                  />
                })}
                {streamingTurn && deepResearchMockStage === 'researching' ? (
                  <DeepResearchMockFlow
                    stage={deepResearchMockStage}
                    question={deepResearchMockQuestion}
                    stepIndex={deepResearchMockStep}
                    options={deepResearchMockOptions}
                    knowledgeCount={deepResearchResult.knowledgeCount}
                    webCount={deepResearchResult.webCount}
                    toolSteps={streamingTurn.toolSteps}
                    elapsedSeconds={deepResearchElapsedSeconds}
                    onChooseIntent={(intent) => continueDeepResearch('clarify', intent)}
                    onSkip={() => continueDeepResearch('skip')}
                    onConfirmPlan={() => continueDeepResearch('confirm')}
                    onEdit={() => {
                      resetDeepResearchMock()
                      globalThis.requestAnimationFrame?.(() => composerInputRef.current?.focus())
                    }}
                  />
                ) : null}
                {status === 'pausing' ? <BrandLoading compact message="正在暂停，等待当前操作结束…" /> : null}
                {status === 'pause-failed' ? <button type="button" onClick={() => { void stopGeneration() }}>重试暂停</button> : null}
                {streamingTurn ? (
                  <AssistantTurn
                    question={streamingTurn.question}
                    answer={streamingTurn.answer}
                    citations={streamingTurn.citations}
                    toolSteps={streamingTurn.toolSteps}
                    conversationId={activeConversation?.conversation_id ?? pendingConversationId.current}
                    knowledgeReleaseId={null}
                    interrupted={streamingTurn.interrupted}
                    failure={streamingTurn.failure}
                    creditsDepleted={streamingTurn.creditsDepleted}
                    streaming={canStopGeneration && !streamingTurn.interrupted && !streamingTurn.failure}
                    streamingStatus={status}
                    progressEnd={streamingTurn.progressEnd}
                    embedded={embedded}
                    onOpenActivity={() => { setContextTab('activity'); setContextOpen(true) }}
                    onSelectCitation={openCitation}
                    onRegenerate={isBusy ? undefined : () => retryFailedTurn(streamingTurn.question)}
                  />
                ) : null}
                {hasDeepResearchMockConversation && deepResearchMockStage !== 'researching' ? (
                  <DeepResearchMockFlow
                    key={JSON.stringify([stream.runId, deepResearchMockQuestion, deepResearchMockOptions])}
                    stage={deepResearchMockStage}
                    question={deepResearchMockQuestion}
                    stepIndex={deepResearchMockStep}
                    options={deepResearchMockOptions}
                    knowledgeCount={deepResearchResult.knowledgeCount ?? reportReferenceCounts.knowledge}
                    webCount={deepResearchResult.webCount ?? reportReferenceCounts.web}
                    toolSteps={streamingTurn?.toolSteps ?? lastTurnToolSteps}
                    elapsedSeconds={deepResearchElapsedSeconds}
                    conclusion={deepResearchConclusion}
                    exportState={reportExportState}
                    onExport={activeConversation ? (kind) => { void exportResearchReport(kind) } : undefined}
                    onContinueResearch={() => { void continueResearch() }}
                    researchEntryBusy={researchEntryBusy || isBusy || materialUploading || attachedMaterials.some((material) => material.status !== 'ready')}
                    onChooseIntent={(intent) => continueDeepResearch('clarify', intent)}
                    onSkip={() => continueDeepResearch('skip')}
                    onConfirmPlan={() => continueDeepResearch('confirm')}
                    onEdit={() => {
                      resetDeepResearchMock()
                      globalThis.requestAnimationFrame?.(() => composerInputRef.current?.focus())
                    }}
                  />
                ) : null}
                {conversationTail}
                <div ref={transcriptEndRef} />
              </div>
            )}
          </main>

          <footer className="research-agent-page__composer-dock new-research__composer-dock">
            {error ? (
              <div className="qx-notice-surface new-research__error" role="alert">
                <WarningCircleIcon size={16} /><span>{error}</span>
                <button type="button" aria-label={shellCopy.closeError} onClick={() => setError(null)}><XIcon size={14} /></button>
              </div>
            ) : null}
            {theoryConfirmation.notice && !error ? <p role="status">{theoryConfirmation.notice}</p> : null}
            {enableResearchGuidance && composerMode === 'standard' && currentResearchAsk && !isBusy && !guidanceDismissed && (researchAsk || !discussion) ? (
              <DeepResearchMockFlow
                key={`${turns.at(-1)?.turn_id ?? 'entry'}:${currentResearchAsk.question}:${error ?? ''}`}
                collaboration stage="clarifying" question={currentResearchAsk.question}
                options={currentResearchAsk.options} stepIndex={0} knowledgeCount={0} webCount={0}
                onChooseIntent={(answer) => { void submitQuestion(`关于“${currentResearchAsk.question}”：${answer}`) }}
                onSkip={() => setGuidanceDismissed(true)} onConfirmPlan={() => {}} onEdit={() => composerInputRef.current?.focus()}
              />
            ) : null}
            {discussion ? <div className="research-discussion-focus" role="status"><span>正在讨论：{discussion.title}</span><button type="button" disabled={isBusy} onClick={() => { void submitQuestion('请围绕这项内容继续推进。先说明已有依据和待解决的问题，需要我判断时提出一个具体问题。') }}>继续研究</button><button type="button" aria-label="结束当前讨论" onClick={onClearDiscussion}><XIcon size={14} /></button></div> : null}
            {composerMode === 'deep-research' && deepResearchMockStage === 'clarifying' && !streamingTurn ? (
              <DeepResearchMockFlow
                key={JSON.stringify([stream.runId, deepResearchMockQuestion, deepResearchMockOptions])}
                stage={deepResearchMockStage}
                question={deepResearchMockQuestion}
                stepIndex={deepResearchMockStep}
                options={deepResearchMockOptions}
                knowledgeCount={deepResearchResult.knowledgeCount}
                webCount={deepResearchResult.webCount}
                toolSteps={streamingTurn?.toolSteps ?? []}
                onChooseIntent={(intent) => continueDeepResearch('clarify', intent)}
                onSkip={() => continueDeepResearch('skip')}
                onConfirmPlan={() => continueDeepResearch('confirm')}
                onEdit={() => {
                  resetDeepResearchMock()
                  globalThis.requestAnimationFrame?.(() => composerInputRef.current?.focus())
                }}
              />
            ) : null}
            {!embedded ? <CourseReferenceSelector
              value={activeConversation ? activeConversation.reference_knowledge_base_id ?? '' : searchParams.get('reference_knowledge_base_id') ?? ''}
              hasConversation={Boolean(activeConversation)} disabled={status === 'thinking' || status === 'answering'}
              onChange={(value) => { newConversation(); setSearchParams(value ? { reference_knowledge_base_id: value } : {}) }} /> : null}
            <form onSubmit={handleSubmit} className="new-research__composer-form">
              <div className={`new-research__composer research-agent-composer${composerPrefix ? ' has-prefix' : ''}${attachedMaterials.length || materialUploading ? ' has-attachments' : ''}${composerMode === 'deep-research' ? ' is-deep-research' : ''}${composerMode === 'deep-research' && isEmpty ? ' is-awaiting-first-message' : ''}`}>
                {materialPickerOpen ? (
                  <AgentMaterialAttachmentPicker
                    inline
                    loading={materialPickerLoading}
                    materials={materialPickerLoading ? [] : availableMaterials}
                    selectedIds={new Set(attachedMaterials.map((item) => item.materialId))}
                    locale={locale}
                    onToggle={toggleAttachedMaterial}
                    onClose={closeMaterialAttachmentPicker}
                  />
                ) : null}
                {composerPrefix}
                {attachedMaterials.length || materialUploading ? (
                  <div className="research-agent-composer__attachments" aria-label={composerCopy.attachments.region}>
                    {attachedMaterials.map((material) => (
                      <span className={`research-agent-composer__attachment is-${material.status}`} key={material.materialId}>
                        <FileTextIcon size={14} aria-hidden="true" />
                        <span title={material.filename}>{material.filename}</span>
                        <small>{material.status === 'ready' ? composerCopy.attachments.added : attachmentStatusLabel(material, locale)}</small>
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-label={composerCopy.attachments.remove(material.filename)}
                          onClick={() => removeAttachedMaterial(material.materialId)}
                        ><XIcon size={12} /></button>
                      </span>
                    ))}
                    {materialUploading ? <BrandLoading compact message={composerCopy.attachments.uploading} /> : null}
                  </div>
                ) : null}
                <textarea
                  ref={composerInputRef}
                  aria-label={composerAriaLabel ?? composerCopy.input.label}
                  disabled={isBusy}
                  maxLength={MAX_AGENT_MESSAGE_LENGTH}
                  value={draft}
                  onChange={(event) => {
                    theoryConfirmation.trackEdit(event.target.value, event.nativeEvent.isTrusted)
                    updateDraft(event.target.value)
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder={composerCopy.input.placeholder}
                  rows={1}
                />
                <input
                  ref={materialFileInputRef}
                  className="research-agent-composer__file-input"
                  type="file"
                  multiple
                  accept={RESEARCH_MATERIAL_ACCEPT}
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={(event) => { void uploadComposerMaterials([...event.currentTarget.files ?? []]) }}
                />
                <div className="research-agent-composer__controls">
                  <div className="research-agent-composer__material-entry" ref={materialMenuRef}>
                    <button
                      ref={materialMenuButtonRef}
                      type="button"
                      className="research-agent-composer__add"
                      aria-label={composerCopy.attachments.add}
                      aria-expanded={materialMenuOpen}
                      aria-controls="research-agent-material-menu"
                      disabled={materialUploading || (isBusy && !embedded)}
                      onClick={() => {
                        setModeMenuOpen(false)
                        setMaterialMenuOpen((open) => !open)
                      }}
                    >
                      <PlusIcon size={18} />
                    </button>
                    {materialMenuOpen ? (
                      <div
                        id="research-agent-material-menu"
                        className="research-agent-composer__material-menu"
                        role="menu"
                        aria-label={composerCopy.attachments.add}
                      >
                        <button type="button" role="menuitem" disabled={isBusy} onClick={() => {
                          setMaterialMenuOpen(false)
                          materialFileInputRef.current?.click()
                        }}>
                          <FilePlusIcon size={18} /><span>{composerCopy.attachments.upload}</span>
                        </button>
                        <button type="button" role="menuitem" disabled={isBusy} onClick={() => { setMaterialMenuOpen(false); void openMaterialAttachmentPicker() }}>
                          <FolderOpenIcon size={18} /><span>{composerCopy.attachments.fromLibrary}</span>
                        </button>
                        <button type="button" role="menuitem" onClick={openResearchMaterials}>
                          <LinkSimpleIcon size={18} /><span>{composerCopy.attachments.openLibrary}</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className={`research-agent-composer__web-search${webSearchEnabled ? ' is-active' : ''}`}
                    aria-label={composerCopy.web.search}
                    aria-pressed={webSearchEnabled}
                    disabled={isBusy}
                    onClick={() => setWebSearchEnabled((enabled) => !enabled)}
                  >
                    <GlobeHemisphereWestIcon size={16} />
                    <span>{webSearchEnabled ? composerCopy.web.on : composerCopy.web.search}</span>
                  </button>
                  <ProjectScopeMenu projects={projects} taskId={taskId} disabled={isBusy || materialUploading} onChange={switchComposerProject} />
                </div>
                <div className="research-agent-composer__mode-entry" ref={modeMenuRef}>
                  {deepResearchIntroVisible ? (
                    <aside className="deep-research-intro" role="dialog" aria-label={composerCopy.mode.intro.label}>
                      <button
                        className="deep-research-intro__close"
                        type="button"
                        aria-label={composerCopy.mode.intro.close}
                        onClick={() => setDeepResearchIntroVisible(false)}
                      >
                        <XIcon size={16} weight="bold" />
                      </button>
                      <img src={deepResearchGuidance} alt="" />
                      <div className="deep-research-intro__body">
                        <p className="deep-research-intro__eyebrow">{composerCopy.mode.intro.newFeature}</p>
                        <h2>{composerCopy.mode.deepResearch}</h2>
                        <p>{composerCopy.mode.intro.description}</p>
                        <div className="deep-research-intro__actions">
                          <button type="button" className="deep-research-intro__dismiss" onClick={() => setDeepResearchIntroVisible(false)}>
                            {composerCopy.mode.intro.later}
                          </button>
                          <button type="button" className="deep-research-intro__try" onClick={() => {
                            setComposerMode('deep-research')
                            setDeepResearchIntroVisible(false)
                          }}>
                            {composerCopy.mode.intro.tryIt}
                          </button>
                        </div>
                      </div>
                    </aside>
                  ) : null}
                  <button
                    ref={modeMenuButtonRef}
                    type="button"
                    className={`research-agent-composer__mode-button${composerMode === 'deep-research' ? ' is-deep-research' : ''}`}
                    aria-label={composerCopy.mode.choose}
                    aria-expanded={modeMenuOpen}
                    aria-controls="research-agent-mode-menu"
                    disabled={isBusy}
                    onClick={() => {
                      setMaterialMenuOpen(false)
                      setModeMenuOpen((open) => !open)
                    }}
                  >
                    <span className="research-agent-composer__mode-label">{composerMode === 'deep-research' ? composerCopy.mode.deepResearch : composerCopy.mode.standard}</span>
                    <CaretDownIcon size={13} weight="bold" />
                  </button>
                  {modeMenuOpen ? (
                    <div
                      id="research-agent-mode-menu"
                      className="research-agent-composer__material-menu research-agent-composer__mode-menu"
                      role="menu"
                      aria-label={composerCopy.mode.choose}
                    >
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={composerMode === 'standard'}
                        onClick={() => {
                          setComposerMode('standard')
                          setModeMenuOpen(false)
                        }}
                      >
                        <span className="research-agent-composer__mode-copy">
                          <strong>{composerCopy.mode.standardTitle}</strong>
                          <small>{composerCopy.mode.standardDescription}</small>
                        </span>
                        {composerMode === 'standard' ? <CheckIcon size={14} weight="bold" /> : null}
                      </button>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={composerMode === 'deep-research'}
                        onClick={() => {
                          setComposerMode('deep-research')
                          setDeepResearchIntroVisible(false)
                          setModeMenuOpen(false)
                        }}
                      >
                        <span className="research-agent-composer__mode-copy">
                          <strong>{composerCopy.mode.deepResearch}</strong>
                          <small>{composerCopy.mode.deepResearchDescription}</small>
                        </span>
                        {composerMode === 'deep-research' ? <CheckIcon size={14} weight="bold" /> : null}
                      </button>
                    </div>
                  ) : null}
                </div>
                <button
                  type={canStopGeneration ? 'button' : 'submit'}
                  aria-label={canStopGeneration ? composerCopy.send.stop : isBusy ? composerCopy.send.loading : composerCopy.send.submit}
                  className={`research-agent-composer__send${canStopGeneration ? ' is-stop' : ''}`}
                  disabled={isBusy ? !canStopGeneration : !canSubmit}
                  onClick={canStopGeneration ? (event) => {
                    // Before turn_started, pause can synchronously restore the draft
                    // and change this same button to submit before its default action.
                    event.preventDefault()
                    void stopGeneration()
                  } : theoryConfirmation.armForm}
                >
                  {canStopGeneration ? <StopIcon size={15} weight="fill" /> : <ArrowUpIcon size={18} />}
                </button>
              </div>
            </form>
          </footer>

          {showConversationManagement && historyOpen ? (
            <ConversationHistory
              projects={projects}
              setProjects={setProjects}
              selectedTaskId={taskId}
              onNewConversation={newConversation}
              onRename={renameSavedConversation}
              onDelete={deleteSavedConversation} onDeleteProject={deleteSavedProject}
              conversations={conversations}
              activeConversationId={activeConversation?.conversation_id ?? null}
              loading={historyLoading}
              onOpen={openConversation}
              onClose={closeHistory}
            />
          ) : null}

          {(embedded ? contextOpen : railMounted) ? (
            <ResearchContextRail
              activeTab={contextTab}
              activities={activities}
              citations={citationsForRail}
              selectedCitationId={selectedCitationId}
              elapsedSeconds={embedded ? null : deepResearchElapsedSeconds}
              onClose={closeResearchPanel}
              onBack={backToResearchPanel}
              onActivitySelect={(activity) => {
                setSelectedCitationContext(null)
                setSelectedActivityId(activity.id)
                setContextTab('basis')
              }}
              onCitationSelect={(citation) => {
                const context = selectedCitationContext?.citation.citation_id === citation.id
                  ? selectedCitationContext
                  : citationContexts.find((item) => item.citation.citation_id === citation.id)
                if (!context) return
                setSelectedActivityId(null)
                setSelectedCitationContext(context)
                setContextTab('basis')
              }}
              basisContent={basisContent}
            />
          ) : null}

          {materialsOpen && (materialLocatorTarget?.taskId ?? taskId) ? (
            <ResearchMaterialsPanel
              taskId={(materialLocatorTarget?.taskId ?? taskId)!}
              initialMaterialId={materialLocatorTarget?.materialId ?? null}
              initialParseId={materialLocatorTarget?.parseId ?? null}
              initialSegmentId={materialLocatorTarget?.segmentId ?? null}
              onMaterialDeleted={handleMaterialDeleted}
              onClose={() => {
                closeMaterials()
                setMaterialLocatorTarget(null)
              }}
            />
          ) : null}

        </section>
  )

  if (embedded) {
    return (
      <>
        {conversationSurface}
        {showConversationManagement && historyRailTarget ? createPortal(
          <AgentConversationHistoryRail
            projects={projects} setProjects={setProjects} projectListError={projectListError}
            selectedTaskId={taskId}
            activeConversationId={activeConversation?.conversation_id ?? null}
            conversations={conversations}
            loading={historyLoading}
            onDelete={deleteSavedConversation} onDeleteProject={deleteSavedProject}
            onNewConversation={newConversation}
            onOpen={openConversation}
            onRename={renameSavedConversation}
          />,
          historyRailTarget,
        ) : null}
      </>
    )
  }

  return (
    <PageShell
      railContent={(
        <AgentConversationHistoryRail
          projects={projects} setProjects={setProjects} projectListError={projectListError}
          selectedTaskId={taskId}
          activeConversationId={activeConversation?.conversation_id ?? null}
          conversations={conversations}
          loading={historyLoading}
          onDelete={deleteSavedConversation} onDeleteProject={deleteSavedProject}
          onNewConversation={newConversation}
          onOpen={openConversation}
          onRename={renameSavedConversation}
        />
      )}
      wide
    >
      <PageContent>{conversationSurface}</PageContent>
    </PageShell>
  )
}

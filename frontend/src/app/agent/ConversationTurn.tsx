import {
  ArrowClockwiseIcon,
  ArticleIcon,
  CaretRightIcon,
  CheckCircleIcon,
  CheckIcon,
  CirclesThreeIcon,
  CompassIcon,
  CopyIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeSimpleIcon,
  LinkSimpleIcon,
  MagnifyingGlassIcon,
  PencilLineIcon,
  TreeStructureIcon,
  WarningCircleIcon,
  XCircleIcon,
} from '@phosphor-icons/react'
import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { Link, useLocation } from 'react-router'
import remarkGfm from 'remark-gfm'
import { displayAgentText, type AgentCitation } from '../../modules/research-agent'
import { BrandLoading } from '../../ui/BrandLoading'
import { useAppLocale } from '../../i18n/appLocale'
import { ToolDetailDisclosure } from '../research-workspace/ResearchContextRail'
import { AiGeneratedNotice } from '../ui/AiGeneratedNotice'
import { ResearchAgentBot } from './ResearchAgentBot'
import { getConversationTurnCopy } from './conversationTurnCopy'
import { formatToolPayload, type ResearchToolStep } from './conversationEventReducer'
import {
  citationDimension,
  citationKindLabel,
  localizedToolDetail,
  localizedToolLabel,
  localizedToolPurpose,
  objectRecord,
  resultItemsFromOutput,
  type AgentPageStatus,
} from './conversationPresentation'
import { remarkProgressParagraphs } from './remarkProgressParagraphs'

const knowledgeTools = new Set([
  'search_knowledge',
  'read_knowledge_entry',
  'read_sources',
  'browse_knowledge_directory',
])

const researchMaterialTools = new Set([
  'search_research_materials',
  'read_research_material_context',
])

function hasKnowledgeActivity(steps: ResearchToolStep[]) {
  return steps.some((step) => knowledgeTools.has(step.tool))
}

function hasCompletedKnowledgeActivity(steps: ResearchToolStep[]) {
  return steps.some((step) => knowledgeTools.has(step.tool) && step.status === 'completed')
}

function hasResearchMaterialActivity(steps: ResearchToolStep[]) {
  return steps.some((step) => researchMaterialTools.has(step.tool))
}

type ResearchStartHandoff = {
  proposalId: string
  conversationId: string
  knowledgeReleaseId: string
  phenomenon: string
  researchIntent: string | null
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function researchStartHandoffFromSteps(steps: ResearchToolStep[]): ResearchStartHandoff | null {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index]
    if (step.tool !== 'propose_start_research' || step.status !== 'completed') continue
    const output = objectRecord(step.output)
    if (!output || output.requires_user_confirmation !== true || output.status !== 'pending_confirmation') continue
    const proposalId = nonEmptyString(output.proposal_id)
    const conversationId = nonEmptyString(output.conversation_id)
    const knowledgeReleaseId = nonEmptyString(output.knowledge_release_id)
    const phenomenon = nonEmptyString(output.phenomenon)
    if (!proposalId || !conversationId || !knowledgeReleaseId || !phenomenon) continue
    return {
      proposalId,
      conversationId,
      knowledgeReleaseId,
      phenomenon,
      researchIntent: nonEmptyString(output.research_intent),
    }
  }
  return null
}

function ResearchStartHandoffCard({ handoff, onContinueResearch, busy }: { handoff: ResearchStartHandoff; onContinueResearch?: () => void; busy?: boolean }) {
  const { locale } = useAppLocale()
  const { handoff: handoffCopy } = getConversationTurnCopy(locale)
  return (
    <section className="deep-research-mock-card research-flow-card" aria-label={handoffCopy.start.region} data-proposal-id={handoff.proposalId}>
      <header className="research-flow-card__heading"><CompassIcon size={22} weight="regular" aria-hidden="true" /><h2>{handoff.phenomenon}</h2></header>
      {handoff.researchIntent ? <div className="deep-research-mock-card__conclusion"><p>{handoff.researchIntent}</p></div> : null}
      <div className="deep-research-mock-card__actions deep-research-mock-card__export-actions">
        <button type="button" className="deep-research-mock-card__continue" disabled={busy} onClick={onContinueResearch}>
          {busy ? handoffCopy.start.preparing : handoffCopy.start.open} <CaretRightIcon size={14} aria-hidden="true" />
        </button>
      </div>
    </section>
  )
}

function KnowledgeHandoffCards({
  citation,
  conversationId,
  knowledgeReleaseId,
}: {
  citation: AgentCitation
  conversationId: string
  knowledgeReleaseId: string
}) {
  const { locale } = useAppLocale()
  const { handoff: handoffCopy } = getConversationTurnCopy(locale)
  if (!citation.knowledge_id) return null
  const returnParams = new URLSearchParams({
    conversation_id: conversationId,
    knowledge_release_id: knowledgeReleaseId,
  })
  const entryParams = new URLSearchParams({
    knowledge_release_id: knowledgeReleaseId,
    return_to: `/agent?${returnParams.toString()}`,
  })
  const graphParams = new URLSearchParams({
    knowledge_release_id: knowledgeReleaseId,
    center: citation.knowledge_id,
    query: citation.label,
  })
  const entryHref = `/knowledge/${encodeURIComponent(citation.knowledge_id)}?${entryParams.toString()}`
  const graphHref = `/knowledge/graph?${graphParams.toString()}`

  return (
    <div className="research-agent-knowledge-handoffs">
      <section className="research-agent-handoff research-agent-handoff--compact" aria-label={handoffCopy.knowledge.region}>
        <span className="research-agent-handoff__mark" aria-hidden="true"><ArticleIcon size={23} weight="duotone" /></span>
        <div className="research-agent-handoff__copy">
          <small>{handoffCopy.knowledge.caption}</small>
          <strong>{citation.label}</strong>
          <p>{handoffCopy.knowledge.detail}</p>
        </div>
        <Link className="research-agent-handoff__link" to={entryHref}>{handoffCopy.knowledge.open} <CaretRightIcon size={14} aria-hidden="true" /></Link>
      </section>
      <section className="research-agent-handoff research-agent-handoff--compact" aria-label={handoffCopy.graph.region}>
        <span className="research-agent-handoff__mark" aria-hidden="true"><TreeStructureIcon size={23} weight="duotone" /></span>
        <div className="research-agent-handoff__copy">
          <small>{handoffCopy.graph.caption}</small>
          <strong>{citation.label}</strong>
          <p>{handoffCopy.graph.detail}</p>
        </div>
        <Link className="research-agent-handoff__link" to={graphHref}>{handoffCopy.graph.open} <CaretRightIcon size={14} aria-hidden="true" /></Link>
      </section>
    </div>
  )
}

// 每个工具保留自己的图标，但换掉过于具象的那几个（扳手、地图、书本），
// 统一 light 权重的线条，状态只用颜色区分，和右侧研究面板一个语言。
const toolIcons: Record<string, typeof ArticleIcon> = {
  search_knowledge: MagnifyingGlassIcon,
  read_knowledge_entry: ArticleIcon,
  read_sources: LinkSimpleIcon,
  browse_knowledge_directory: FolderOpenIcon,
  search_research_materials: MagnifyingGlassIcon,
  read_research_material_context: FileTextIcon,
  search_web: GlobeSimpleIcon,
  read_web_page: GlobeSimpleIcon,
  update_research_map: TreeStructureIcon,
  propose_start_research: CompassIcon,
  get_research_workflow_state: CompassIcon,
  start_theory_matching: CirclesThreeIcon,
  save_confirmed_theory_plan: CheckCircleIcon,
  read_research_document: FileTextIcon,
  propose_document_revision: PencilLineIcon,
  propose_document_creation: FilePlusIcon,
}

function ToolLogo({ tool, state }: { tool: string; state?: string }) {
  const ToolIcon = toolIcons[tool] ?? ArticleIcon
  return (
    <span className={`research-agent-tool-logo${state ? ` is-${state}` : ''}`} aria-hidden="true">
      <ToolIcon size={16} weight="light" />
    </span>
  )
}

function StreamingRunStatus({ status, steps }: { status: AgentPageStatus; steps: ResearchToolStep[] }) {
  const { locale } = useAppLocale()
  const { progress } = getConversationTurnCopy(locale)
  const runningTool = [...steps].reverse().find((step) => step.status === 'running')?.tool
  const phase = runningTool && ['read_knowledge_entry', 'read_sources', 'read_research_document', 'read_research_material_context'].includes(runningTool)
    ? progress.readingMaterials
    : runningTool === 'search_research_materials'
      ? progress.searchingPersonal
      : runningTool && ['search_knowledge', 'browse_knowledge_directory'].includes(runningTool)
      ? progress.searchingKnowledge
      : runningTool === 'start_theory_matching'
        ? progress.comparingTheory
        : runningTool && ['propose_document_creation', 'propose_document_revision'].includes(runningTool)
          ? progress.preparingFramework
          : runningTool
            ? progress.updating
            : status === 'answering'
              ? progress.writing
              : progress.understanding
  return (
    <div className="new-research__run-status">
      <BrandLoading compact message={phase} />
    </div>
  )
}

function ToolTraceTimeline({ steps, onOpenActivity }: { steps: ResearchToolStep[]; onOpenActivity: () => void }) {
  const { locale } = useAppLocale()
  const { trace } = getConversationTurnCopy(locale)
  const running = steps.some((step) => step.status === 'running')
  const interrupted = steps.some((step) => step.interrupted)
  const failed = steps.some((step) => step.status === 'failed' && !step.interrupted)
  const [expanded, setExpanded] = useState(false)

  if (!steps.length) return null
  const statusLabel = running
    ? trace.running
    : interrupted
      ? trace.interrupted
      : failed
        ? trace.failed
        : trace.completed

  return (
    <section className={`new-research__trace${expanded ? ' is-expanded' : ''}${running ? ' is-running' : ''}${failed ? ' is-failed' : ''}${interrupted ? ' is-interrupted' : ''}`} aria-label={trace.region}>
      <header className="new-research__trace-header">
        <button
          type="button"
          className="research-agent-tool-summary"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="research-agent-tool-logo-stack" aria-hidden="true">
            {steps.slice(0, 3).map((step) => (
              <ToolLogo key={step.id} tool={step.tool} state={step.interrupted ? 'interrupted' : step.status} />
            ))}
          </span>
          <span className="research-agent-tool-summary__copy">
            <strong>{statusLabel}</strong>
            <small>{trace.stepCount(steps.length)}</small>
          </span>
          <CaretRightIcon className="research-agent-tool-summary__caret" size={15} aria-hidden="true" />
        </button>
        <button className="research-agent-tool-activity" type="button" onClick={onOpenActivity}>{trace.openActivity}</button>
      </header>
      <ol className="new-research__trace-list" hidden={!expanded}>
        {steps.map((step) => (
          <li key={step.id} className={`new-research__trace-step is-${step.interrupted ? 'interrupted' : step.status}`}>
            <ToolLogo tool={step.tool} state={step.interrupted ? 'interrupted' : step.status} />
            <div>
              <strong>{localizedToolLabel(step.tool, locale, step.label)}</strong>
              <small>{step.interrupted ? trace.steps.interrupted : step.status === 'running' ? trace.steps.running : step.status === 'failed' ? trace.steps.failed : trace.steps.completed}</small>
              <p className="new-research__trace-purpose">{localizedToolPurpose(step.tool, locale)}</p>
              {step.input ? <p className="new-research__trace-input">{formatToolPayload(step.input)}</p> : null}
              {step.detail ? <ToolDetailDisclosure detail={localizedToolDetail(step.detail, locale)} className="new-research__trace-detail" /> : null}
              {resultItemsFromOutput(step.output).map((item) => (
                <span className="new-research__trace-result" key={item.id}><FileTextIcon size={13} /><b>{item.title}</b></span>
              ))}
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

function SourcePills({ citations, onSelect }: { citations: AgentCitation[]; onSelect: (citation: AgentCitation) => void }) {
  const { locale } = useAppLocale()
  const { evidence } = getConversationTurnCopy(locale)
  if (!citations.length) return null
  return (
    <div className="new-research__sources" aria-label={evidence.region}>
      <span className="new-research__sources-label">{evidence.label}</span>
      {citations.map((citation, index) => (
        <button type="button" key={citation.citation_id} data-dimension={citationDimension(citation) ?? undefined} onClick={() => onSelect(citation)} aria-label={evidence.view(citation.label)}>
          <b>{index + 1}</b><span>{citation.label}<small>{citation.source_kind === 'shared_material' ? evidence.courseMaterial : citationKindLabel(citation.kind, locale)}</small></span>
        </button>
      ))}
    </div>
  )
}

function EvidenceOriginSummary({ citations }: { citations: AgentCitation[] }) {
  const { locale } = useAppLocale()
  const { evidence } = getConversationTurnCopy(locale)
  const materialCount = citations.filter((citation) => (
    (citation.kind === 'material' || citation.kind === 'research_material') && citation.source_kind !== 'shared_material'
  )).length
  const sharedCount = citations.filter((citation) => citation.source_kind === 'shared_material').length
  const knowledgeCount = citations.filter((citation) => (
    Boolean(citation.knowledge_id)
      && citation.kind !== 'material'
      && citation.kind !== 'research_material'
  )).length
  const webCount = citations.filter((citation) => citation.source_kind === 'web').length
  if (!materialCount && !sharedCount && !knowledgeCount && !webCount) return null
  // 下面紧跟着的就是逐条依据，这里只需要一句话交代来源构成，不必再占一张卡片。
  const parts = [
    knowledgeCount ? `${evidence.origins.knowledge} ${knowledgeCount}` : null,
    sharedCount ? `${evidence.origins.courseMaterials} ${sharedCount}` : null,
    materialCount ? `${evidence.origins.personal} ${materialCount}` : null,
    webCount ? `${evidence.origins.web} ${webCount}` : null,
  ].filter(Boolean)
  return (
    <p
      className="new-research__evidence-origin"
      role="status"
      aria-label={evidence.origins.region}
    >
      {evidence.origins.label} · {parts.join(' · ')}
    </p>
  )
}

function AssistantActions({ content, onRegenerate }: { content: string; onRegenerate: () => void }) {
  const { locale } = useAppLocale()
  const { actions } = getConversationTurnCopy(locale)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  async function copyAnswer() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable')
      await navigator.clipboard.writeText(displayAgentText(content))
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
    window.setTimeout(() => setCopyState('idle'), 1_600)
  }

  return (
    <div className="new-research__assistant-actions">
      <button
        type="button"
        aria-label={copyState === 'copied' ? actions.copied : copyState === 'failed' ? actions.copyFailed : actions.copyAnswer}
        title={copyState === 'copied' ? actions.copied : copyState === 'failed' ? actions.copyFailed : actions.copy}
        onClick={() => { void copyAnswer() }}
      >
        {copyState === 'copied' ? <CheckIcon size={16} /> : copyState === 'failed' ? <XCircleIcon size={16} /> : <CopyIcon size={16} />}
      </button>
      <button type="button" aria-label={actions.regenerate} title={actions.regenerate} onClick={onRegenerate}><ArrowClockwiseIcon size={16} /></button>
    </div>
  )
}

export function AssistantTurn({
  question,
  answer,
  answerMarkdownRef,
  citations,
  toolSteps,
  conversationId,
  interrupted,
  failure,
  creditsDepleted,
  streaming,
  streamingStatus,
  progressEnd = 0,
  embedded,
  showResearchHandoff,
  knowledgeReleaseId,
  onOpenActivity,
  onSelectCitation,
  onRegenerate,
  onContinueResearch,
  researchEntryBusy,
}: {
  question: string
  answer: string
  answerMarkdownRef?: (element: HTMLDivElement | null) => void
  citations: AgentCitation[]
  toolSteps: ResearchToolStep[]
  conversationId: string | null
  interrupted?: boolean
  failure?: string
  creditsDepleted?: boolean
  streaming?: boolean
  streamingStatus?: AgentPageStatus
  progressEnd?: number
  embedded?: boolean
  showResearchHandoff?: boolean
  knowledgeReleaseId: string | null
  onOpenActivity: () => void
  onSelectCitation: (citation: AgentCitation, knowledgeReleaseId: string | null) => void
  onRegenerate?: () => void
  onContinueResearch?: () => void
  researchEntryBusy?: boolean
}) {
  const { locale } = useAppLocale()
  const { actions, answer: answerCopy } = getConversationTurnCopy(locale)
  const location = useLocation()
  const researchHandoff = researchStartHandoffFromSteps(toolSteps)
  const knowledgeHandoffCitation = showResearchHandoff && conversationId && knowledgeReleaseId
    && hasCompletedKnowledgeActivity(toolSteps)
    ? citations.find((citation) => Boolean(citation.knowledge_id)) ?? null
    : null
  const completedStepCount = toolSteps.filter((step) => step.status === 'completed').length
  return (
    <article className={`new-research__turn${streaming ? ' is-streaming' : ''}`}>
      <div className="new-research__user-message" data-role="user-message"><span>{question}</span></div>
      <div className="new-research__assistant-message" data-role="assistant-response">
        <div className="new-research__assistant-label" aria-label={answerCopy.agentLabel}>
          <ResearchAgentBot />
        </div>
        {streaming && streamingStatus ? <StreamingRunStatus status={streamingStatus} steps={toolSteps} /> : null}
        <ToolTraceTimeline steps={toolSteps} onOpenActivity={onOpenActivity} />
        {answer ? <div className="new-research__markdown" ref={answerMarkdownRef}>
          {progressEnd > 0 ? <ReactMarkdown remarkPlugins={[remarkGfm, remarkProgressParagraphs]}>{displayAgentText(answer.slice(0, progressEnd))}</ReactMarkdown> : null}
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{displayAgentText(answer.slice(progressEnd))}</ReactMarkdown>
        </div> : null}
        {!streaming && !answer && !interrupted && !failure && !creditsDepleted ? <BrandLoading compact message={answerCopy.preparing} /> : null}
        {interrupted && !failure && !creditsDepleted ? (
          <p className="qx-notice-surface new-research__turn-note is-interrupted">
            <WarningCircleIcon size={14} />
            {answer.trim() || embedded
              ? answerCopy.stoppedRetained(completedStepCount)
              : answerCopy.stoppedBeforeSave}
          </p>
        ) : null}
        {creditsDepleted ? (
          <div className="qx-notice-surface new-research__turn-note is-failed" role="alert">
            <XCircleIcon size={14} />
            <span>{answerCopy.noCredits}</span>
            <Link
              className="underline"
              to="/settings?section=credits"
              state={{ settingsBackground: location }}
            >
              {answerCopy.viewCredits}
            </Link>
          </div>
        ) : failure ? <p className="qx-notice-surface new-research__turn-note is-failed" role="alert"><XCircleIcon size={14} />{failure}</p> : null}
        {!creditsDepleted && (failure || interrupted) && onRegenerate ? (
          <div className="new-research__assistant-actions">
            <button
              type="button"
              aria-label={interrupted && !failure ? actions.continueResearch : actions.retryTurn}
              onClick={onRegenerate}
            >
              {interrupted ? <CaretRightIcon size={14} /> : <ArrowClockwiseIcon size={14} />}
              {interrupted && !failure ? actions.continueResearch : actions.retryQuestion}
            </button>
          </div>
        ) : null}
        {!streaming && answer && !citations.length ? (
          <p className="new-research__provenance-note">
            <WarningCircleIcon size={14} />
            {hasKnowledgeActivity(toolSteps)
              ? answerCopy.provenance.noKnowledgeSource
              : hasResearchMaterialActivity(toolSteps)
                ? answerCopy.provenance.noPersonalSource
              : answerCopy.provenance.notSearched}
          </p>
        ) : null}
        <EvidenceOriginSummary citations={citations} />
        <SourcePills citations={citations} onSelect={(citation) => onSelectCitation(citation, knowledgeReleaseId)} />
        {knowledgeHandoffCitation && conversationId && knowledgeReleaseId
          ? <KnowledgeHandoffCards citation={knowledgeHandoffCitation} conversationId={conversationId} knowledgeReleaseId={knowledgeReleaseId} />
          : null}
        {showResearchHandoff && researchHandoff ? <ResearchStartHandoffCard handoff={researchHandoff} onContinueResearch={onContinueResearch} busy={researchEntryBusy} /> : null}
        {!streaming && answer ? <AiGeneratedNotice message={answerCopy.aiNotice} /> : null}
        {!streaming && answer && onRegenerate ? <AssistantActions content={answer} onRegenerate={onRegenerate} /> : null}
      </div>
    </article>
  )
}

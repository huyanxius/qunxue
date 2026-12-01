import type { AgentCitation, AgentConversation, AgentEvent, AgentResearchMapPatch, AgentToolStep, AgentToolTrace } from '../../modules/research-agent'
import type { AppLocale } from '../i18n/AppLocaleProvider'

export const DELETED_MATERIAL_ANSWER = '该回答引用的个人研究材料已删除，原回答内容已隐藏。'

export type AgentToolEvent = Extract<AgentEvent, { type: 'tool_started' | 'tool_finished' | 'tool_failed' }>
export type ResearchToolStep = AgentToolStep & { interrupted?: boolean }
export type StreamingTurn = {
  runId?: string | null
  progressEnd?: number
  question: string
  answer: string
  citations: AgentCitation[]
  toolSteps: ResearchToolStep[]
  canvasPatches: AgentResearchMapPatch[]
  startedAt: number
  interrupted?: boolean
  failure?: string
  creditsDepleted?: boolean
}

export type StreamingTurnAction =
  | Pick<Extract<AgentEvent, { type: 'turn_started' }>, 'type' | 'run_id'>
  | Extract<AgentEvent, { type: 'assistant_delta' | 'citation_added' | 'canvas_patch' }>
  | { type: 'turn_replayed' }
  | { type: 'tool_steps_updated'; toolSteps: ResearchToolStep[]; captureProgress: boolean }
  | { type: 'turn_completed' }
  | { type: 'turn_interrupted'; toolSteps: ResearchToolStep[] }
  | { type: 'turn_failed'; failure: string | undefined; creditsDepleted: boolean }
  | { type: 'transport_failed'; failure: string }

/** Fold only the streaming snapshot. The caller owns event order, generation and side effects. */
export function reduceStreamingTurn(turn: StreamingTurn | null, action: StreamingTurnAction): StreamingTurn | null {
  if (!turn) return turn
  switch (action.type) {
    case 'turn_started':
      return { ...turn, runId: action.run_id }
    case 'turn_replayed':
      return { ...turn, answer: '', citations: [], toolSteps: [], canvasPatches: [] }
    case 'tool_steps_updated':
      // Text before a tool starts is a stage note; final paragraphs remain intact.
      return { ...turn, toolSteps: action.toolSteps, progressEnd: action.captureProgress ? turn.answer.length : turn.progressEnd }
    case 'assistant_delta':
      return { ...turn, answer: turn.answer + action.delta }
    case 'citation_added':
      return { ...turn, answer: action.citation.deleted ? DELETED_MATERIAL_ANSWER : turn.answer, citations: [...turn.citations, action.citation] }
    case 'canvas_patch':
      return { ...turn, canvasPatches: [...turn.canvasPatches, action.patch] }
    case 'turn_completed':
      return null
    case 'turn_interrupted':
      return { ...turn, interrupted: true, toolSteps: action.toolSteps, failure: undefined }
    case 'turn_failed':
      return { ...turn, interrupted: true, failure: action.failure, creditsDepleted: action.creditsDepleted }
    case 'transport_failed':
      return { ...turn, failure: action.failure }
  }
}

// Labels also cover historical traces created before workspace tool scopes were
// narrowed; displaying them does not make those tools callable from /agent.
export const toolLabels: Record<string, string> = {
  search_knowledge: '检索知识库',
  read_knowledge_entry: '读取知识条目',
  read_sources: '读取来源',
  browse_knowledge_directory: '浏览知识目录',
  search_research_materials: '检索研究材料',
  read_research_material_context: '读取研究材料原文',
  search_web: '搜索公开网页',
  read_web_page: '读取网页正文',
  ask_research_question: '讨论研究下一步',
  update_research_map: '更新研究地图',
  propose_start_research: '整理研究起点',
  get_research_workflow_state: '读取研究进度',
  start_theory_matching: '启动理论匹配',
  save_confirmed_theory_plan: '保存已确认理论方案',
  read_research_document: '读取研究文档',
  propose_document_revision: '整理文档修订提议',
  propose_document_creation: '整理文档创建提议',
}

export function formatToolPayload(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(formatToolPayload).filter(Boolean).join(' · ') || null
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => {
        const label = formatToolPayload(item)
        return label ? `${key}: ${label}` : null
      })
      .filter(Boolean)
      .join(' · ') || null
  }
  return null
}

export function reduceToolSteps(steps: ResearchToolStep[], event: AgentToolEvent): ResearchToolStep[] {
  if (event.type === 'tool_started') {
    const id = event.call_id || `${event.tool}:${steps.filter((step) => step.tool === event.tool).length + 1}`
    const next: ResearchToolStep = {
      id,
      tool: event.tool,
      label: toolLabels[event.tool] || event.tool,
      status: 'running',
      input: event.input,
      detail: event.detail,
    }
    const existing = steps.findIndex((step) => step.id === id)
    return existing < 0 ? [...steps, next] : steps.map((step, index) => index === existing ? next : step)
  }

  const index = event.call_id
    ? steps.findIndex((step) => step.id === event.call_id)
    : steps.findLastIndex((step) => step.tool === event.tool && step.status === 'running')
  const existing = index >= 0 ? steps[index] : undefined
  const next: ResearchToolStep = {
    id: existing?.id || event.call_id || `${event.tool}:${steps.length + 1}`,
    tool: event.tool,
    label: existing?.label || toolLabels[event.tool] || event.tool,
    status: event.type === 'tool_failed' ? 'failed' : 'completed',
    input: existing?.input ?? (event.type === 'tool_failed' ? event.input : undefined),
    output: event.type === 'tool_finished' ? event.output : existing?.output,
    detail: event.type === 'tool_failed'
      ? event.detail || event.message
      : event.detail || formatToolPayload(event.output),
  }
  return index < 0 ? [...steps, next] : steps.map((step, stepIndex) => stepIndex === index ? next : step)
}

export function attachLocalToolSteps(conversation: AgentConversation, steps: ResearchToolStep[]): AgentConversation {
  if (!steps.length || !conversation.turns.length) return conversation
  const lastIndex = conversation.turns.length - 1
  const lastTurn = conversation.turns[lastIndex]
  const existingIds = new Set((lastTurn.tool_traces ?? []).map((trace) => trace.call_id))
  const localTraces: AgentToolTrace[] = steps
    .filter((step) => !existingIds.has(step.id))
    .map((step) => ({
      tool: step.tool,
      phase: step.status === 'failed' ? 'failed' : 'finished',
      call_id: step.id,
      input: step.input && typeof step.input === 'object' && !Array.isArray(step.input)
        ? step.input as Record<string, unknown>
        : null,
      output: step.output,
      detail: step.detail,
      error: step.status === 'failed' ? 'tool_failed' : null,
    }))
  if (!localTraces.length) return conversation
  return {
    ...conversation,
    turns: conversation.turns.map((turn, index) => index === lastIndex
      ? { ...turn, tool_traces: [...(turn.tool_traces ?? []), ...localTraces] }
      : turn),
  }
}

export function interruptedSteps(steps: ResearchToolStep[], locale: AppLocale) {
  return steps.map((step) => step.status === 'running'
    ? { ...step, status: 'failed' as const, interrupted: true, detail: locale === 'en-US' ? 'Stopped' : '已停止' }
    : step)
}

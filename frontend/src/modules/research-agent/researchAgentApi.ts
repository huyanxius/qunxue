import {
  confirmAgentResearchStart,
  deleteAgentConversation as deleteConversationRequest,
  editAgentCanvasNode,
  getAgentConversation as getConversationRequest,
  getAgentResearchJourney,
  listAgentConversations as listConversationsRequest,
  stopAgentRun as stopRequest,
  updateAgentConversation,
  type AgentCanvasNodeEditRequest,
} from '../../api/generated'
import { apiClient, openApiStream } from '../../api/client'
import { ApiRequestError } from '../../api/error'
import type {
  AgentResearchJourneyResponse,
  AgentRunStopResponse,
  AgentTurnRequest as AgentTurnRequestDto,
  AgentTurnResponse as AgentTurnResponseDto,
} from '../../api/generated'
import type {
  AgentCitation,
  AgentConversation,
  AgentConversationSummary,
  AgentEvent,
  AgentResearchMapPatch,
  AgentTheoryPlanPresentation,
  AgentTurn,
  AgentTurnRequest,
  AgentRunStopResult,
  PresentedTheoryConfirmation,
} from './model'
import type { ResearchStartJourney } from './researchStart'

function toResearchStartJourney(response: AgentResearchJourneyResponse): ResearchStartJourney {
  return {
    conversationId: response.conversation_id,
    status: response.status,
    taskId: response.task_id,
    proposal: response.proposal
      ? {
          proposalId: response.proposal.proposal_id,
          phenomenon: response.proposal.phenomenon,
          researchIntent: response.proposal.research_intent,
          context: response.proposal.context,
          version: response.proposal.version,
          status: response.proposal.status,
        }
      : null,
    knowledgeReleaseId: response.proposal?.knowledge_release_id ?? response.navigation?.knowledge_release_id ?? null,
    // 文件上传也会绑定草稿任务；只有已确认现象才允许跳过研究起点提案。
    phenomenonConfirmed: Boolean(response.navigation?.phenomenon_summary),
    resumePath: response.navigation?.resume_path ?? null,
  }
}

export function parseAgentEventStream(stream: string): AgentEvent[] {
  const events: AgentEvent[] = []
  for (const block of stream.split(/\n\n+/)) {
    const eventName = block.match(/^event:\s*(.+)$/m)?.[1]
    const data = block.match(/^data:\s*(.+)$/m)?.[1]
    if (!eventName || !data) continue
    const payload: unknown = JSON.parse(data)
    if (!isRecord(payload)) continue
    if (eventName === 'agent_status' && (payload.status === 'thinking' || payload.status === 'answering')) {
      events.push({ type: eventName, status: payload.status })
    } else if (eventName === 'tool_started' && typeof payload.tool === 'string') {
      const event: Extract<AgentEvent, { type: 'tool_started' }> = {
        type: eventName,
        tool: payload.tool,
        call_id: typeof payload.call_id === 'string' ? payload.call_id : null,
        detail: typeof payload.detail === 'string' ? payload.detail : null,
      }
      if ('input' in payload || 'arguments' in payload) {
        event.input = payload.input ?? payload.arguments
      }
      events.push(event)
    } else if (eventName === 'tool_finished' && typeof payload.tool === 'string') {
      const event: Extract<AgentEvent, { type: 'tool_finished' }> = {
        type: eventName,
        tool: payload.tool,
        call_id: typeof payload.call_id === 'string' ? payload.call_id : null,
        detail: typeof payload.detail === 'string' ? payload.detail : null,
      }
      if ('output' in payload) event.output = payload.output
      events.push(event)
    } else if (eventName === 'tool_failed' && typeof payload.tool === 'string') {
      const event: Extract<AgentEvent, { type: 'tool_failed' }> = {
        type: eventName,
        tool: payload.tool,
        call_id: typeof payload.call_id === 'string' ? payload.call_id : null,
        message: String(payload.message ?? payload.detail ?? payload.error ?? '工具调用失败'),
        error_code: typeof payload.error_code === 'string' ? payload.error_code : null,
        detail: typeof payload.detail === 'string' ? payload.detail : null,
      }
      if ('input' in payload) event.input = payload.input
      events.push(event)
    } else if (eventName === 'assistant_delta' && typeof payload.delta === 'string') {
      events.push({ type: eventName, delta: payload.delta })
    } else if (eventName === 'research_ask' && typeof payload.question === 'string' && Array.isArray(payload.options)) {
      events.push({
        type: eventName,
        question: payload.question,
        options: payload.options.filter((item): item is string => typeof item === 'string'),
      })
    } else if (eventName === 'research_plan' && typeof payload.title === 'string' && Array.isArray(payload.steps)) {
      events.push({
        type: eventName,
        title: payload.title,
        steps: payload.steps.filter((item): item is string => typeof item === 'string'),
      })
    } else if (eventName === 'research_step' && typeof payload.step === 'string') {
      events.push({ type: eventName, step: payload.step, status: typeof payload.status === 'string' ? payload.status : undefined })
    } else if (eventName === 'research_result') {
      events.push({
        type: eventName,
        summary: typeof payload.summary === 'string' ? payload.summary : undefined,
        knowledge_count: typeof payload.knowledge_count === 'number' ? payload.knowledge_count : undefined,
        web_count: typeof payload.web_count === 'number' ? payload.web_count : undefined,
      })
    } else if (eventName === 'research_waiting' && typeof payload.run_id === 'string' && (payload.state === 'awaiting_clarification' || payload.state === 'awaiting_plan_confirmation')) {
      events.push({
        type: eventName,
        run_id: payload.run_id,
        state: payload.state,
        title: typeof payload.title === 'string' ? payload.title : undefined,
        question: typeof payload.question === 'string' ? payload.question : undefined,
        options: Array.isArray(payload.options) ? payload.options.filter((item): item is string => typeof item === 'string') : undefined,
        steps: Array.isArray(payload.steps) ? payload.steps.filter((item): item is string => typeof item === 'string') : undefined,
        prompt: typeof payload.prompt === 'string' ? payload.prompt : undefined,
        selected_intent: typeof payload.selected_intent === 'string' ? payload.selected_intent : undefined,
      })
    } else if (eventName === 'citation_added' && payload.citation_id) {
      events.push({ type: eventName, citation: payload as unknown as AgentCitation })
    } else if (eventName === 'canvas_patch' && isResearchMapPatch(payload)) {
      events.push({ type: eventName, patch: payload })
    } else if (eventName === 'turn_started' && payload.conversation_id && payload.run_id) {
      events.push({
        type: eventName,
        conversation_id: String(payload.conversation_id),
        run_id: String(payload.run_id),
        replayed: payload.replayed === true,
        ...(payload.runtime_mode === 'mock' || payload.runtime_mode === 'base' || payload.runtime_mode === 'sft'
          ? { runtime_mode: payload.runtime_mode }
          : {}),
      })
    } else if (eventName === 'turn_completed' && isRecord(payload.conversation)
      && typeof payload.conversation.conversation_id === 'string' && payload.conversation.conversation_id
      && Array.isArray(payload.conversation.turns)) {
      events.push({
        type: eventName,
        conversation: readCompletedPresentations(payload.conversation as LegacyAgentConversation),
        knowledge_release_id: String(payload.knowledge_release_id ?? ''),
      })
    } else if (eventName === 'turn_interrupted') {
      events.push({
        type: eventName,
        code: String(payload.code ?? 'interrupted'),
        message: String(payload.message ?? '已停止生成。'),
      })
    } else if (eventName === 'turn_failed') {
      events.push({
        type: eventName,
        code: String(payload.code ?? 'agent_unavailable'),
        message: String(payload.message ?? 'Agent 暂时无法完成回答。'),
      })
    }
  }
  return events
}

function isResearchMapPatch(value: Record<string, unknown>): value is AgentResearchMapPatch {
  return value.schema_version === 1
    && Array.isArray(value.nodes)
    && Array.isArray(value.relations)
    && Array.isArray(value.remove_node_ids)
    && Array.isArray(value.remove_relation_ids)
    && value.nodes.every(isResearchMapNode)
    && value.relations.every(isResearchMapRelation)
    && value.remove_node_ids.every((id) => typeof id === 'string' && id.length > 0)
    && value.remove_relation_ids.every((id) => typeof id === 'string' && id.length > 0)
}

const researchNodeKinds = new Set(['question', 'theory', 'claim', 'evidence', 'gap', 'synthesis'])
const researchNodeStatuses = new Set(['developing', 'grounded', 'open', 'verified', 'challenged', 'complete'])
const researchRelationKinds = new Set(['explains', 'supports', 'challenges', 'derives', 'refines'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

type PresentationDto = NonNullable<AgentTurnResponseDto['theory_plan_presentation']>
type LegacyAgentTurn = Omit<AgentTurn, 'theory_plan_presentation'>
type LegacyAgentConversation = Omit<AgentConversation, 'turns'> & { turns: LegacyAgentTurn[] }
const presentationUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function isPresentationUuid(value: unknown): value is string {
  return typeof value === 'string' && presentationUuid.test(value)
}

function readPresentation(value: unknown, turnId: string): AgentTheoryPlanPresentation | undefined {
  if (!isRecord(value)) return
  const {
    proposal_id, proposal_hash, source_run_id, source_turn_id, match_run_id,
    match_snapshot_version, knowledge_release_id,
  } = value
  if (!isPresentationUuid(proposal_id) || !isPresentationUuid(source_run_id)
    || !isPresentationUuid(match_run_id) || !isPresentationUuid(source_turn_id)
    || source_turn_id !== turnId
    || typeof proposal_hash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(proposal_hash)
    || typeof match_snapshot_version !== 'number' || !Number.isSafeInteger(match_snapshot_version)
    || match_snapshot_version < 1
    || typeof knowledge_release_id !== 'string' || !knowledge_release_id.length) return
  return {
    proposal_id, proposal_hash, source_run_id, source_turn_id, match_run_id,
    match_snapshot_version, knowledge_release_id,
  } satisfies PresentationDto
}

function readCompletedPresentations(conversation: LegacyAgentConversation): AgentConversation {
  // Older summary-only readbacks have no completed turn to decode.
  if (!Array.isArray(conversation.turns)) return conversation
  return {
    ...conversation,
    turns: conversation.turns.map((value: unknown): AgentTurn => {
      // Keep legacy conversation fields intact; only the optional turn-level
      // reference is decoded. A tool trace is never a fallback for it.
      if (!isRecord(value) || !Object.hasOwn(value, 'theory_plan_presentation')) return value as LegacyAgentTurn
      const { theory_plan_presentation: raw, ...rest } = value
      const turn = rest as LegacyAgentTurn
      const presentation = raw === null ? null : readPresentation(raw, turn.turn_id)
      return presentation === undefined ? turn : { ...turn, theory_plan_presentation: presentation }
    }),
  }
}

function theoryConfirmationPath(conversationId: string) {
  return '/api/agent/conversations/' + encodeURIComponent(conversationId) + '/theory-plan-confirmation-receipts'
}

export async function readTheoryConfirmationCapability(
  conversationId: string, taskId: string, signal?: AbortSignal,
): Promise<{ enabled: boolean; applyEnabled: boolean }> {
  const response = await openApiStream(theoryConfirmationPath(conversationId) + '/capability?'
    + new URLSearchParams({ task_id: taskId }), { method: 'GET', signal, cache: 'no-store' })
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined)
    throw new ApiRequestError('暂时无法核对当前确认入口。', response.status)
  }
  const raw: unknown = await response.json()
  signal?.throwIfAborted()
  if (!isRecord(raw) || typeof raw.enabled !== 'boolean'
    || (raw.apply_enabled !== undefined && typeof raw.apply_enabled !== 'boolean')
    || (raw.apply_enabled === true && !raw.enabled)) throw new Error('暂时无法核对当前确认入口。')
  return { enabled: raw.enabled, applyEnabled: raw.apply_enabled === true }
}

export async function confirmPresentedTheoryPlan(
  command: PresentedTheoryConfirmation, signal?: AbortSignal,
): Promise<{ kind: 'recorded'; receiptId: string; confirmedAt: string }
  | { kind: 'rejected'; status: number }> {
  const response = await openApiStream(theoryConfirmationPath(command.conversationId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': command.idempotencyKey },
    body: JSON.stringify({ task_id: command.taskId, message: '确认', shown: command.shown }),
    signal,
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined)
    return { kind: 'rejected', status: response.status }
  }
  const raw: unknown = await response.json()
  signal?.throwIfAborted()
  if ((response.status !== 200 && response.status !== 201) || !isRecord(raw)
    || !isPresentationUuid(raw.receipt_id)
    || typeof raw.confirmed_at !== 'string' || !Number.isFinite(Date.parse(raw.confirmed_at))
    || raw.revoked_at !== null) throw new Error('暂时无法核对这次确认，请重试。')
  return { kind: 'recorded', receiptId: raw.receipt_id, confirmedAt: raw.confirmed_at }
}

export async function applyTheoryPlanConfirmationReceipt(
  command: Pick<PresentedTheoryConfirmation, 'conversationId' | 'taskId' | 'idempotencyKey'> & { receiptId: string },
  signal?: AbortSignal,
): Promise<{ kind: 'applied'; theoryPlanId: string } | { kind: 'rejected'; status: number }> {
  const response = await openApiStream(theoryConfirmationPath(command.conversationId)
    + '/' + encodeURIComponent(command.receiptId) + '/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': command.idempotencyKey },
    body: JSON.stringify({ task_id: command.taskId }),
    signal,
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined)
    return { kind: 'rejected', status: response.status }
  }
  const raw: unknown = await response.json()
  signal?.throwIfAborted()
  if ((response.status !== 200 && response.status !== 201) || !isRecord(raw)
    || raw.receipt_id !== command.receiptId || !isPresentationUuid(raw.theory_plan_id)) {
    throw new Error('暂时无法核对正式方案，请重试。')
  }
  return { kind: 'applied', theoryPlanId: raw.theory_plan_id }
}

function isResearchMapNode(value: unknown): boolean {
  return isRecord(value)
    && typeof value.id === 'string'
    && value.id.length > 0
    && typeof value.kind === 'string'
    && researchNodeKinds.has(value.kind)
    && typeof value.title === 'string'
    && value.title.length > 0
    && (value.summary === undefined || value.summary === null || typeof value.summary === 'string')
    && typeof value.status === 'string'
    && researchNodeStatuses.has(value.status)
    && Array.isArray(value.citation_ids)
    && value.citation_ids.every((id) => typeof id === 'string' && id.length > 0)
}

function isResearchMapRelation(value: unknown): boolean {
  return isRecord(value)
    && typeof value.id === 'string'
    && value.id.length > 0
    && typeof value.source === 'string'
    && value.source.length > 0
    && typeof value.target === 'string'
    && value.target.length > 0
    && typeof value.relation === 'string'
    && researchRelationKinds.has(value.relation)
    && (value.label === undefined || value.label === null || typeof value.label === 'string')
}

export async function listAgentConversations(signal?: AbortSignal): Promise<AgentConversationSummary[]> {
  const { data, error, response } = await listConversationsRequest({ client: apiClient, parseAs: 'json', signal })
  signal?.throwIfAborted()
  if (!response) throw error
  if (!response.ok) throw new Error('无法加载对话记录')
  if (data === undefined) throw error
  return data.items
}

export async function getAgentConversation(
  conversationId: string,
  signal?: AbortSignal,
): Promise<AgentConversation> {
  const { data, error, response } = await getConversationRequest({
    client: apiClient,
    path: { conversation_id: conversationId },
    parseAs: 'json',
    signal,
  })
  signal?.throwIfAborted()
  if (!response) throw error
  if (!response.ok) throw new Error('无法加载这段对话')
  if (data === undefined) throw error
  return readCompletedPresentations(data as LegacyAgentConversation)
}

export async function renameAgentConversation(conversationId: string, title: string): Promise<AgentConversationSummary> {
  const key = globalThis.crypto.randomUUID?.()
    ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  const { data, error, response } = await updateAgentConversation({
    client: apiClient,
    path: { conversation_id: conversationId },
    headers: { 'Idempotency-Key': key },
    body: { title },
    parseAs: 'json',
  })
  if (!response) throw error
  if (!response.ok) throw new Error(response.status === 404 ? '这段对话不存在或无权访问。' : '对话名称修改失败')
  if (data === undefined) throw error
  return data
}

export async function deleteAgentConversation(conversationId: string): Promise<void> {
  const { error, response } = await deleteConversationRequest({
    client: apiClient,
    path: { conversation_id: conversationId },
    headers: { 'Idempotency-Key': `delete-agent-conversation:${conversationId}` },
    parseAs: 'stream',
  })
  if (!response) throw error
  if (!response.ok) throw new Error(response.status === 404 ? '这段对话不存在或无权访问。' : '对话删除失败')
}

export async function getResearchStartJourney(
  conversationId: string,
  signal?: AbortSignal,
): Promise<ResearchStartJourney> {
  const { data, error, response } = await getAgentResearchJourney({
    client: apiClient,
    path: { conversation_id: conversationId },
    parseAs: 'json',
    signal,
  })
  signal?.throwIfAborted()
  if (!response) throw error
  if (!response.ok) throw new Error(response.status === 404
    ? '这段研究对话不存在或无权访问。'
    : '无法恢复这次研究的建立状态')
  if (data === undefined) throw error
  return toResearchStartJourney(data)
}

export async function confirmResearchStartProposal(
  request: {
    proposalId: string
    expectedVersion: number
    phenomenon: string
    researchIntent: string | null
    context: string | null
    idempotencyKey: string
  },
  signal?: AbortSignal,
): Promise<ResearchStartJourney> {
  const { data, error, response } = await confirmAgentResearchStart({
    client: apiClient,
    path: { proposal_id: request.proposalId },
    headers: { 'Idempotency-Key': request.idempotencyKey },
    body: {
      expected_version: request.expectedVersion,
      phenomenon: request.phenomenon,
      research_intent: request.researchIntent,
      context: request.context,
    },
    parseAs: 'json',
    signal,
  })
  signal?.throwIfAborted()
  if (!response) throw error
  if (response.status === 409) throw new Error('研究状态已更新，请重新加载后继续。')
  if (!response.ok) throw new Error('研究暂时未能建立，你的内容已保留。')
  if (data === undefined) throw error
  return toResearchStartJourney(data)
}

class AgentStreamEndedEarly extends Error {}

async function streamAgentTurnOnce(
  payload: AgentTurnRequest & { idempotencyKey: string },
  deliver: (event: AgentEvent) => boolean,
  signal?: AbortSignal,
): Promise<void> {
  const response = await openApiStream('/api/agent/turns', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream',
      'Idempotency-Key': payload.idempotencyKey,
    },
    body: JSON.stringify({
      conversation_id: payload.conversation_id,
      message: payload.message,
      mode: payload.mode ?? 'standard',
      workspace: payload.workspace ?? 'agent',
      web_search: payload.web_search ?? false,
      task_id: payload.task_id ?? null,
      document_id: payload.document_id ?? null,
      section_id: payload.section_id ?? null,
      document_version: payload.document_version ?? null,
      theory_plan_id: payload.theory_plan_id ?? null,
      material_ids: payload.material_ids ?? [],
      reference_knowledge_base_id: payload.reference_knowledge_base_id ?? null,
      deep_research_run_id: payload.deep_research_run_id ?? null,
      deep_research_action: payload.deep_research_action ?? null,
      deep_research_selection: payload.deep_research_selection ?? null,
    } satisfies AgentTurnRequestDto),
    signal,
  })
  if (!response.ok) {
    // The gateway error body is not part of the SSE protocol. Do not wait for EOF.
    void response.body?.cancel().catch(() => undefined)
    const { status } = response
    if (status === 401 || status === 403) throw new ApiRequestError('登录状态已失效，请重新登录后继续研究。', status)
    if (status === 422) throw new ApiRequestError('问题长度或格式不符合要求，请修改后重试。', status)
    const retryAfter = status === 429 ? response.headers.get('Retry-After') ?? undefined : undefined
    throw new ApiRequestError('Agent 暂时无法连接', status, { retryAfter })
  }
  if (!response.body) throw new Error('Agent 暂时无法连接')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let reachedEof = false
  let canceled = false
  const cancelReader = () => {
    if (canceled) return
    canceled = true
    void reader.cancel(signal?.reason).catch(() => undefined)
  }
  signal?.addEventListener('abort', cancelReader, { once: true })
  try {
    while (!reachedEof) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      reachedEof = done
      signal?.throwIfAborted()
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done })
      const blocks = buffer.split(/\n\n+/)
      buffer = blocks.pop() ?? ''
      for (const block of blocks) {
        // The server emits all turn data before the terminal frame. Do not
        // wait for proxy EOF or interpret bytes that trail a settled turn.
        if (parseAgentEventStream(block).some(deliver)) return
      }
    }
    if (buffer.trim() && parseAgentEventStream(buffer).some(deliver)) return
    throw new AgentStreamEndedEarly('Agent 流在完成前中断，请重试。')
  } finally {
    // Cancel without waiting on the network and release our reader even on error.
    signal?.removeEventListener('abort', cancelReader)
    if (!reachedEof) cancelReader()
    reader.releaseLock()
  }
}

export async function streamAgentTurn(
  payload: AgentTurnRequest & { idempotencyKey: string },
  onEvent: (event: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted()
    let terminalSeen = false
    let subscriberFailed = false
    try {
      await streamAgentTurnOnce(payload, (event) => {
        signal?.throwIfAborted()
        terminalSeen = event.type === 'turn_completed' || event.type === 'turn_interrupted'
          || event.type === 'turn_failed' || event.type === 'research_waiting'
        try {
          onEvent(event)
        } catch (cause: unknown) {
          // Consumer code can throw TypeError too; it is not a failed connection.
          subscriberFailed = true
          throw cause
        }
        return terminalSeen
      }, signal)
      return
    } catch (cause: unknown) {
      if (terminalSeen || subscriberFailed) throw cause
      signal?.throwIfAborted()
      if ((cause as { name?: string } | null)?.name === 'AbortError') throw cause
      const recoverable = cause instanceof TypeError || cause instanceof AgentStreamEndedEarly
      if (!recoverable || attempt >= 3) throw cause
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          globalThis.clearTimeout(timeout)
          reject(signal?.reason)
        }
        const timeout = globalThis.setTimeout(() => {
          signal?.removeEventListener('abort', abort)
          resolve()
        }, 250 * 2 ** attempt)
        signal?.addEventListener('abort', abort, { once: true })
      })
    }
  }
}

export async function stopAgentRun(runId: string, options: { keepalive?: boolean } = {}): Promise<AgentRunStopResult> {
  const key = globalThis.crypto?.randomUUID?.() ?? `stop-agent-run:${runId}`
  for (let attempt = 0; ; attempt += 1) {
    const { error, response } = await stopRequest({
      client: apiClient,
      path: { run_id: runId },
      headers: { 'Idempotency-Key': key },
      ...(options.keepalive ? { keepalive: true } : {}),
      // Decode ordinary JSON ourselves; the historical bare 204 has no body.
      parseAs: 'stream',
    })
    if (!response) throw error
    if (!response.ok) throw new Error('无法暂停当前回答，请重试暂停。')
    // Older releases returned 204; retain compatibility during a rolling deployment.
    const result: AgentRunStopResult = response.status === 204
      ? { run_id: runId, status: 'interrupted', cancel_requested: true }
      : await response.json() as AgentRunStopResponse
    if (result.status !== 'running' || options.keepalive) return result
    if (attempt >= 39) throw new Error('暂停仍未确认，请重试暂停。')
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 250))
  }
}

export async function saveCanvasNode(conversationId: string, nodeId: string, body: AgentCanvasNodeEditRequest): Promise<AgentConversation> {
  const result = await editAgentCanvasNode({ client: apiClient, headers: { 'Idempotency-Key': crypto.randomUUID() }, path: { conversation_id: conversationId, node_id: nodeId }, body })
  if (!result.data) {
    throw new Error(result.response.status === 409 ? '卡片已在另一处更新。你的草稿仍保留，请载入最新版本后核对。' : '卡片未保存，请检查连接后重试。')
  }
  return readCompletedPresentations(result.data as LegacyAgentConversation)
}

import { apiClient } from '../../api/client'
import { createMultipartBody, supportsNativeMultipart } from '../../api/multipart'
import {
  prepareAgentMaterialContext as prepareAgentMaterialContextRequest,
  listAgentMaterials as listAgentMaterialsRequest,
  deleteResearchMaterial as deleteResearchMaterialRequest,
  getResearchMaterial as getResearchMaterialRequest,
  getResearchMaterialIngestion as getResearchMaterialIngestionRequest,
  getResearchMaterialSegment as getResearchMaterialSegmentRequest,
  listResearchMaterials as listResearchMaterialsRequest,
  reparseResearchMaterial as reparseResearchMaterialRequest,
  searchResearchMaterials as searchResearchMaterialsRequest,
  uploadResearchMaterial as uploadResearchMaterialRequest,
  type ListResearchMaterialsErrors,
  type ListResearchMaterialsResponse,
  type ListResearchMaterialsResponses,
  type ResearchMaterialLocatorResponse,
  type ResearchMaterialSearchHitResponse,
  type ResearchMaterialSegmentResponse,
} from '../../api/generated'
import {
  normalizeResearchMaterial,
  normalizeResearchMaterialList,
  normalizeResearchMaterialRows,
  normalizeResearchMaterialSegment,
  normalizeResearchMaterialSearchHit,
  normalizeResearchMaterialSearchResult,
  type MaterialListCanonicalKey,
  type MaterialLocatorCanonicalKey,
  type MaterialMetadataCanonicalKey,
  type MaterialSegmentCanonicalKey,
  type ResearchMaterial,
  type ResearchMaterialKind,
  type ResearchMaterialIngestionStatus,
  type ResearchMaterialList,
  type ResearchMaterialLocator,
  type ResearchMaterialRow,
  type ResearchMaterialSegment,
  type ResearchMaterialSearchResult,
} from './researchMaterialsModel'

/**
 * Module-facing errors keep the UI independent of generated transport shapes.
 * A zero status means the request failed before a server response existed.
 */
export class ResearchMaterialsApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ResearchMaterialsApiError'
    this.status = status
  }
}

type GeneratedResult<T> = {
  readonly data?: T
  readonly error?: unknown
  readonly response?: Response
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function errorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return error
  const raw = record(error)
  const nested = record(raw.error)
  const detail = raw.detail
  if (typeof nested.message === 'string' && nested.message.trim()) return nested.message
  if (typeof raw.message === 'string' && raw.message.trim()) return raw.message
  if (typeof detail === 'string' && detail.trim()) return detail
  if (Array.isArray(detail)) {
    const first = record(detail[0])
    if (typeof first.msg === 'string' && first.msg.trim()) return first.msg
  }
  return fallback
}

function isAbortError(error: unknown): boolean {
  return record(error).name === 'AbortError'
}

function statusOf(result: GeneratedResult<unknown>): number {
  return result.response?.status ?? 0
}

function requireData<T>(result: GeneratedResult<T>, fallback: string): T {
  if (result.error !== undefined && result.error !== null) {
    if (isAbortError(result.error)) throw result.error
    throw new ResearchMaterialsApiError(errorMessage(result.error, fallback), statusOf(result))
  }
  if (result.data === undefined || result.data === null) {
    throw new ResearchMaterialsApiError(fallback, statusOf(result))
  }
  return result.data
}

function requireSuccess(result: GeneratedResult<unknown>, fallback: string): void {
  if (result.error !== undefined && result.error !== null) {
    if (isAbortError(result.error)) throw result.error
    throw new ResearchMaterialsApiError(errorMessage(result.error, fallback), statusOf(result))
  }
  // Generated clients normally expose an error for non-2xx responses. Keep a
  // defensive status check so custom clients cannot silently report success.
  if (result.response && !result.response.ok) {
    throw new ResearchMaterialsApiError(fallback, result.response.status)
  }
}

function idempotencyKey() {
  return globalThis.crypto?.randomUUID?.()
    ?? `research-material:${Date.now()}:${Math.random().toString(36).slice(2)}`
}

// Check the same nested decoder contract for every route that carries source
// text. Pick checks optional fields too, even when a missing field would fit.
type PositionKey = Exclude<MaterialLocatorCanonicalKey, 'section_path' | 'speaker'>
type LocatorPayload = Pick<ResearchMaterialLocatorResponse, MaterialLocatorCanonicalKey> &
  Partial<Record<PositionKey, number | null>> & {
    section_path: ResearchMaterialLocator['headingPath']
    speaker?: ResearchMaterialLocator['speaker']
  }
type SegmentPayload = Pick<ResearchMaterialSegmentResponse, MaterialSegmentCanonicalKey> & {
  locator: LocatorPayload
  text: ResearchMaterialSegment['text']
}
type MaterialPayload = Pick<ListResearchMaterialsResponse['items'][number], MaterialMetadataCanonicalKey> & {
  segments?: SegmentPayload[] | null
}
type MaterialListPayload = Omit<Pick<ListResearchMaterialsResponse, MaterialListCanonicalKey>, 'items'> & {
  items: MaterialPayload[]
}

async function readLegacyMaterialList(taskId: string, signal?: AbortSignal): Promise<MaterialListPayload> {
  const result = await listResearchMaterialsRequest({
    client: apiClient,
    path: { task_id: taskId },
    signal,
  })
  return requireData(result, '研究材料暂时无法加载。')
}

export async function listResearchMaterials(
  taskId: string,
  signal?: AbortSignal,
): Promise<ResearchMaterialList> {
  return normalizeResearchMaterialList(await readLegacyMaterialList(taskId, signal), taskId)
}

type MaterialRowList = { taskId: string; items: ResearchMaterialRow[] }

/** Same generated legacy operation, projected before it can enter the workbench's Query cache. */
export async function listResearchMaterialRows(taskId: string, signal: AbortSignal): Promise<MaterialRowList> {
  return normalizeResearchMaterialRows(await readLegacyMaterialList(taskId, signal), taskId)
}

export type ResearchMaterialPageCursor =
  | { readonly kind: 'next'; readonly value: string }
  | { readonly kind: 'end' }
  | { readonly kind: 'unsupported' }

export async function listResearchMaterialPage(
  taskId: string,
  cursor: string | null,
  signal: AbortSignal,
): Promise<MaterialRowList & { readonly cursor: ResearchMaterialPageCursor }> {
  // The opt-in query has no generated query fields: the route preserves old
  // unknown-parameter behavior. Reuse its generated response and shared client.
  const result = await apiClient.get<ListResearchMaterialsResponses, ListResearchMaterialsErrors>({
    url: '/api/research-tasks/{task_id}/materials',
    path: { task_id: taskId },
    query: { pagination: 'keyset-v1', cursor: cursor ?? undefined },
    signal,
  })
  const body: MaterialListPayload = requireData(result, '研究材料暂时无法加载。')
  const page = normalizeResearchMaterialRows(body, taskId)
  if (page.taskId !== taskId || page.items.some((item) => item.taskId !== taskId)) {
    throw new ResearchMaterialsApiError('研究材料不属于当前研究。', statusOf(result))
  }
  const value = result.response?.headers.get('X-Qunxue-Materials-Cursor')
  return {
    ...page,
    cursor: value === 'end' ? { kind: 'end' }
      : value && /^v1\.[A-Za-z0-9_-]{1,381}$/.test(value) ? { kind: 'next', value }
      : { kind: 'unsupported' },
  }
}

type MaterialIngestionObservation = {
  readonly ingestionStatus: ResearchMaterialIngestionStatus
  readonly ingestionJobId: string | null
  readonly errorCode: string | null
  readonly unavailableReason: string | null
}

export async function getMaterialIngestionState(
  taskId: string, materialId: string, signal: AbortSignal,
): Promise<MaterialIngestionObservation> {
  const result = await getResearchMaterialIngestionRequest({
    client: apiClient,
    path: { task_id: taskId, material_id: materialId },
    signal,
  })
  const item = requireData(result, '材料解析状态暂时无法加载。')
  if (item.material_id !== materialId) {
    throw new ResearchMaterialsApiError('解析状态不属于当前材料。', statusOf(result))
  }
  return {
    ingestionStatus: item.ingestion_status,
    ingestionJobId: item.ingestion_job_id,
    errorCode: item.error_code,
    unavailableReason: item.unavailable_reason,
  }
}

export async function getResearchMaterial(
  taskId: string,
  materialId: string,
  signal?: AbortSignal,
  parseId?: string | null,
): Promise<ResearchMaterial> {
  const result = await getResearchMaterialRequest({
    client: apiClient,
    path: { task_id: taskId, material_id: materialId },
    query: parseId ? { parse_id: parseId } : undefined,
    signal,
  })
  return normalizeResearchMaterial(requireData(result, '研究材料详情暂时无法加载。') satisfies MaterialPayload)
}

export async function getResearchMaterialSegment(
  taskId: string,
  materialId: string,
  segmentId: string,
  signal?: AbortSignal,
  parseId?: string | null,
): Promise<ResearchMaterialSegment> {
  const result = await getResearchMaterialSegmentRequest({
    client: apiClient,
    path: { task_id: taskId, material_id: materialId, segment_id: segmentId },
    query: parseId ? { parse_id: parseId } : undefined,
    signal,
  })
  return normalizeResearchMaterialSegment(
    requireData(result, '原文片段暂时无法加载。') satisfies SegmentPayload,
    materialId,
  )
}

export async function searchResearchMaterials(
  taskId: string,
  query: string,
  signal?: AbortSignal,
): Promise<ResearchMaterialSearchResult> {
  const result = await searchResearchMaterialsRequest({
    client: apiClient,
    path: { task_id: taskId },
    query: { q: query, limit: 50, offset: 0 },
    signal,
  })
  const value = requireData(result, '研究材料检索暂时不可用。')
  const payload = typeof value === 'object' && !Array.isArray(value) ? value : null
  const aliases: { taskId?: unknown } = record(payload)
  // Read canonical fields against the generated response; legacy aliases and
  // malformed values still go through the material model's runtime defaults.
  const items = Array.isArray(payload?.items) ? payload.items.map((value: ResearchMaterialSearchHitResponse) => {
    const hit = value && typeof value === 'object' && !Array.isArray(value) ? value : null
    const legacy: Partial<Record<
      'materialId' | 'parseId' | 'segmentId' | 'materialKind' | 'materialFormat', unknown
    >> = record(hit)
    return normalizeResearchMaterialSearchHit({
      materialId: hit?.material_id ?? legacy.materialId,
      parseId: hit?.parse_id ?? legacy.parseId,
      segmentId: hit?.segment_id ?? legacy.segmentId,
      title: hit?.title,
      materialKind: hit?.material_kind ?? legacy.materialKind,
      materialFormat: hit?.material_format ?? legacy.materialFormat,
      excerpt: hit?.excerpt,
      locator: hit?.locator satisfies LocatorPayload | undefined,
      score: hit?.score,
    })
  }) : []
  return normalizeResearchMaterialSearchResult({
    taskId: payload?.task_id ?? aliases.taskId,
    query: payload?.query,
    total: payload?.total,
    items,
  }, taskId)
}

export async function uploadResearchMaterial(
  taskId: string,
  file: File,
  materialKind: ResearchMaterialKind,
  signal?: AbortSignal,
  uploadRequestKey?: string,
): Promise<ResearchMaterial> {
  signal?.throwIfAborted()
  const multipart = supportsNativeMultipart([file]) ? undefined : await createMultipartBody([
    { name: 'file', file },
    { name: 'material_kind', value: materialKind },
    { name: 'defer_processing', value: 'true' },
  ])
  signal?.throwIfAborted()
  const result = await uploadResearchMaterialRequest({
    client: apiClient,
    path: { task_id: taskId },
    headers: {
      'Idempotency-Key': uploadRequestKey ?? idempotencyKey(),
      ...(multipart && { 'Content-Type': multipart.contentType }),
    },
    body: { file, material_kind: materialKind, defer_processing: true },
    ...(multipart && { bodySerializer: () => multipart.body }),
    signal,
  })
  return normalizeResearchMaterial(requireData(result, '研究材料上传失败。') satisfies MaterialPayload)
}

export async function reparseResearchMaterial(
  taskId: string,
  materialId: string,
  signal?: AbortSignal,
): Promise<ResearchMaterial> {
  const result = await reparseResearchMaterialRequest({
    client: apiClient,
    path: { task_id: taskId, material_id: materialId },
    headers: { 'Idempotency-Key': idempotencyKey() },
    signal,
  })
  return normalizeResearchMaterial(requireData(result, '研究材料重新解析失败。') satisfies MaterialPayload)
}

export async function deleteResearchMaterial(
  taskId: string,
  materialId: string,
  signal?: AbortSignal,
): Promise<void> {
  const result = await deleteResearchMaterialRequest({
    client: apiClient,
    path: { task_id: taskId, material_id: materialId },
    headers: { 'Idempotency-Key': `delete-research-material:${materialId}` },
    signal,
  })
  requireSuccess(result, '研究材料删除失败。')
}

export async function prepareAgentMaterialContext(conversationId: string | null, requestKey: string) {
  const result = await prepareAgentMaterialContextRequest({
    client: apiClient, body: { conversation_id: conversationId },
    headers: { 'Idempotency-Key': requestKey },
  })
  return requireData(result, '文件上传暂时不可用。')
}

export async function listAgentMaterials(signal?: AbortSignal): Promise<ResearchMaterial[]> {
  const items: ResearchMaterial[] = []
  for (let offset = 0; ; offset += 100) {
    const result = await listAgentMaterialsRequest({ client: apiClient, query: { offset, limit: 100 }, signal })
    const page: MaterialPayload[] = requireData(result, '文件列表暂时无法加载。').items
    items.push(...page.map(normalizeResearchMaterial))
    if (page.length < 100) return items
  }
}

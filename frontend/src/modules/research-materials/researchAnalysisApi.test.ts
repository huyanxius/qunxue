import { afterEach, describe, expect, it, vi } from 'vitest'

import type {
  CreateAnalysisAnnotationInput,
  CreateAnalysisCodeInput,
  CreateAnalysisMemoInput,
  ResearchAnalysisSnapshot,
} from './researchAnalysisModel'
import {
  attachAnalysisMemo,
  configureCodebookEntry,
  createAnalysisAnnotation,
  createAnalysisCode,
  createAnalysisMemo,
  createAnalysisTheme,
  decideAnalysisCode,
  decideAnalysisMemo,
  getAnalysisSnapshot,
  saveAnalysisCaseProfile,
  saveCaseThemeMatrixCell,
  setQualitativeMethod,
  transitionCodebookEntry,
} from './researchAnalysisApi'

afterEach(() => {
  vi.unstubAllGlobals()
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function requestOf(input: RequestInfo | URL, init?: RequestInit): Request {
  return input instanceof Request ? input : new Request(String(input), init)
}

const snapshot: ResearchAnalysisSnapshot = {
  task_id: 'task-1',
  annotations: [],
  codes: [],
  memos: [],
  comparisons: [],
}

describe('research analysis generated-client boundary', () => {
  it('loads the task analysis snapshot through the generated operation', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => json(snapshot))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getAnalysisSnapshot('task-1')).resolves.toEqual(snapshot)
    const request = requestOf(...fetchMock.mock.calls[0])
    expect(request.method).toBe('GET')
    expect(new URL(request.url).pathname).toBe('/api/research-tasks/task-1/analysis')
  })

  it('saves exact annotation offsets and keeps description and reflection separate', async () => {
    const payload: CreateAnalysisAnnotationInput = {
      material_id: 'material-1',
      parse_id: 'parse-1',
      segment_id: 'segment-1',
      quote_start: 1,
      quote_end: 3,
      annotation_kind: 'descriptive',
      note: '照护责任集中到姐姐',
      reflection: '需要避免把性别分工当作先验解释',
      case_label: '家庭 A',
      observed_at: '迁移后',
    }
    const created = {
      annotation_id: 'annotation-1', task_id: 'task-1', ...payload,
      quote: '😀乙', quote_hash: 'a'.repeat(64), segment_content_hash: 'b'.repeat(64),
      locator: { page: 4, section_path: [], paragraph: 12, line_start: null, line_end: null, char_start: null, char_end: null, block_index: null },
      created_at: '2026-08-30T00:00:00Z',
    }
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => json(created, 201))
    vi.stubGlobal('fetch', fetchMock)

    await expect(createAnalysisAnnotation('task-1', payload)).resolves.toEqual(created)
    const request = requestOf(...fetchMock.mock.calls[0])
    expect(request.method).toBe('POST')
    expect(request.headers.get('Idempotency-Key')).toMatch(/^research-analysis:/)
    expect(await request.json()).toEqual(payload)
  })

  it('creates user-authored codes and memos through generated operations', async () => {
    const code: CreateAnalysisCodeInput = {
      label: '照护责任重组',
      definition: '迁移后责任重新分配',
      annotation_ids: ['annotation-1'],
      rationale: '研究者核对原文后建立',
    }
    const memo: CreateAnalysisMemoInput = {
      title: '竞争解释',
      content: '经济资源差异也可能解释责任安排',
      memo_kind: 'analytic',
      annotation_ids: ['annotation-1'],
      code_ids: ['code-1'],
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      return new URL(request.url).pathname.endsWith('/codes')
        ? json({ code_id: 'code-1', ...code }, 201)
        : json({ memo_id: 'memo-1', ...memo }, 201)
    })
    vi.stubGlobal('fetch', fetchMock)

    await createAnalysisCode('task-1', code)
    await createAnalysisMemo('task-1', memo)
    const codeRequest = requestOf(...fetchMock.mock.calls[0])
    const memoRequest = requestOf(...fetchMock.mock.calls[1])
    expect(codeRequest.headers.get('Idempotency-Key')).toMatch(/^research-analysis:/)
    expect(memoRequest.headers.get('Idempotency-Key')).toMatch(/^research-analysis:/)
    expect(codeRequest.headers.get('Idempotency-Key')).not.toBe(memoRequest.headers.get('Idempotency-Key'))
    expect(await codeRequest.json()).toEqual(code)
    expect(await memoRequest.json()).toEqual(memo)
  })

  it('distinguishes synthesized failures from supplied messages without rewriting the server detail', async () => {
    const code = {
      label: '原文编码', definition: '保留原文', rationale: '保留依据', annotation_ids: ['annotation-1'],
    }
    const memo: CreateAnalysisMemoInput = {
      title: '原文备忘', content: '保留原文', memo_kind: 'reflexive', annotation_ids: ['annotation-1'], code_ids: ['code-1'],
    }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(json({ error: { message: '编码未保存。' } }, 409))
      .mockResolvedValueOnce(json({ message: '审阅者原文 · Do not rewrite' }, 422))
      .mockResolvedValueOnce(json({}, 503))
    vi.stubGlobal('fetch', fetchMock)

    await expect(createAnalysisCode('task-1', code)).rejects.toMatchObject({
      status: 503, message: '编码未保存。', usesFallback: true,
    })
    await expect(createAnalysisCode('task-1', code)).rejects.toMatchObject({
      status: 409, message: '编码未保存。', usesFallback: false,
    })
    await expect(createAnalysisMemo('task-1', memo)).rejects.toMatchObject({
      status: 422, message: '审阅者原文 · Do not rewrite', usesFallback: false,
    })
    await expect(getAnalysisSnapshot('task-1')).rejects.toMatchObject({
      status: 503, message: '质性分析记录暂时无法加载。', usesFallback: true,
    })
  })

  it('keeps fallback provenance and original request bodies for both codebook writes', async () => {
    const configure = {
      expected_version: 1, inclusion_rules: ['保留 · Include'], exclusion_rules: ['不纳入 · Exclude'], parent_code_id: 'parent',
      positive_example_annotation_ids: ['positive'], negative_example_annotation_ids: ['negative'],
    }
    const transition = {
      expected_version: 2, lifecycle: 'split' as const, related_code_ids: ['child-1', 'child-2'], reason: '作者原始理由',
    }
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(json({ error: { message: '代码本边界未保存。' } }, 409))
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(json({ message: '原始详情，勿译 · Raw detail' }, 422))
    vi.stubGlobal('fetch', fetchMock)

    await expect(configureCodebookEntry('task-1', 'code-1', configure)).rejects.toMatchObject({
      status: 503, usesFallback: true, message: '代码本边界未保存。',
    })
    await expect(configureCodebookEntry('task-1', 'code-1', configure)).rejects.toMatchObject({
      status: 409, usesFallback: false, message: '代码本边界未保存。',
    })
    await expect(transitionCodebookEntry('task-1', 'code-1', transition)).rejects.toMatchObject({
      status: 503, usesFallback: true, message: '代码本状态未保存。',
    })
    await expect(transitionCodebookEntry('task-1', 'code-1', transition)).rejects.toMatchObject({
      status: 422, usesFallback: false, message: '原始详情，勿译 · Raw detail',
    })
    const requests = fetchMock.mock.calls.map((call) => requestOf(...call))
    expect(requests.map((request) => request.method)).toEqual(['PUT', 'PUT', 'POST', 'POST'])
    for (const request of requests) expect(request.headers.get('Idempotency-Key')).toMatch(/^research-analysis:/)
    expect(await Promise.all(requests.map((request) => request.json()))).toEqual([configure, configure, transition, transition])
  })

  it('sends user candidate decisions with the visible CAS version and reason', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      return json({ id: new URL(request.url).pathname }, 200)
    })
    vi.stubGlobal('fetch', fetchMock)

    await decideAnalysisCode('task-1', 'code-1', { decision: 'confirmed', expected_version: 2, reason: '已核对原文' })
    await decideAnalysisMemo('task-1', 'memo-1', { decision: 'rejected', expected_version: 4, reason: '过度概括' })
    const codeRequest = requestOf(...fetchMock.mock.calls[0])
    const memoRequest = requestOf(...fetchMock.mock.calls[1])
    expect(new URL(codeRequest.url).pathname).toContain('/codes/code-1/decision')
    expect(await codeRequest.json()).toEqual({ decision: 'confirmed', expected_version: 2, reason: '已核对原文' })
    expect(new URL(memoRequest.url).pathname).toContain('/memos/memo-1/decision')
    expect(await memoRequest.json()).toEqual({ decision: 'rejected', expected_version: 4, reason: '过度概括' })
  })

  it('uses generated workspace operations for codebook, themes, memos, cases, matrix, and method', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      return json({ path: new URL(request.url).pathname, body: await request.clone().json() }, request.method === 'POST' ? 201 : 200)
    })
    vi.stubGlobal('fetch', fetchMock)

    await configureCodebookEntry('task-1', 'code-1', {
      expected_version: null,
      inclusion_rules: ['明确描述渠道'],
      exclusion_rules: ['只描述结果'],
      parent_code_id: null,
      positive_example_annotation_ids: ['annotation-1'],
      negative_example_annotation_ids: ['annotation-2'],
    })
    await createAnalysisTheme('task-1', {
      label: '制度资源的多重入口', central_concept: '正式与非正式入口并存。',
      code_ids: ['code-1'], annotation_ids: ['annotation-1', 'annotation-2'],
    })
    await attachAnalysisMemo('task-1', {
      memo_id: 'memo-1', target_kind: 'code', target_ref: 'code-1', annotation_ids: ['annotation-2'],
    })
    await saveAnalysisCaseProfile('task-1', {
      expected_version: null, case_ref: 'case-ref-1', display_label: '县城个案',
      attributes: [{ name: '地区', value: '县城' }], summary: '依靠邻里网络。',
      annotation_ids: ['annotation-2'], memo_ids: ['memo-1'],
    })
    await saveCaseThemeMatrixCell('task-1', {
      expected_version: null, case_profile_id: 'profile-1', subject_kind: 'theme', subject_id: 'theme-1',
      summary: '构成反例。', annotation_ids: ['annotation-2'], memo_ids: ['memo-1'],
      finding_kinds: ['counterexample'],
    })
    await setQualitativeMethod('task-1', { method: 'case_study', expected_version: null })

    const requests = fetchMock.mock.calls.map((call) => requestOf(...call))
    expect(requests.map((request) => request.method)).toEqual(['PUT', 'POST', 'POST', 'POST', 'PUT', 'PUT'])
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      '/api/research-tasks/task-1/analysis/workspace/codebook/code-1',
      '/api/research-tasks/task-1/analysis/workspace/themes',
      '/api/research-tasks/task-1/analysis/workspace/memo-links',
      '/api/research-tasks/task-1/analysis/workspace/cases',
      '/api/research-tasks/task-1/analysis/workspace/matrix-cell',
      '/api/research-tasks/task-1/analysis/workspace/method',
    ])
  })
})

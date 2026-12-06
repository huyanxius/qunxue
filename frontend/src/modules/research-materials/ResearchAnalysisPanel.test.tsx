import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppLocaleContext } from '../../i18n/appLocale'
import { ResearchAnalysisPanel } from './ResearchAnalysisPanel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function requestOf(input: RequestInfo | URL, init?: RequestInit): Request {
  return input instanceof Request ? input : new Request(String(input), init)
}

const material = {
  material_id: 'material-1', task_id: 'task-1', filename: '社区访谈.docx',
  media_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size_bytes: 2048, status: 'ready', version: 1, parse_version: 1,
  segment_count: 3, updated_at: '2026-08-29T00:00:00Z', error_code: null,
}

describe('ResearchAnalysisPanel', () => {
  it('updates the analysis-load fallback when language changes without restarting its requests', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/analysis')) return response({}, 503)
      if (path.endsWith('/research-cycle')) return response({ schema_version: 'research-cycle-v1', gaps: [] })
      return response({ items: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    const draw = (locale: 'en-US' | 'zh-CN') => (
      <AppLocaleContext.Provider value={{
        locale, setLocale: () => undefined, text: (zh, en) => locale === 'en-US' ? en : zh,
      }}>
        <ResearchAnalysisPanel taskId="task-1" />
      </AppLocaleContext.Provider>
    )
    const { rerender } = render(draw('en-US'))
    const panel = screen.getByRole('region', { name: 'Analysis' })
    expect(await within(panel).findByRole('alert')).toHaveTextContent('Analysis records could not be loaded.')
    const requests = fetchMock.mock.calls.length

    rerender(draw('zh-CN'))
    expect(within(screen.getByRole('region', { name: '分析' })).getByRole('alert')).toHaveTextContent('质性分析记录暂时无法加载。')
    expect(fetchMock).toHaveBeenCalledTimes(requests)
  })

  it('keeps the embedded coding workspace manual entry separate from the standalone localization', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/analysis')) return response({ task_id: 'task-1', annotations: [], codes: [], memos: [], comparisons: [] })
      if (path.endsWith('/research-cycle')) return response({ schema_version: 'research-cycle-v1', gaps: [] })
      return response({ items: [] })
    }))
    render(
      <AppLocaleContext.Provider value={{ locale: 'en-US', setLocale: () => undefined, text: (_zh, en) => en }}>
        <ResearchAnalysisPanel taskId="task-1" embedded />
      </AppLocaleContext.Provider>,
    )
    const panel = screen.getByRole('region', { name: '分析' })
    fireEvent.click(await within(panel).findByRole('button', { name: '写分析备忘' }))
    const composer = within(panel).getByRole('form', { name: '写分析备忘' })
    expect(within(composer).getByRole('option', { name: '方法备忘' })).toHaveValue('methodological')
  })

  it('keeps original codebook lifecycle requests and localizes the standalone saved receipt', async () => {
    const initialEntry = {
      code_id: 'code-1', version: 1, lifecycle: 'active', related_code_ids: [], revision_reason: '',
      inclusion_rules: ['作者规则'], exclusion_rules: ['作者排除规则'], parent_code_id: null,
      positive_example_annotation_ids: ['positive-1'], negative_example_annotation_ids: ['negative-1'],
    }
    let entry = initialEntry
    const code = {
      code_id: 'code-1', task_id: 'task-1', label: '原始条目 · Original', definition: '原始定义',
      status: 'confirmed', source: 'user', annotation_ids: [], rationale: '原始依据', version: 1,
    }
    const writes: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const path = new URL(request.url).pathname
      if (path.endsWith('/analysis/workspace/codebook/code-1/transition')) {
        expect(request.method).toBe('POST')
        expect(request.headers.get('Idempotency-Key')).toMatch(/^research-analysis:/)
        writes.push(await request.json())
        entry = { ...initialEntry, lifecycle: 'retired', version: 2, revision_reason: '作者判断 · Retain' }
        return response(entry)
      }
      if (path.endsWith('/analysis')) return response({
        task_id: 'task-1', annotations: [], codes: [code], memos: [], comparisons: [],
        method_presets: [{ method: 'thematic_analysis', label: '主题分析', matrix_axes: [], prompts: '', guardrails: '' }],
        workspace: {
          method_preset: { method: 'thematic_analysis', version: 1 },
          codebook_entries: [entry], memo_links: [], case_profiles: [], matrix_cells: [], formal_themes: [], candidate_themes: [],
        },
      })
      if (path.endsWith('/research-cycle')) return response({ schema_version: 'research-cycle-v1', gaps: [] })
      return response({ items: [] })
    }))

    const draw = (locale: 'en-US' | 'zh-CN', embedded = false) => (
      <AppLocaleContext.Provider value={{ locale, setLocale: () => undefined, text: (zh, en) => locale === 'en-US' ? en : zh }}>
        <ResearchAnalysisPanel taskId="task-1" embedded={embedded} />
      </AppLocaleContext.Provider>
    )
    const { rerender } = render(draw('en-US'))
    const book = await screen.findByRole('region', { name: 'Codebook' })
    fireEvent.click(within(book).getByRole('button', { name: 'Merge, split or retire' }))
    const form = within(book).getByRole('form', { name: 'Change code lifecycle' })
    expect(within(form).getByRole('combobox', { name: 'Code status' })).toHaveValue('retired')
    fireEvent.change(within(form).getByRole('textbox', { name: 'Reason for change' }), { target: { value: '作者判断 · Retain' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save status' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Codebook status updated.'))
    expect(screen.getByText('v2 · Retired')).toBeVisible()
    expect(within(screen.getByRole('region', { name: 'Codebook' })).getByText('原始条目 · Original')).toBeVisible()
    expect(writes).toEqual([{ expected_version: 1, lifecycle: 'retired', related_code_ids: [], reason: '作者判断 · Retain' }])
    rerender(draw('zh-CN'))
    expect(screen.getByRole('status')).toHaveTextContent('代码本状态已更新。')
    expect(screen.getByText('v2 · 已停用')).toBeVisible()
    rerender(draw('en-US', true))
    expect(screen.getByRole('region', { name: '代码本' })).toBeVisible()
    expect(screen.getByText('v2 · 已停用')).toBeVisible()
    expect(writes).toHaveLength(1)
  })

  it('opens the current evidence-gap loop', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestOf(input, init).url).pathname
      if (path.endsWith('/research-cycle')) return response({
        schema_version: 'research-cycle-v1', task_id: 'task-1', version: 2,
        content_hash: 'sha256:cycle-2', analysis_content_hash: 'sha256:analysis-1',
        theory_plan_id: null, theory_plan_version: null, evidence: [],
        gaps: [{
          gap_id: 'gap-1', source_kind: 'analysis', source_id: 'comparison-1',
          description: '缺少未迁移家庭作为对照。', suggested_action: '下一轮纳入一个未迁移家庭。',
          destination: 'sampling', priority: 'high', analysis_content_hash: 'sha256:analysis-1',
          theory_plan_id: null, theory_plan_version: null, status: 'open',
        }],
        project_facts: {
          material_count: 1, material_kinds: [['interview_transcript', 1]], case_count: 1,
          case_material_coverage: [['家庭甲', 1]], consent_scopes: [], sensitivity_levels: [],
          pending_deidentification_count: 0, sampling_batches: [],
          analysis_counts: [['codes', 0], ['memos', 0], ['comparisons', 1]],
        },
        reporting_hints: [], research_map_patch: { nodes: [], relations: [] },
      })
      if (path.endsWith('/analysis')) return response({ task_id: 'task-1', annotations: [], codes: [], memos: [], comparisons: [] })
      if (path.endsWith('/materials/material-1')) return response({ ...material, segments: [] })
      return response({ task_id: 'task-1', items: [material] })
    }))

    render(<ResearchAnalysisPanel taskId="task-1" />)
    const panel = await screen.findByRole('region', { name: '分析' })

    expect(await within(panel).findByRole('region', { name: '证据缺口与下一轮材料' })).toHaveTextContent('缺少未迁移家庭作为对照。')
  })

  it('persists a qualitative method choice and refreshes the stable workspace snapshot', async () => {
    const analysisSnapshot = {
      task_id: 'task-1', annotations: [], codes: [], memos: [], comparisons: [],
      method_presets: [
        { method: 'thematic_analysis', label: '主题分析', primary_view: 'themes', matrix_axes: ['个案', '主题'], prompts: '发展共享意义模式。', guardrails: '代码不等于主题。' },
        { method: 'case_study', label: '个案研究', primary_view: 'case_matrix', matrix_axes: ['个案', '分析命题'], prompts: '先做个案内解释。', guardrails: '属性不代替个案解释。' },
      ],
      workspace: {
        schema_version: 'qualitative-workspace-v1', content_hash: 'f'.repeat(64),
        method_preset: { method: 'thematic_analysis', version: 0, updated_at: '1970-01-01T00:00:00Z' },
        codebook_entries: [], memo_links: [], case_profiles: [], formal_themes: [], candidate_themes: [], matrix_cells: [],
      },
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const path = new URL(request.url).pathname
      if (path.endsWith('/analysis/workspace/method') && request.method === 'PUT') {
        return response({ method: 'case_study', version: 1, updated_at: '2026-08-31T00:00:00Z' })
      }
      if (path.endsWith('/analysis')) return response(analysisSnapshot)
      if (path.endsWith('/materials/material-1')) return response({ ...material, segments: [] })
      return response({ task_id: 'task-1', items: [material] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<ResearchAnalysisPanel taskId="task-1" />)
    const panel = await screen.findByRole('region', { name: '分析' })
    const method = await within(panel).findByRole('combobox', { name: '方法取向' })
    fireEvent.change(method, { target: { value: 'case_study' } })

    await waitFor(() => expect(fetchMock.mock.calls.some((call) => {
      const request = requestOf(...call)
      return request.method === 'PUT' && new URL(request.url).pathname.endsWith('/analysis/workspace/method')
    })).toBe(true))
    await waitFor(() => expect(fetchMock.mock.calls.filter((call) => new URL(requestOf(...call).url).pathname.endsWith('/analysis'))).toHaveLength(2))
  })

  it('persists a user-confirmed case comparison through the analysis boundary', async () => {
    const annotations = [
      {
        annotation_id: 'annotation-a', task_id: 'task-1', material_id: 'material-1', parse_id: 'parse-1', segment_id: 'segment-a',
        segment_content_hash: 'a'.repeat(64), quote: '姐姐承担了大部分照护', quote_hash: 'b'.repeat(64), quote_start: 0, quote_end: 11,
        locator: { page: 4, section_path: [], paragraph: 12, line_start: null, line_end: null, char_start: null, char_end: null, block_index: null },
        annotation_kind: 'descriptive', case_label: '家庭 A', observed_at: '迁移后', note: '责任集中', reflection: null, created_at: '2026-08-30T00:00:00Z',
      },
      {
        annotation_id: 'annotation-b', task_id: 'task-1', material_id: 'material-2', parse_id: 'parse-2', segment_id: 'segment-b',
        segment_content_hash: 'c'.repeat(64), quote: '弟弟与父亲仍在分担照护', quote_hash: 'd'.repeat(64), quote_start: 0, quote_end: 12,
        locator: { page: 7, section_path: [], paragraph: 8, line_start: null, line_end: null, char_start: null, char_end: null, block_index: null },
        annotation_kind: 'descriptive', case_label: '家庭 B', observed_at: '迁移后', note: '多人分担', reflection: null, created_at: '2026-08-30T00:00:00Z',
      },
    ]
    const created = {
      comparison_id: 'comparison-user', task_id: 'task-1', title: '照护责任比较', question: '迁移是否必然导致责任集中？',
      case_labels: ['案例：家庭 A', '案例：家庭 B'], time_labels: [],
      findings: [{ kind: 'support', statement: '家庭 A 的责任集中。', annotation_ids: ['annotation-a'] }],
      competing_explanations: [], evidence_gaps: [], next_steps: [], theory_implication: '需要加入家庭资源条件。',
      source: 'user', status: 'confirmed', version: 2, created_at: '2026-08-30T00:00:00Z', decided_at: '2026-08-30T00:00:01Z', decision_reason: '用户创建并确认',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const path = new URL(request.url).pathname
      if (path.endsWith('/analysis/comparisons') && request.method === 'POST') return response(created, 201)
      if (path.endsWith('/analysis')) return response({ task_id: 'task-1', annotations, codes: [], memos: [], comparisons: [] })
      if (path.endsWith('/materials/material-1')) return response({ ...material, segments: [] })
      return response({ task_id: 'task-1', items: [material] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<ResearchAnalysisPanel taskId="task-1" />)
    const panel = await screen.findByRole('region', { name: '分析' })
    fireEvent.click(await within(panel).findByRole('button', { name: '建立案例比较' }))
    const form = within(panel).getByRole('form', { name: '建立案例比较' })
    fireEvent.click(within(form).getByRole('checkbox', { name: '案例：家庭 A' }))
    fireEvent.click(within(form).getByRole('checkbox', { name: '案例：家庭 B' }))
    fireEvent.click(within(form).getByRole('checkbox', { name: /姐姐承担了大部分照护/ }))
    fireEvent.change(within(form).getByRole('textbox', { name: '比较标题' }), { target: { value: created.title } })
    fireEvent.change(within(form).getByRole('textbox', { name: '比较问题' }), { target: { value: created.question } })
    fireEvent.change(within(form).getByRole('textbox', { name: '支持证据' }), { target: { value: created.findings[0].statement } })
    fireEvent.change(within(form).getByRole('textbox', { name: '理论含义' }), { target: { value: created.theory_implication } })
    fireEvent.click(within(form).getByRole('button', { name: '保存案例比较' }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) => {
      const request = requestOf(input, init)
      return request.method === 'POST' && new URL(request.url).pathname.endsWith('/analysis/comparisons')
    })).toBe(true))
    expect(await within(panel).findByRole('article', { name: '已确认案例比较：照护责任比较' })).toBeVisible()
  })

  it('sends a reason and visible version when confirming an Agent comparison', async () => {
    const candidate = {
      comparison_id: 'comparison-agent', task_id: 'task-1', title: '两个家庭的责任重组', question: '家庭资源是否改变迁移影响？',
      case_labels: ['案例：家庭 A', '案例：家庭 B'], time_labels: [],
      findings: [{ kind: 'support', statement: '两个家庭呈现不同变化。', annotation_ids: [] }],
      competing_explanations: ['经济资源差异'], evidence_gaps: ['缺少家庭成员追访'],
      next_steps: [{ kind: 'interview', action: '追访家庭成员', priority: 'high' }], theory_implication: '需加入资源边界。',
      source: 'agent', status: 'candidate', version: 4, created_at: '2026-08-30T00:00:00Z', decided_at: null, decision_reason: null,
    }
    const confirmed = { ...candidate, status: 'confirmed', version: 5, decided_at: '2026-08-30T00:00:01Z', decision_reason: '已核对原文' }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init)
      const path = new URL(request.url).pathname
      if (path.endsWith('/analysis/comparisons/comparison-agent/decision') && request.method === 'POST') return response(confirmed)
      if (path.endsWith('/analysis')) return response({ task_id: 'task-1', annotations: [], codes: [], memos: [], comparisons: [candidate] })
      if (path.endsWith('/materials/material-1')) return response({ ...material, segments: [] })
      return response({ task_id: 'task-1', items: [material] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<ResearchAnalysisPanel taskId="task-1" />)
    const panel = await screen.findByRole('region', { name: '分析' })
    const comparison = await within(panel).findByRole('article', { name: '案例比较候选：两个家庭的责任重组' })
    fireEvent.change(within(comparison).getByRole('textbox', { name: '案例比较判断依据' }), { target: { value: '已核对原文' } })
    fireEvent.click(within(comparison).getByRole('button', { name: '确认案例比较' }))

    await waitFor(async () => {
      const call = fetchMock.mock.calls.find(([input, init]) => new URL(requestOf(input, init).url).pathname.endsWith('/comparison-agent/decision'))
      expect(call).toBeDefined()
      expect(await requestOf(...call!).json()).toEqual({ decision: 'confirmed', reason: '已核对原文', expected_version: 4 })
    })
  })

})

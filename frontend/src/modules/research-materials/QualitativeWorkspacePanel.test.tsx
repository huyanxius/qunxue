import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AppLocale } from '../../i18n/appLocale'
import type { ResearchAnalysisSnapshot } from './researchAnalysisModel'
import { QualitativeWorkspacePanel } from './QualitativeWorkspacePanel'
import { ResearchAnalysisApiError } from './researchAnalysisApi'

afterEach(cleanup)

const annotation = {
  annotation_id: 'annotation-1', task_id: 'task-1', material_id: 'material-1', parse_id: 'parse-1',
  segment_id: 'segment-1', segment_content_hash: 'a'.repeat(64), quote: '邻居转告后完成了申请',
  quote_hash: 'b'.repeat(64), quote_start: 0, quote_end: 11,
  locator: { page: 1, section_path: [], paragraph: 2, line_start: null, line_end: null, char_start: null, char_end: null, block_index: null },
  annotation_kind: 'descriptive' as const, case_label: '县城个案', observed_at: null,
  note: '非正式网络传递资源信息', reflection: null, created_at: '2026-08-31T00:00:00Z',
  source_available: true, unavailable_reason: null,
}

const negativeAnnotation = {
  ...annotation,
  annotation_id: 'annotation-2',
  segment_id: 'segment-2',
  quote: '申请已经完成',
  quote_end: 6,
  case_label: '城市个案',
  note: '没有描述信息渠道',
}

const snapshot = {
  task_id: 'task-1',
  annotations: [annotation, negativeAnnotation],
  codes: [{
    code_id: 'code-1', task_id: 'task-1', label: '资源信息渠道', definition: '获得制度资源信息的渠道。',
    annotation_ids: ['annotation-1', 'annotation-2'], rationale: '研究者核对原文后建立。', source: 'user', status: 'confirmed', version: 2,
    created_at: '2026-08-31T00:00:00Z', decided_at: '2026-08-31T00:00:00Z', decision_reason: '确认',
    conversation_id: null, agent_run_id: null, agent_turn_id: null, tool_call_id: null,
  }],
  memos: [{
    memo_id: 'memo-1', task_id: 'task-1', title: '组织渠道并非必要条件', content: '县城个案构成反例。', memo_kind: 'analytic',
    annotation_ids: ['annotation-1'], code_ids: ['code-1'], source: 'user', status: 'confirmed', version: 2,
    created_at: '2026-08-31T00:00:00Z', decided_at: '2026-08-31T00:00:00Z', decision_reason: '确认',
    conversation_id: null, agent_run_id: null, agent_turn_id: null, tool_call_id: null,
  }],
  comparisons: [],
  method_presets: [
    { method: 'thematic_analysis', label: '主题分析', primary_view: 'themes', matrix_axes: ['个案', '主题'], prompts: '发展共享意义模式。', guardrails: '代码不等于主题。' },
    { method: 'case_study', label: '个案研究', primary_view: 'case_matrix', matrix_axes: ['个案', '分析命题'], prompts: '先做个案内解释，再做跨个案比较。', guardrails: '属性用于筛选，不把个案压缩为变量行。' },
  ],
  workspace: {
    schema_version: 'qualitative-workspace-v1', content_hash: 'c'.repeat(64),
    method_preset: { method: 'thematic_analysis', version: 0, updated_at: '1970-01-01T00:00:00Z' },
    codebook_entries: [], memo_links: [], case_profiles: [], matrix_cells: [], formal_themes: [],
    candidate_themes: [{
      theme_id: 'theme-candidate', label: '资源可见性的分层', central_concept: '关系网络影响资源可见性。',
      code_ids: ['code-1'], annotation_ids: ['annotation-1'], source: 'agent', status: 'candidate', version: 1,
      created_at: '2026-08-31T00:00:00Z', decided_at: null, decision_reason: null,
    }],
  },
} as ResearchAnalysisSnapshot

function callbacks() {
  return {
    onConfigureCodebook: vi.fn(async () => undefined),
    onTransitionCodebook: vi.fn(async () => undefined),
    onCreateTheme: vi.fn(async () => undefined),
    onConfirmTheme: vi.fn(async () => undefined),
    onAttachMemo: vi.fn(async () => undefined),
    onSaveCaseProfile: vi.fn(async () => undefined),
    onSaveMatrixCell: vi.fn(async () => undefined),
    onSetMethod: vi.fn(async () => undefined),
  }
}

describe('QualitativeWorkspacePanel', () => {
  it('changes only the method view preset and keeps its methodological guardrail visible', async () => {
    const actions = callbacks()
    render(<QualitativeWorkspacePanel snapshot={snapshot} {...actions} />)

    expect(screen.getByText('代码不等于主题。')).toBeVisible()
    fireEvent.change(screen.getByRole('combobox', { name: '方法取向' }), { target: { value: 'case_study' } })

    expect(actions.onSetMethod).toHaveBeenCalledWith({ method: 'case_study', expected_version: null })
    expect(screen.getByText('先做个案内解释，再做跨个案比较。')).toBeVisible()
    expect(screen.getByText('属性用于筛选，不把个案压缩为变量行。')).toBeVisible()
  })

  it('builds a bounded codebook entry from separately selected positive and negative source examples', async () => {
    const actions = callbacks()
    render(<QualitativeWorkspacePanel snapshot={snapshot} {...actions} />)

    fireEvent.click(screen.getByRole('button', { name: '补全代码本：资源信息渠道' }))
    const form = screen.getByRole('form', { name: '编辑代码本：资源信息渠道' })
    fireEvent.change(within(form).getByRole('textbox', { name: '纳入规则' }), { target: { value: '明确描述信息进入渠道' } })
    fireEvent.change(within(form).getByRole('textbox', { name: '排除规则' }), { target: { value: '只描述申请结果' } })
    fireEvent.click(within(form).getByRole('checkbox', { name: '正例：邻居转告后完成了申请' }))
    fireEvent.click(within(form).getByRole('checkbox', { name: '反例：申请已经完成' }))
    fireEvent.click(within(form).getByRole('button', { name: '保存代码本边界' }))

    expect(actions.onConfigureCodebook).toHaveBeenCalledWith('code-1', {
      expected_version: null,
      inclusion_rules: ['明确描述信息进入渠道'],
      exclusion_rules: ['只描述申请结果'],
      parent_code_id: null,
      positive_example_annotation_ids: ['annotation-1'],
      negative_example_annotation_ids: ['annotation-2'],
    })
    expect(screen.getByText('Agent 主题候选 · 待确认')).toBeVisible()
    expect(screen.getByText('资源可见性的分层')).toBeVisible()
  })

  it('keeps a failed formal-object save visible in the workspace', async () => {
    const actions = callbacks()
    actions.onConfigureCodebook.mockRejectedValueOnce(new Error('代码本版本已变更，请重新核对。'))
    render(<QualitativeWorkspacePanel snapshot={snapshot} {...actions} />)

    fireEvent.click(screen.getByRole('button', { name: '补全代码本：资源信息渠道' }))
    const form = screen.getByRole('form', { name: '编辑代码本：资源信息渠道' })
    fireEvent.change(within(form).getByRole('textbox', { name: '纳入规则' }), { target: { value: '明确描述信息进入渠道' } })
    fireEvent.change(within(form).getByRole('textbox', { name: '排除规则' }), { target: { value: '只描述申请结果' } })
    fireEvent.click(within(form).getByRole('checkbox', { name: '正例：邻居转告后完成了申请' }))
    fireEvent.click(within(form).getByRole('checkbox', { name: '反例：申请已经完成' }))
    fireEvent.click(within(form).getByRole('button', { name: '保存代码本边界' }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('代码本版本已变更，请重新核对。'))
  })

  it('localizes generated codebook failures across locale changes but leaves supplied details and the draft intact', async () => {
    const actions = callbacks()
    const fallback = '代码本边界未保存。'
    actions.onConfigureCodebook
      .mockRejectedValueOnce(new ResearchAnalysisApiError(fallback, 503, true))
      .mockRejectedValueOnce(new ResearchAnalysisApiError(fallback, 409, false))
    const draw = (locale: 'zh-CN' | 'en-US') => (
      <QualitativeWorkspacePanel snapshot={snapshot} locale={locale} {...actions} />
    )
    const { rerender } = render(draw('en-US'))
    const book = screen.getByRole('region', { name: 'Codebook' })
    expect(screen.getByRole('combobox', { name: 'Research method' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Themes and memos' })).toBeVisible()
    expect(screen.getByText('Agent theme suggestions · Awaiting review')).toBeVisible()
    fireEvent.click(within(book).getByRole('button', { name: 'Complete codebook entry: 资源信息渠道' }))
    const form = within(book).getByRole('form', { name: 'Edit codebook entry: 资源信息渠道' })
    const include = within(form).getByRole('textbox', { name: 'Inclusion rules' })
    fireEvent.change(include, { target: { value: '作者原文 · Include' } })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Exclusion rules' }), { target: { value: '作者反面规则 · Exclude' } })
    const positive = within(form).getByRole('checkbox', { name: 'Positive example: 邻居转告后完成了申请' })
    const negative = within(form).getByRole('checkbox', { name: 'Negative example: 申请已经完成' })
    fireEvent.click(positive)
    fireEvent.click(negative)
    const save = within(form).getByRole('button', { name: 'Save codebook rules' })
    fireEvent.click(save)
    expect(await screen.findByRole('alert')).toHaveTextContent('Codebook rules could not be saved.')
    rerender(draw('zh-CN'))
    expect(screen.getByRole('combobox', { name: '方法取向' })).toBeVisible()
    expect(screen.getByRole('button', { name: '主题与备忘' })).toBeVisible()
    expect(screen.getByText('Agent 主题候选 · 待确认')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent(fallback)
    expect(screen.getByRole('textbox', { name: '纳入规则' })).toHaveValue('作者原文 · Include')
    rerender(draw('en-US'))
    expect(positive).toBeChecked()
    expect(negative).toBeChecked()
    fireEvent.click(save)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(fallback))
    expect(actions.onConfigureCodebook).toHaveBeenCalledTimes(2)
    expect(actions.onConfigureCodebook.mock.calls[0]).toEqual(actions.onConfigureCodebook.mock.calls[1])
    expect(actions.onConfigureCodebook.mock.calls[0]).toEqual(['code-1', {
      expected_version: null,
      inclusion_rules: ['作者原文 · Include'],
      exclusion_rules: ['作者反面规则 · Exclude'],
      parent_code_id: null,
      positive_example_annotation_ids: ['annotation-1'],
      negative_example_annotation_ids: ['annotation-2'],
    }])
  })

  it('creates a source-grounded case profile without deriving upstream case identity from labels', async () => {
    const actions = callbacks()
    render(<QualitativeWorkspacePanel snapshot={snapshot} {...actions} />)

    fireEvent.click(screen.getByRole('button', { name: '个案档案' }))
    fireEvent.click(screen.getByRole('button', { name: '建立个案档案' }))
    const form = screen.getByRole('form', { name: '建立个案档案' })
    fireEvent.change(within(form).getByRole('textbox', { name: '个案引用' }), { target: { value: 'case-ref-from-upstream' } })
    fireEvent.change(within(form).getByRole('textbox', { name: '显示名称' }), { target: { value: '县城个案' } })
    fireEvent.change(within(form).getByRole('textbox', { name: '属性名称' }), { target: { value: '地区' } })
    fireEvent.change(within(form).getByRole('textbox', { name: '属性值' }), { target: { value: '县城' } })
    fireEvent.change(within(form).getByRole('textbox', { name: '个案摘要' }), { target: { value: '依靠邻里获得资源信息。' } })
    fireEvent.click(within(form).getByRole('checkbox', { name: '个案原文：邻居转告后完成了申请' }))
    fireEvent.click(within(form).getByRole('checkbox', { name: '个案备忘：组织渠道并非必要条件' }))
    fireEvent.click(within(form).getByRole('button', { name: '保存个案档案' }))

    expect(actions.onSaveCaseProfile).toHaveBeenCalledWith({
      expected_version: null,
      case_ref: 'case-ref-from-upstream',
      display_label: '县城个案',
      attributes: [{ name: '地区', value: '县城' }],
      summary: '依靠邻里获得资源信息。',
      annotation_ids: ['annotation-1'],
      memo_ids: ['memo-1'],
    })
  })
})

function caseSnapshot(): ResearchAnalysisSnapshot {
  const workspace = snapshot.workspace!
  const theme = workspace.candidate_themes[0]
  return {
    ...snapshot,
    codes: [...snapshot.codes, { ...snapshot.codes[0], code_id: 'candidate-code', label: '代码草案', status: 'candidate' }],
    memos: [...snapshot.memos, { ...snapshot.memos[0], memo_id: 'rejected-memo', title: '已拒绝备忘', status: 'rejected' }],
    workspace: {
      ...workspace,
      formal_themes: [
        { ...theme, theme_id: 'code-1', label: '渠道分层', status: 'confirmed' },
        { ...theme, theme_id: 'stale', label: '尚未确认' },
        { ...theme, theme_id: 'rejected', label: '已拒绝主题', status: 'rejected' },
      ],
      case_profiles: ['case-A', 'case-B'].map((id) => ({
        profile_id: id, case_ref: 'upstream-' + id, display_label: '相同名称', attributes: [],
        summary: '不得按名称合并', annotation_ids: ['annotation-1'], memo_ids: [], version: 2, updated_at: annotation.created_at,
      })),
      matrix_cells: [{
        cell_id: 'cell-1', case_profile_id: 'case-A', subject_kind: 'code', subject_id: 'code-1',
        summary: '编码记录', annotation_ids: ['annotation-1'], memo_ids: [], finding_kinds: ['support'],
        version: 1, updated_at: annotation.created_at,
      }],
    },
  }
}

describe('qualitative evidence across interface languages', () => {
  it('keeps manual reasons and the saved candidate version; supplied errors stay verbatim', async () => {
    const actions = callbacks()
    const text = '主题确认未保存。'
    actions.onConfirmTheme
      .mockRejectedValueOnce(new ResearchAnalysisApiError(text, 503, true))
      .mockRejectedValueOnce(new ResearchAnalysisApiError(text, 409, false))
    const draw = (locale: AppLocale) => <QualitativeWorkspacePanel snapshot={snapshot} locale={locale} {...actions} />
    const view = render(draw('en-US'))
    const confirm = screen.getByRole('button', { name: 'Confirm theme' })
    const reason = screen.getByLabelText('Reason to confirm theme: 资源可见性的分层')
    fireEvent.change(reason, { target: { value: '    ' } })
    expect(confirm).toBeDisabled()
    fireEvent.change(reason, { target: { value: ' 核读原文 · A ' } })
    reason.focus()
    view.rerender(draw('zh-CN'))
    expect(screen.getByLabelText('主题确认依据：资源可见性的分层')).toBe(reason)
    expect(reason).toHaveFocus()
    expect(actions.onConfirmTheme).not.toHaveBeenCalled()
    fireEvent.click(confirm)
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    view.rerender(draw('en-US'))
    expect(screen.getByRole('alert')).toHaveTextContent('The theme confirmation could not be saved.')
    expect(reason).toHaveValue(' 核读原文 · A ')
    fireEvent.click(confirm)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(text))
    expect(actions.onConfirmTheme.mock.calls).toEqual([
      ['theme-candidate', '核读原文 · A', 1], ['theme-candidate', '核读原文 · A', 1],
    ])
  })

  it('keeps only confirmed choices, retaining the project source, memo reference and checked passages', async () => {
    const actions = callbacks()
    const data = caseSnapshot()
    const draw = (locale: AppLocale) => <QualitativeWorkspacePanel snapshot={data} locale={locale} {...actions} />
    const view = render(draw('en-US'))
    fireEvent.click(screen.getByRole('button', { name: 'Themes and memos' }))
    const themes = screen.getByRole('region', { name: 'Themes and memos' })
    expect(within(themes).getAllByRole('article')).toHaveLength(1)
    expect(themes).toHaveTextContent('渠道分层')
    expect(themes).not.toHaveTextContent(/尚未确认|已拒绝主题/)
    fireEvent.click(within(themes).getByRole('button', { name: 'Create theme' }))
    const form = within(themes).getByRole('form', { name: 'Create theme' })
    expect(form).not.toHaveTextContent('代码草案')
    fireEvent.change(within(form).getByLabelText('Theme name'), { target: { value: ' 新主题 ' } })
    fireEvent.change(within(form).getByLabelText('Central organizing concept'), { target: { value: '核心 · A' } })
    fireEvent.click(within(form).getByLabelText('资源信息渠道'))
    const save = within(form).getByRole('button', { name: 'Save theme' })
    expect(save).toBeDisabled()
    fireEvent.click(within(form).getByLabelText(annotation.quote))
    view.rerender(draw('zh-CN'))
    expect(within(form).getByLabelText('主题名称')).toHaveValue(' 新主题 ')
    expect(within(form).getByLabelText(annotation.quote)).toBeChecked()
    fireEvent.click(save)
    expect(actions.onCreateTheme).toHaveBeenCalledWith({
      label: '新主题', central_concept: '核心 · A', code_ids: ['code-1'], annotation_ids: ['annotation-1'],
    })
    fireEvent.click(within(themes).getByRole('button', { name: '挂接备忘' }))
    const link = within(themes).getByRole('form', { name: '挂接备忘' })
    expect(link).not.toHaveTextContent('已拒绝备忘')
    expect(within(link).getByLabelText('对象引用')).toHaveValue('task-1')
    fireEvent.change(within(link).getByLabelText('备忘'), { target: { value: 'memo-1' } })
    fireEvent.change(within(link).getByLabelText('挂接对象'), { target: { value: 'code' } })
    fireEvent.change(within(link).getByLabelText('对象引用'), { target: { value: ' code-1 ' } })
    fireEvent.click(within(link).getByLabelText(negativeAnnotation.quote))
    view.rerender(draw('en-US'))
    expect(within(link).getByLabelText('Link to')).toHaveValue('code')
    expect(within(link).getByLabelText('Target reference')).toHaveValue(' code-1 ')
    expect(within(link).getByLabelText(negativeAnnotation.quote)).toBeChecked()
    fireEvent.click(within(link).getByRole('button', { name: 'Save link' }))
    expect(actions.onAttachMemo).toHaveBeenCalledWith({
      target_kind: 'code', target_ref: 'code-1', memo_id: 'memo-1', annotation_ids: ['annotation-2'],
    })
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('separates same-named cases and same-ID codes and themes, including empty cells and a live matrix draft', async () => {
    const actions = callbacks()
    const data = caseSnapshot()
    const draw = (locale: AppLocale) => <QualitativeWorkspacePanel snapshot={data} locale={locale} {...actions} />
    const view = render(draw('zh-CN'))
    fireEvent.click(screen.getByRole('button', { name: '个案 × 主题矩阵' }))
    const matrix = screen.getByRole('table', { name: '个案主题矩阵' })
    const rows = within(matrix).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(within(rows[0]).getAllByRole('columnheader').map((e) => e.textContent)).toEqual(['个案', '资源信息渠道', '渠道分层'])
    expect(within(rows[1]).getAllByRole('cell')[0]).toHaveTextContent('编码记录')
    expect(within(rows[1]).getAllByRole('cell')[1]).toHaveTextContent('尚未分析')
    expect(within(rows[2]).getAllByText('尚未分析')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: '补充矩阵单元' }))
    const form = screen.getByRole('form', { name: '补充矩阵单元' })
    fireEvent.change(within(form).getByLabelText('矩阵个案'), { target: { value: 'case-B' } })
    fireEvent.change(within(form).getByLabelText('矩阵代码或主题'), { target: { value: 'theme:code-1' } })
    fireEvent.change(within(form).getByLabelText('矩阵摘要'), { target: { value: ' 原文有反例 ' } })
    fireEvent.click(within(form).getByLabelText('组织渠道并非必要条件'))
    fireEvent.click(within(form).getByLabelText('反例'))
    fireEvent.click(within(form).getByLabelText('缺口'))
    view.rerender(draw('en-US'))
    expect(within(matrix).getAllByText('Not analyzed yet')).toHaveLength(3)
    expect(within(form).getByLabelText('Matrix case')).toHaveValue('case-B')
    expect(within(form).getByLabelText('Matrix code or theme')).toHaveValue('theme:code-1')
    expect(within(form).getByLabelText('Counterexample')).toBeChecked()
    expect(within(form).getByLabelText('Evidence gap')).toBeChecked()
    const save = within(form).getByRole('button', { name: 'Save matrix cell' })
    expect(save).toBeDisabled()
    expect(actions.onSaveMatrixCell).not.toHaveBeenCalled()
    fireEvent.click(within(form).getByLabelText(negativeAnnotation.quote))
    fireEvent.click(save)
    await waitFor(() => expect(actions.onSaveMatrixCell).toHaveBeenCalledTimes(1))
    expect(actions.onSaveMatrixCell).toHaveBeenCalledWith({
      expected_version: null, case_profile_id: 'case-B', subject_kind: 'theme', subject_id: 'code-1',
      summary: '原文有反例', annotation_ids: ['annotation-2'], memo_ids: ['memo-1'],
      finding_kinds: ['counterexample', 'evidence_gap'],
    })
    expect(within(matrix).getAllByText('Not analyzed yet')).toHaveLength(3)
  })

  it('does not manufacture a confirmed theme or matrix value from omitted server fields', () => {
    const data = caseSnapshot()
    const workspace = data.workspace!
    const unknown = { ...workspace.formal_themes[0], status: undefined }
    const incomplete = JSON.parse(JSON.stringify({
      ...data, workspace: { ...workspace, formal_themes: [unknown], matrix_cells: undefined },
    })) as ResearchAnalysisSnapshot
    render(<QualitativeWorkspacePanel snapshot={incomplete} locale="en-US" {...callbacks()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Themes and memos' }))
    expect(screen.queryByText('Researcher-confirmed theme')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Case × theme matrix' }))
    expect(screen.getAllByRole('columnheader')).toHaveLength(2)
    expect(screen.getAllByText('Not analyzed yet')).toHaveLength(2)
  })
})

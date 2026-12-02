import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { MethodClientError } from './methodClientError'

const api = vi.hoisted(() => ({
  getCurrentMethodPlan: vi.fn(),
  listMethodPlanVersions: vi.fn(),
  updateMethodPlan: vi.fn(),
  reviewMethodPlan: vi.fn(),
}))

vi.mock('./researchMethodApi', () => api)

import { MethodPlanWorkspace } from './MethodPlanWorkspace'

afterEach(cleanup)

const plan = {
  plan_id: 'plan-1', task_id: 'task-1', framework_id: 'framework-1', framework_version: 1,
  theory_plan_id: 'theory-1', theory_plan_version: 1, method_kind: 'qualitative' as const,
  decision_source: 'system_recommendation', rationale: '系统建议', research_question: '问题',
  theory_summary: '理论', material_constraints: ['材料'], ethical_constraints: ['伦理'],
  theory_concepts: ['照护'], evidence_ref_ids: ['evidence-1'], knowledge_release_id: 'release-1',
  sections: [{ key: 'design', title: '研究设计', content: '原始设计', source: 'system' as const }],
  reviews: [], status: 'draft' as const, version: 1, revision_id: 'rev-1',
  change_summary: '创建', actor: 'system', created_at: '2026-08-31T00:00:00Z',
  restored_from_version: null, stale_reason: null, confirmed_at: null,
}

function view(locale: AppLocale) {
  return <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'zh-CN' ? zh : en }}>
    <MethodPlanWorkspace taskId="task-1" />
  </AppLocaleContext.Provider>
}

describe('MethodPlanWorkspace', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.getCurrentMethodPlan.mockResolvedValue(plan)
    api.listMethodPlanVersions.mockResolvedValue([plan])
    api.updateMethodPlan.mockImplementation(async (_id: string, input: typeof plan) => ({ ...plan, ...input, version: 2 }))
    api.reviewMethodPlan.mockImplementation(async (_id: string, input: { note: string; blocking: boolean }) => ({
      ...plan,
      version: 2,
      status: 'under_review',
      reviews: [{ review_id: 'review-1', note: input.note, blocking: input.blocking, created_at: '2026-08-31T00:00:00Z', resolved_at: null }],
    }))
  })

  it('does not expose the empty create state while the persisted plan is loading', () => {
    api.getCurrentMethodPlan.mockReturnValue(new Promise(() => undefined))
    render(<MethodPlanWorkspace taskId="task-1" />)
    expect(screen.getByRole('status')).toHaveTextContent('正在恢复方法计划')
    expect(screen.queryByRole('button', { name: '建立方法计划草案' })).not.toBeInTheDocument()
  })

  it('lets the researcher edit a plan section and persists it as a user decision', async () => {
    render(<MethodPlanWorkspace taskId="task-1" />)
    const workspace = await screen.findByRole('region', { name: '研究方法计划' })
    expect(within(workspace).getByRole('heading', { name: '方法设计' })).toBeVisible()
    expect(within(workspace).getByRole('button', { name: '保存新版本' })).toHaveClass('qx-button', 'qx-button--primary')
    const section = await within(workspace).findByLabelText('研究设计')
    fireEvent.change(section, { target: { value: '解释性个案研究' } })
    fireEvent.click(within(workspace).getByRole('button', { name: '保存新版本' }))

    await waitFor(() => expect(api.updateMethodPlan).toHaveBeenCalled())
    expect(api.updateMethodPlan.mock.calls[0][1].sections[0]).toMatchObject({
      key: 'design', content: '解释性个案研究', source: 'user',
    })
  })

  it('switches only app copy for the same plan, without refetching or changing a section or the save wire body', async () => {
    const rendered = render(view('zh-CN'))
    const initial = await screen.findByRole('region', { name: '研究方法计划' })
    expect(await within(initial).findByLabelText('研究设计')).toHaveValue('原始设计')

    rendered.rerender(view('en-US'))
    const workspace = screen.getByRole('region', { name: 'Research method plan' })
    const select = within(workspace).getByRole('combobox', { name: 'Choose a research approach' })
    expect(within(select).getAllByRole('option').map(option => [option.getAttribute('value'), option.textContent])).toEqual([
      ['undecided', 'Defer the decision'],
      ['qualitative', 'Qualitative research'],
      ['quantitative', 'Quantitative research'],
      ['mixed', 'Mixed methods'],
    ])
    expect(within(workspace).getByLabelText('研究设计')).toHaveValue('原始设计')
    expect(api.getCurrentMethodPlan).toHaveBeenCalledTimes(1)
    expect(api.listMethodPlanVersions).toHaveBeenCalledTimes(1)
    expect(api.updateMethodPlan).not.toHaveBeenCalled()
    expect(within(workspace).getByRole('button', { name: 'Confirm plan' })).toBeDisabled()
    fireEvent.change(within(workspace).getByLabelText('研究设计'), { target: { value: '新改动原样' } })
    fireEvent.click(within(workspace).getByRole('button', { name: 'Save a new version' }))
    await waitFor(() => expect(api.updateMethodPlan).toHaveBeenCalledWith('plan-1', {
      expected_version: 1, method_kind: 'qualitative', rationale: '系统建议',
      change_summary: '用户编辑方法计划',
      sections: [{ key: 'design', title: '研究设计', content: '新改动原样', source: 'user' }],
    }))
  })

  it('localizes internally identified fallback messages only, not identical server text', async () => {
    api.getCurrentMethodPlan
      .mockRejectedValueOnce(new MethodClientError('requestFailed'))
      .mockRejectedValueOnce(new Error('方法计划请求失败。'))
    render(view('en-US'))
    expect(await screen.findByRole('alert')).toHaveTextContent('The method plan request failed.')
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('方法计划请求失败。')
    expect(api.getCurrentMethodPlan).toHaveBeenCalledTimes(2)
    expect(api.updateMethodPlan).not.toHaveBeenCalled()
  })

  it('submits the researcher review note and blocking choice', async () => {
    render(<MethodPlanWorkspace taskId="task-1" />)
    const workspace = await screen.findByRole('region', { name: '研究方法计划' })
    fireEvent.change(within(workspace).getByLabelText('审校意见'), { target: { value: '补充反身性边界' } })
    fireEvent.click(within(workspace).getByLabelText('阻断确认'))
    fireEvent.click(within(workspace).getByRole('button', { name: '提交审校' }))
    await waitFor(() => expect(api.reviewMethodPlan).toHaveBeenCalledWith('plan-1', {
      expected_version: 1,
      note: '补充反身性边界',
      blocking: true,
    }))
  })
})

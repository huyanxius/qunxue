import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import type { ResearchCycleSnapshot } from './researchCycleModel'
import { ResearchCyclePanel } from './ResearchCyclePanel'

const snapshot: ResearchCycleSnapshot = {
  schema_version: 'research-cycle-v1',
  task_id: 'task-1',
  version: 4,
  content_hash: 'sha256:cycle-4',
  analysis_content_hash: 'sha256:analysis-3',
  theory_plan_id: 'theory-plan-1',
  theory_plan_version: 2,
  evidence: [],
  gaps: [{
    gap_id: 'gap-1',
    source_kind: 'analysis',
    source_id: 'comparison-1',
    description: '缺少照护者的长期观察。',
    suggested_action: '在下一轮补充两次跟访。',
    destination: 'sampling',
    priority: 'high',
    analysis_content_hash: 'sha256:analysis-3',
    theory_plan_id: 'theory-plan-1',
    theory_plan_version: 2,
    status: 'open',
  }],
  project_facts: {
    material_count: 1,
    material_kinds: [['interview_transcript', 1]],
    case_count: 1,
    case_material_coverage: [['家庭甲', 1]],
    consent_scopes: [['project_only', 1]],
    sensitivity_levels: [['sensitive', 1]],
    pending_deidentification_count: 0,
    sampling_batches: ['第一轮'],
    analysis_counts: [['codes', 1], ['memos', 0], ['comparisons', 1]],
  },
  reporting_hints: [{
    guideline: 'COREQ',
    item_key: 'researcher_characteristics',
    label: '研究者特征与反思',
    status: 'missing',
    message: '报告时补充研究者位置与反思。',
    blocking: false,
  }],
  research_map_patch: { nodes: [], relations: [] },
}

afterEach(cleanup)

describe('ResearchCyclePanel', () => {
  it('shows traceable gap routing and non-blocking reporting coverage without a score or approval action', () => {
    render(<ResearchCyclePanel snapshot={snapshot} />)

    expect(screen.getByRole('region', { name: '证据缺口与下一轮材料' })).toHaveTextContent('缺少照护者的长期观察。')
    expect(screen.getByText('下一轮取样')).toBeInTheDocument()
    expect(screen.getByText('高优先级')).toBeInTheDocument()
    expect(screen.getByText('依据：分析 comparison-1 · 理论计划 v2 · 循环 v4')).toBeInTheDocument()
    expect(screen.getByText('COREQ · 研究者特征与反思')).toBeInTheDocument()
    expect(screen.getByText('只提示报告覆盖，不影响理论或方法判断。')).toBeInTheDocument()
    expect(screen.queryByText(/质量分|确认方法|批准/)).not.toBeInTheDocument()
  })

  it('keeps evidence, reporting hints and unknown service codes intact while translating the read-only cycle', () => {
    const gap = snapshot.gaps[0]
    const data = {
      ...snapshot,
      gaps: [gap, {
        ...gap, gap_id: 'gap-2', source_kind: 'future_source', source_id: 'future:7',
        priority: 'constructor', destination: 'new_collection', theory_plan_version: null,
        description: '扩充材料的原始说明', suggested_action: '下一次保留方言回答。',
      }],
      reporting_hints: [...snapshot.reporting_hints, {
        ...snapshot.reporting_hints[0], item_key: 'covered', label: '已覆盖的报告项', status: 'present',
      }],
    }
    const view = (locale: AppLocale) => (
      <AppLocaleContext.Provider value={{ locale, setLocale: () => undefined, text: (zh, en) => locale === 'en-US' ? en : zh }}>
        <ResearchCyclePanel snapshot={data} />
      </AppLocaleContext.Provider>
    )
    const { rerender } = render(view('zh-CN'))
    fireEvent.click(screen.getByText('报告覆盖提示（1）'))
    rerender(view('en-US'))
    expect(screen.getByRole('region', { name: 'Evidence gaps and next materials' })).toBeVisible()
    expect(screen.getByText('Next round of sampling')).toBeVisible()
    expect(screen.getByText('High priority')).toBeVisible()
    expect(screen.getByText('Based on: Analysis comparison-1 · Theory plan v2 · Cycle v4')).toBeVisible()
    expect(screen.getByText('Based on: future_source future:7 · Cycle v4')).toBeVisible()
    expect(screen.getByText('constructor')).toBeVisible()
    expect(screen.getByText('new_collection')).toBeVisible()
    expect(screen.getByText('下一次保留方言回答。')).toBeVisible()
    expect(screen.getByText('Reporting coverage (1)')).toBeVisible()
    expect(screen.getByText('COREQ · 研究者特征与反思')).toBeVisible()
    expect(screen.getByText('报告时补充研究者位置与反思。')).toBeVisible()
    expect(screen.queryByText(/已覆盖的报告项/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

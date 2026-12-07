import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { ResearchAnalysisPanel } from './ResearchAnalysisPanel'
import { ResearchAnalysisWorkspace } from './ResearchAnalysisWorkspace'
import type { CaseComparison, ResearchAnalysisSnapshot } from './researchAnalysisModel'

const taskId = 'synthetic-task'
const at = '2026-08-30T00:00:00Z'
const comparisonId = 'comparison-agent'
const title = '照护的邻里边界 • 研究者原稿'
const quote = '原访谈：“姑姑帮忙取饭。”'
const reason = '原始判断：回看两个家庭的记录。'
const chineseFallback = '案例比较判断未保存。'
const englishFallback = 'Case comparison decision could not be saved.'
const authorFields = [
  title, '邻居在什么时候介入？', '支持陈述原句', '反例原句', '矛盾原句',
  '也许与地理距离有关。', '缺少复访。', '核对两个家庭的安排。', '理论推断原句',
]
const candidate: CaseComparison = {
  comparison_id: comparisonId, task_id: taskId, title, question: authorFields[1],
  case_labels: ['案例：家庭 A', '家门口 B（作者标签）'], time_labels: ['访谈二'],
  findings: [
    { kind: 'support', statement: authorFields[2], annotation_ids: ['annotation-1'] },
    { kind: 'counterexample', statement: authorFields[3], annotation_ids: ['annotation-1'] },
    { kind: 'contradict', statement: authorFields[4], annotation_ids: ['annotation-1'] },
  ],
  competing_explanations: [authorFields[5]], evidence_gaps: [authorFields[6]],
  next_steps: [{ kind: 'interview', action: authorFields[7], priority: 'high' },
    { kind: 'observation', action: '观察笔记原文' },
    { kind: 'material_collection', action: '素材笔记原文' },
    { kind: 'research_question', action: '问题笔记原文' },
    { kind: 'future_kind', action: '尚无对应分类的作者原文' }],
  theory_implication: authorFields[8], source: 'agent', status: 'candidate', version: 4,
  created_at: at, decided_at: null, decision_reason: null,
  conversation_id: 'conversation-synthetic', agent_run_id: 'run-synthetic', agent_turn_id: 'turn-synthetic', tool_call_id: 'tool-synthetic',
}
const snapshot: ResearchAnalysisSnapshot = {
  task_id: taskId, codes: [], memos: [], comparisons: [candidate],
  annotations: [{
    annotation_id: 'annotation-1', task_id: taskId, material_id: 'material-1', segment_id: 'segment-1',
    parse_id: 'parse-1', segment_content_hash: 'a'.repeat(64), quote, quote_hash: 'b'.repeat(64),
    quote_start: 0, quote_end: quote.length, annotation_kind: 'descriptive', case_label: '家庭 A',
    observed_at: '访谈二', note: '材料原注', reflection: null, created_at: at,
    source_available: true, unavailable_reason: null,
    locator: { page: 4, paragraph: 2, section_path: [], block_index: null, line_start: null, line_end: null, char_start: null, char_end: null },
  }],
}
const rootPath = `/api/research-tasks/${taskId}`
const decisionPath = `${rootPath}/analysis/comparisons/${comparisonId}/decision`

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
}

function installTransport() {
  const reads: string[] = []
  const writes: { body: string; key: string | null; finish: (response: Response) => void }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init)
    const path = new URL(request.url).pathname
    if (request.method === 'GET') {
      reads.push(path)
      if (path === rootPath + '/analysis') return json(snapshot)
      if (path === rootPath + '/materials') return json({ task_id: taskId, items: [] })
      if (path === rootPath + '/research-cycle') return json({ schema_version: 'research-cycle-v1', task_id: taskId, gaps: [] })
    }
    if (request.method === 'POST' && path === decisionPath) {
      const body = await request.text()
      return new Promise<Response>((finish) => writes.push({
        body, key: request.headers.get('Idempotency-Key'), finish,
      }))
    }
    throw new Error(`Unexpected fixture request: ${request.method} ${path}`)
  }))
  return { reads, writes }
}

function localeContext(locale: AppLocale) {
  return { locale, setLocale: () => undefined, text: (zh: string, en: string) => locale === 'en-US' ? en : zh }
}

function panel(locale: AppLocale, embedded = false) {
  return (
    <AppLocaleContext.Provider value={localeContext(locale)}>
      <ResearchAnalysisPanel taskId={taskId} embedded={embedded} />
    </AppLocaleContext.Provider>
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('standalone Agent case-comparison locale', () => {
  it('localizes diagnosis, controls, retry and confirmed card without rewriting evidence or the decision', async () => {
    const { reads, writes } = installTransport()
    const { rerender } = render(panel('en-US'))
    const review = await screen.findByRole('region', { name: 'Case comparisons' })
    expect(within(review).getByRole('heading', { name: 'Comparisons awaiting review' })).toBeVisible()
    const card = within(await within(review).findByRole('article', { name: `Case comparison awaiting review: ${title}` }))
    for (const text of [
      'Agent suggestion · Awaiting review', 'Supporting evidence', 'Counterexamples', 'Contradictory material',
      'Competing explanations', 'Evidence gaps', 'Next actions', 'Theoretical implications', 'Interview',
      'Observation', 'Collect more material', 'Revise the research question', 'future_kind', 'Decision rationale',
      ...authorFields, '案例：家庭 A · 家门口 B（作者标签）',
    ]) {
      expect(card.getByText(text, { exact: true })).toBeVisible()
    }
    expect(screen.getByText(quote, { exact: true })).toBeVisible()
    const input = card.getByRole('textbox', { name: 'Reason for the case comparison decision' })
    const confirm = card.getByRole('button', { name: 'Confirm case comparison' })
    expect(confirm).toBeDisabled()
    fireEvent.change(input, { target: { value: '    ' } })
    expect(confirm).toBeDisabled()
    const draft = `  ${reason}  `
    fireEvent.change(input, { target: { value: draft } })
    const initialReads = [...reads]
    fireEvent.click(confirm)
    await waitFor(() => expect(writes).toHaveLength(1))

    rerender(panel('zh-CN'))
    const chinese = within(screen.getByRole('article', { name: `案例比较候选：${title}` }))
    expect(chinese.getByRole('textbox', { name: '案例比较判断依据' })).toBe(input)
    expect(input).toBeDisabled()
    expect(input).toHaveValue(draft)
    expect(chinese.getByRole('button', { name: '确认案例比较' })).toBeDisabled()
    expect(chinese.getByRole('button', { name: '拒绝案例比较' })).toBeDisabled()
    await act(async () => writes[0].finish(new Response(null, { status: 503 })))
    expect(await chinese.findByRole('alert')).toHaveTextContent(chineseFallback)

    rerender(panel('en-US'))
    expect(card.getByRole('alert')).toHaveTextContent(englishFallback)
    expect(input).toHaveValue(draft)
    expect(reads).toEqual(initialReads)
    expect(writes).toHaveLength(1)
    fireEvent.click(confirm)
    await waitFor(() => expect(writes).toHaveLength(2))
    expect(writes.map(({ body }) => body)).toEqual([
      JSON.stringify({ decision: 'confirmed', reason, expected_version: 4 }),
      JSON.stringify({ decision: 'confirmed', reason, expected_version: 4 }),
    ])
    expect(writes.every(({ key }) => key?.startsWith('research-analysis:'))).toBe(true)
    await act(async () => writes[1].finish(json({
      ...candidate, status: 'confirmed', version: 5, decided_at: at, decision_reason: reason,
    })))
    const saved = within(await within(review).findByRole('article', { name: `Confirmed case comparison: ${title}` }))
    expect(saved.getByText('Confirmed by the researcher · Case comparison', { exact: true })).toBeVisible()
    expect(saved.getByRole('heading', { name: 'Supporting evidence' })).toBeVisible()
    expect(within(review).getByRole('heading', { name: 'Confirmed comparisons' })).toBeVisible()
    expect(authorFields.every((text) => saved.queryByText(text, { exact: true }) !== null)).toBe(true)
    expect(screen.getByRole('status')).toHaveTextContent('Case comparison confirmed.')
    expect(reads).toEqual([...initialReads, rootPath + '/research-cycle'])
  })

  it('preserves an authentic conflict even when the server detail matches the Chinese fallback', async () => {
    const { reads, writes } = installTransport()
    const { rerender } = render(panel('zh-CN'))
    const card = within(await screen.findByRole('article', { name: `案例比较候选：${title}` }))
    fireEvent.change(card.getByRole('textbox', { name: '案例比较判断依据' }), { target: { value: reason } })
    fireEvent.click(card.getByRole('button', { name: '拒绝案例比较' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    await act(async () => writes[0].finish(json({ error: { code: 'version_conflict', message: chineseFallback } }, 409)))
    const initialReads = [...reads]
    rerender(panel('en-US'))
    expect(card.getByRole('alert').textContent).toBe(chineseFallback)
    expect(card.getByRole('textbox', { name: 'Reason for the case comparison decision' })).toHaveValue(reason)
    expect(reads).toEqual(initialReads)
    expect(writes).toHaveLength(1)
    expect(JSON.parse(writes[0].body)).toEqual({ decision: 'rejected', reason, expected_version: 4 })
  })

  it('leaves the separate embedded review presentation Chinese under an English interface', async () => {
    const { writes } = installTransport()
    render(panel('en-US', true))
    const review = await screen.findByRole('region', { name: '案例比较' })
    const card = within(within(review).getByRole('article', { name: `案例比较候选：${title}` }))
    expect(card.getByRole('heading', { name: '支持证据' })).toBeVisible()
    expect(card.getByRole('button', { name: '确认案例比较' })).toBeDisabled()
    expect(writes).toHaveLength(0)
  })

  it('keeps manual comparison labels and enum payload untouched in the English standalone workspace', () => {
    const create = vi.fn()
    render(
      <AppLocaleContext.Provider value={localeContext('en-US')}>
        <ResearchAnalysisWorkspace
          snapshot={{ ...snapshot, comparisons: [{ ...candidate, source: 'user', status: 'confirmed' }] }}
          selectedMaterialId={null} onCreateCode={vi.fn()} onCreateMemo={vi.fn()} onDecideCode={vi.fn()} onDecideMemo={vi.fn()}
          onCreateComparison={create}
        />
      </AppLocaleContext.Provider>,
    )
    const manualCard = within(screen.getByRole('article', { name: `已确认案例比较：${title}` }))
    expect(manualCard.getByRole('heading', { name: '支持证据' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '建立案例比较' }))
    const form = within(screen.getByRole('form', { name: '建立案例比较' }))
    for (const label of ['案例：家庭 A', '时间：访谈二', quote]) fireEvent.click(form.getByRole('checkbox', { name: label }))
    for (const [name, value] of [
      ['比较标题', '原有标题'], ['比较问题', '原有问题'], ['支持证据', '原有陈述'],
      ['理论含义', '原有解释'], ['下一步行动', '原有计划'],
    ]) fireEvent.change(form.getByRole('textbox', { name }), { target: { value } })
    expect(form.getByRole('option', { name: '访谈' })).toHaveValue('interview')
    fireEvent.click(form.getByRole('button', { name: '保存案例比较' }))
    expect(create).toHaveBeenCalledWith({
      title: '原有标题', question: '原有问题', case_labels: ['案例：家庭 A', '时间：访谈二'], time_labels: ['访谈二'],
      findings: [{ kind: 'support', statement: '原有陈述', annotation_ids: ['annotation-1'] }],
      competing_explanations: [], evidence_gaps: [], theory_implication: '原有解释',
      next_steps: [{ kind: 'interview', action: '原有计划', priority: 'medium' }],
    })
  })
})

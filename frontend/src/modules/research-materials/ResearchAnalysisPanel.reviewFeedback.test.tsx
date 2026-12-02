import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { ResearchAnalysisPanel } from './ResearchAnalysisPanel'
import type { ResearchAnalysisSnapshot } from './researchAnalysisModel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const routes = {
  code: 'codes/code-1/decision',
  memo: 'memos/memo-1/decision',
  comparison: 'comparisons/comparison-1/decision',
  theme: 'workspace/themes/theme-1/decision',
} as const
type Kind = keyof typeof routes
type Decision = 'confirmed' | 'rejected'

const at = '2026-08-30T00:00:00Z'
const reason = '第二段原话给出照护分工的反例。'
const quote = '妹妹先接孩子，舅舅负责周末照料。'
const untouchedError = '记录版本已更新，请核对后再决定。'
const titles = {
  code: '照护分工建议',
  memo: '注意亲属接力',
  comparison: '两个家庭的不同安排',
  theme: '亲属网络补位',
} as const
const versions = { code: 4, memo: 2, comparison: 7, theme: 3 } as const
const evidence = {
  source: 'agent', status: 'candidate', created_at: at, decided_at: null, decision_reason: null,
} as const
const trace = { conversation_id: null, agent_run_id: null, agent_turn_id: null, tool_call_id: null }

function makeSnapshot(taskId: string): ResearchAnalysisSnapshot {
  return {
    task_id: taskId,
    annotations: [{
      annotation_id: 'annotation-1', task_id: taskId, material_id: 'material-1', parse_id: 'parse-1',
      segment_id: 'segment-1', segment_content_hash: 'a'.repeat(64), quote, quote_hash: 'b'.repeat(64),
      quote_start: 0, quote_end: quote.length,
      locator: { page: 4, paragraph: 2, section_path: [], line_start: null, line_end: null, char_start: null, char_end: null, block_index: null },
      case_label: '家庭甲', observed_at: null, annotation_kind: 'descriptive',
      note: '具体安排', reflection: null, created_at: at, source_available: true, unavailable_reason: null,
    }],
    codes: [{
      ...evidence, ...trace, task_id: taskId, code_id: taskId === 'task-1' ? 'code-1' : `${taskId}-code-1`,
      label: taskId === 'task-1' ? titles.code : '另一个项目的独立候选',
      definition: '由亲属轮流承担的日常照料。', annotation_ids: ['annotation-1'],
      rationale: '候选判断原文', version: versions.code,
    }],
    memos: [{
      ...evidence, ...trace, task_id: taskId, memo_id: 'memo-1', title: titles.memo,
      content: '备忘草稿原文', memo_kind: 'analytic', annotation_ids: ['annotation-1'], code_ids: [],
      version: versions.memo,
    }],
    comparisons: [{
      ...evidence, ...trace, task_id: taskId, comparison_id: 'comparison-1', title: titles.comparison,
      question: '谁承担了照护？', case_labels: ['家庭甲', '家庭乙'], time_labels: [],
      findings: [{ kind: 'counterexample', statement: '家庭甲并非单独照护。', annotation_ids: ['annotation-1'] }],
      competing_explanations: [], evidence_gaps: [], next_steps: [],
      theory_implication: '亲属的可用时间不同。', version: versions.comparison,
    }],
    method_presets: [{
      method: 'thematic_analysis', label: '主题分析', primary_view: 'themes',
      matrix_axes: ['个案', '主题'], prompts: '发展共享意义模式。', guardrails: '代码不等于主题。',
    }],
    workspace: {
      schema_version: 'qualitative-workspace-v1', content_hash: 'e'.repeat(64),
      method_preset: { method: 'thematic_analysis', version: 1, updated_at: at },
      codebook_entries: [], memo_links: [], case_profiles: [], formal_themes: [], matrix_cells: [],
      candidate_themes: [{
        ...evidence, theme_id: 'theme-1', label: titles.theme, central_concept: '原始主题内容',
        code_ids: [], annotation_ids: ['annotation-1'], version: versions.theme,
      }],
    },
  }
}

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function installResearchTransport() {
  const reads: string[] = []
  const writes: {
    url: string
    body: string
    idempotencyKey: string | null
    settle: (status: 200 | 403 | 409 | 503) => void
  }[] = []
  const snapshots = new Map<string, ResearchAnalysisSnapshot>()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init)
    const path = new URL(request.url).pathname
    const match = path.match(/^\/api\/research-tasks\/([^/]+)\/(.+)$/)
    if (!match) throw new Error(`Unexpected URL: ${path}`)
    const [, taskId, resource] = match
    if (!snapshots.has(taskId)) snapshots.set(taskId, makeSnapshot(taskId))
    const data = snapshots.get(taskId)!
    if (request.method === 'GET') {
      reads.push(path)
      if (resource === 'analysis') return response(data)
      if (resource === 'materials') return response({ task_id: taskId, items: [] })
      if (resource === 'research-cycle') return response({ schema_version: 'research-cycle-v1', task_id: taskId, gaps: [] })
    }
    const kind = (Object.keys(routes) as Kind[]).find((key) => `analysis/${routes[key]}` === resource)
    if (request.method !== 'POST' || !kind) throw new Error(`Unexpected request: ${request.method} ${path}`)
    const body = await request.text()
    const submitted = JSON.parse(body) as { decision: Decision; reason: string }
    const result = { status: submitted.decision, decided_at: at, decision_reason: submitted.reason, version: versions[kind] + 1 }
    return new Promise<Response>((resolve) => writes.push({
      url: path, body, idempotencyKey: request.headers.get('Idempotency-Key'),
      settle: (status) => {
        if (status !== 200) {
          resolve(response({ error: { message: untouchedError } }, status))
          return
        }
        const source = snapshots.get(taskId)!
        switch (kind) {
          case 'code': {
            const saved = { ...source.codes[0], ...result }
            snapshots.set(taskId, { ...source, codes: [saved] })
            resolve(response(saved))
            break
          }
          case 'memo': {
            const saved = { ...source.memos[0], ...result }
            snapshots.set(taskId, { ...source, memos: [saved] })
            resolve(response(saved))
            break
          }
          case 'comparison': {
            const saved = { ...source.comparisons[0], ...result }
            snapshots.set(taskId, { ...source, comparisons: [saved] })
            resolve(response(saved))
            break
          }
          case 'theme': {
            const workspace = source.workspace!
            const saved = { ...workspace.candidate_themes[0], ...result }
            snapshots.set(taskId, { ...source, workspace: { ...workspace, candidate_themes: [], formal_themes: [saved] } })
            resolve(response(saved))
            break
          }
        }
      },
    }))
  }))
  return { reads, writes }
}

function panel(locale: AppLocale, onChanged: () => void, taskId = 'task-1') {
  return (
    <AppLocaleContext.Provider value={{ locale, setLocale: () => undefined, text: (zh, en) => locale === 'en-US' ? en : zh }}>
      <ResearchAnalysisPanel taskId={taskId} onChanged={onChanged} embedded />
    </AppLocaleContext.Provider>
  )
}

function getPanel() {
  return screen.getByRole('region', { name: '分析' })
}

function successBanner() {
  return getPanel().querySelector<HTMLElement>('p[role="status"].is-success')
}

async function review(kind: Kind, decision: Decision, locale: AppLocale) {
  const en = locale === 'en-US'
  if (kind === 'theme') {
    const region = await within(getPanel()).findByRole('region', { name: '待确认主题' })
    fireEvent.change(within(region).getByRole('textbox', { name: `主题确认依据：${titles.theme}` }), { target: { value: ` ${reason} ` } })
    fireEvent.click(within(region).getByRole('button', { name: '确认主题' }))
    return
  }
  const name = kind === 'comparison' ? `案例比较候选：${titles.comparison}` : en
    ? `${kind === 'code' ? 'Code suggestion' : 'Memo draft'}: ${titles[kind]}`
    : `${kind === 'code' ? '候选编码' : '备忘草稿'}：${titles[kind]}`
  const card = await within(getPanel()).findByRole('article', { name })
  const label = kind === 'comparison' ? '案例比较判断依据' : en ? 'Reason for your decision' : '判断依据'
  const action = kind === 'comparison'
    ? `${decision === 'confirmed' ? '确认' : '拒绝'}案例比较`
    : en ? `${decision === 'confirmed' ? 'Confirm' : 'Reject'} ${kind === 'code' ? 'code suggestion' : 'memo draft'}`
      : `${decision === 'confirmed' ? '确认' : '拒绝'}${kind === 'code' ? '候选编码' : '备忘草稿'}`
  fireEvent.change(within(card).getByRole('textbox', { name: label }), { target: { value: ` ${reason} ` } })
  fireEvent.click(within(card).getByRole('button', { name: action }))
}

const outcomes = [
  ['code', 'confirmed', '候选编码已确认。', 'Code suggestion confirmed.'],
  ['code', 'rejected', '候选编码已拒绝。', 'Code suggestion rejected.'],
  ['memo', 'confirmed', '备忘草稿已确认。', 'Memo draft confirmed.'],
  ['memo', 'rejected', '备忘草稿已拒绝。', 'Memo draft rejected.'],
  ['comparison', 'confirmed', '案例比较已确认。', 'Case comparison confirmed.'],
  ['comparison', 'rejected', '案例比较已拒绝。', 'Case comparison rejected.'],
  ['theme', 'confirmed', '候选主题已确认。', 'Theme suggestion confirmed.'],
] as const

describe('manual review feedback on the analysis panel', () => {
  it.each(outcomes)('publishes %s %s only after its write, in the displayed language', async (kind, decision, zh, en) => {
    const { reads, writes } = installResearchTransport()
    const onChanged = vi.fn()
    const view = render(panel('zh-CN', onChanged))
    await review(kind, decision, 'zh-CN')
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toMatchObject({
      url: `/api/research-tasks/task-1/analysis/${routes[kind]}`,
      body: JSON.stringify({ decision, reason, expected_version: versions[kind] }),
      idempotencyKey: expect.stringMatching(/^research-analysis:.+/),
    })
    expect(successBanner()).toBeNull()
    await act(async () => writes[0].settle(200))
    await waitFor(() => expect(successBanner()?.textContent).toBe(zh))

    view.rerender(panel('en-US', onChanged))
    expect(successBanner()?.textContent).toBe(en)
    expect(within(getPanel()).getByText(quote)).toBeVisible()
    expect(writes).toHaveLength(1)
    expect(reads.filter((path) => path.endsWith('/analysis'))).toHaveLength(kind === 'theme' ? 2 : 1)
    expect(onChanged).toHaveBeenCalledTimes(kind === 'theme' ? 1 : 0)
  })

  it('replaces old success with no success while the next review is pending or rejected by the server', async () => {
    const { writes } = installResearchTransport()
    const onChanged = vi.fn()
    render(panel('en-US', onChanged))
    await review('code', 'confirmed', 'en-US')
    await waitFor(() => expect(writes).toHaveLength(1))
    await act(async () => writes[0].settle(200))
    // Accept either baseline language here: the regression under test is the stale status, not its translation.
    expect(successBanner()).not.toBeNull()

    await review('memo', 'rejected', 'en-US')
    await waitFor(() => expect(writes).toHaveLength(2))
    expect(successBanner()).toBeNull()
    await act(async () => writes[1].settle(409))
    expect((await within(getPanel()).findByRole('alert')).textContent).toBe(untouchedError)
    expect(successBanner()).toBeNull()
    expect(within(getPanel()).getByRole('textbox', { name: 'Reason for your decision' })).toHaveValue(` ${reason} `)
    expect(onChanged).not.toHaveBeenCalled()
    expect(writes).toHaveLength(2)
  })

  it('keeps an earlier late success from obscuring the latest permission error', async () => {
    const { writes } = installResearchTransport()
    const onChanged = vi.fn()
    render(panel('en-US', onChanged))
    await review('code', 'confirmed', 'en-US')
    await waitFor(() => expect(writes).toHaveLength(1))
    await review('memo', 'confirmed', 'en-US')
    await waitFor(() => expect(writes).toHaveLength(2))
    await act(async () => writes[1].settle(403))
    await act(async () => writes[0].settle(200))

    expect((await within(getPanel()).findByRole('alert')).textContent).toBe(untouchedError)
    expect(successBanner()).toBeNull()
    const confirmed = within(getPanel()).getByRole('region', { name: 'Confirmed analysis' })
    expect(within(confirmed).getByText(titles.code)).toBeVisible()
    expect(within(getPanel()).getByRole('article', { name: `Memo draft: ${titles.memo}` })).toBeVisible()
    expect(writes).toHaveLength(2)
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('preserves the same card on a late error and announces only its manual retry success', async () => {
    const { writes } = installResearchTransport()
    const onChanged = vi.fn()
    render(panel('en-US', onChanged))
    await review('memo', 'rejected', 'en-US')
    await waitFor(() => expect(writes).toHaveLength(1))
    const card = within(getPanel()).getByRole('article', { name: `Memo draft: ${titles.memo}` })
    const confirm = within(card).getByRole('button', { name: 'Confirm memo draft' })
    expect(confirm).toBeDisabled()
    fireEvent.click(confirm)
    expect(writes).toHaveLength(1)
    expect(successBanner()).toBeNull()

    await act(async () => writes[0].settle(503))
    expect((await within(card).findByRole('alert')).textContent).toBe(untouchedError)
    expect(within(card).getByRole('textbox', { name: 'Reason for your decision' })).toHaveValue(` ${reason} `)
    expect(successBanner()).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'Reject memo draft' }))
    await waitFor(() => expect(writes).toHaveLength(2))
    expect(writes[1].body).toBe(writes[0].body)
    expect(writes[1].idempotencyKey).not.toBe(writes[0].idempotencyKey)
    await act(async () => writes[1].settle(200))
    expect(successBanner()?.textContent).toBe('Memo draft rejected.')
    expect(card).not.toBeInTheDocument()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('does not resurrect another project’s late success when the reader comes back', async () => {
    const { reads, writes } = installResearchTransport()
    const onChanged = vi.fn()
    const view = render(panel('zh-CN', onChanged))
    await review('code', 'confirmed', 'zh-CN')
    await waitFor(() => expect(writes).toHaveLength(1))

    view.rerender(panel('zh-CN', onChanged, 'task-2'))
    await waitFor(() => expect(reads).toContain('/api/research-tasks/task-2/analysis'))
    await act(async () => writes[0].settle(200))
    expect(successBanner()).toBeNull()
    expect(await within(getPanel()).findByRole('article', { name: '候选编码：另一个项目的独立候选' })).toBeVisible()

    view.rerender(panel('zh-CN', onChanged))
    await waitFor(() => expect(reads.filter((path) => path === '/api/research-tasks/task-1/analysis')).toHaveLength(2))
    expect(successBanner()).toBeNull()
    expect(writes).toHaveLength(1)
    expect(onChanged).not.toHaveBeenCalled()
  })
})

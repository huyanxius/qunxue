import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { ResearchAnalysisPanel } from './ResearchAnalysisPanel'
import type { AnalysisCodingPlan, ResearchAnalysisSnapshot } from './researchAnalysisModel'

const task = 'receipt-fixture-task'
const id = 'internal-plan-fixture-id'
const title = '合成编码方案 / Verified excerpts'
const reason = '已核对三段合成原文。'
const when = '2026-12-03T00:00:00Z'
const version = 4
const quotes = ['姐姐负责放学后的照护', '弟弟负责周末采购', '邻居帮忙接送孩子']
type Decision = 'confirmed' | 'rejected'

function plan(status = 'candidate'): AnalysisCodingPlan {
  return {
    plan_id: id, task_id: task, title, rationale: '合成材料中的照护分工。',
    source: 'agent', status, version, created_at: when, conversation_id: null, agent_run_id: null,
    agent_turn_id: null, tool_call_id: null, decided_at: null, decision_reason: null,
    items: quotes.map((quote, index) => ({
      item_id: 'internal-item-' + (index + 1), material_id: 'fixture-material', parse_id: 'fixture-parse',
      segment_id: 'fixture-segment-' + index, segment_content_hash: 'a'.repeat(64), quote, quote_hash: 'b'.repeat(64),
      quote_start: 0, quote_end: quote.length,
      locator: { page: 1, section_path: [], paragraph: index + 1, line_start: null, line_end: null, char_start: null, char_end: null, block_index: null },
      code_id: 'confirmed-code', code_label: '照护安排', code_definition: '合成访谈中明确的照护安排。',
      codebook_version: null, confidence: .85, rationale: '合成证据。', status,
      annotation_id: status === 'applied' ? 'plan-annotation-' + index : null, decision_reason: null,
    })),
  }
}

const path = '/api/research-tasks/' + task + '/analysis/coding-plans/' + id

function install(initialStatus: string, returnStatus: string) {
  let current = plan(initialStatus)
  const writes: { url: string; body: unknown; idempotency: string | null }[] = []
  const respond = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init)
    const url = new URL(req.url).pathname
    if (req.method === 'GET') {
      const evidence: ResearchAnalysisSnapshot = {
        task_id: task, annotations: [], codes: [], memos: [], comparisons: [], coding_plans: [current],
      }
      if (url.endsWith('/analysis')) return respond(evidence)
      if (url.endsWith('/materials')) return respond({ task_id: task, items: [] })
      if (url.endsWith('/research-cycle')) return respond({ schema_version: 'research-cycle-v1', task_id: task, gaps: [] })
    }
    if (req.method !== 'POST' || ![path + '/decision', path + '/revoke'].includes(url)) throw new Error('Unexpected fixture request ' + url)
    const body = await req.json() as { expected_version: number; decisions?: { item_id: string; decision: Decision; reason: string }[]; reason?: string }
    writes.push({ url, body, idempotency: req.headers.get('Idempotency-Key') })
    current = { ...current, status: returnStatus, version: current.version + 1, decided_at: when,
      items: current.items.map((item, index) => {
        const disposition = body.decisions?.find((x) => x.item_id === item.item_id)
        const status = url.endsWith('/revoke') ? 'revoked' : disposition?.decision === 'confirmed' ? 'applied' : 'rejected'
        return { ...item, status, decision_reason: disposition?.reason ?? body.reason ?? null,
          annotation_id: status === 'applied' ? 'plan-annotation-' + index : item.annotation_id }
      }),
    }
    return respond(current)
  }))
  return writes
}

function mount(initialLocale: AppLocale) {
  function Fixture() {
    const [locale, setLocale] = useState<AppLocale>(initialLocale)
    return (
      <AppLocaleContext.Provider value={{ locale, setLocale, text: (zh, en) => locale === 'en-US' ? en : zh }}>
        <button type="button" onClick={() => setLocale('zh-CN')}>Switch fixture language</button>
        <ResearchAnalysisPanel taskId={task} />
      </AppLocaleContext.Provider>
    )
  }
  return render(<Fixture />)
}

const region = (locale: AppLocale) => screen.getByRole('region', { name: locale === 'en-US' ? 'Analysis' : '分析' })
const candidate = '编码计划候选：' + title
const applied = '已应用编码计划：' + title
const success = (locale: AppLocale) => region(locale).querySelector('.qx-message.is-success[role=status]')

async function decide(decisions: readonly Decision[], writes: ReturnType<typeof install>) {
  const card = await screen.findByRole('article', { name: candidate })
  expect(Array.from(card.querySelectorAll('blockquote'), x => x.textContent)).toEqual(quotes)
  const button = (index: number) => within(card.querySelectorAll<HTMLElement>('.research-analysis-plan__item')[index])
    .getByRole('button', { name: decisions[index] === 'confirmed' ? '确认此项' : '拒绝此项' })
  expect(button(0)).toBeDisabled()
  fireEvent.change(within(card).getByRole('textbox', { name: '编码计划判断依据' }), { target: { value: reason } })
  // Pick out of order; the outgoing decisions and visible item numbers follow the saved plan.
  fireEvent.click(button(2))
  fireEvent.click(button(0))
  expect(writes).toHaveLength(0)
  fireEvent.click(button(1))
  await waitFor(() => expect(screen.queryByRole('article', { name: candidate })).not.toBeInTheDocument())
  expect(writes).toEqual([{
    url: path + '/decision', body: { expected_version: version, decisions: decisions.map((decision, index) => ({
      item_id: 'internal-item-' + (index + 1), decision, reason,
    })) }, idempotency: expect.any(String),
  }])
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const outcomes = [
  {
    state: 'applied', decisions: ['confirmed', 'confirmed', 'confirmed'],
    zh: '编码计划已应用，原文标记已回写。', en: 'Coding plan applied. Source annotations added.',
  },
  {
    state: 'rejected', decisions: ['rejected', 'rejected', 'rejected'],
    zh: '编码计划已全部拒绝，未新增原文标记。', en: 'Coding plan rejected. No source annotations were added.',
  },
  {
    state: 'partially_applied', decisions: ['confirmed', 'rejected', 'rejected'],
    zh: '已应用 1/3 项。第 2、3 项已拒绝，未添加原文标记。',
    en: 'Applied 1 of 3 items. Rejected and not marked in the source: items 2, 3.',
  },
] as const

describe.each(['zh-CN', 'en-US'] as const)('coding plan receipts in %s', locale => {
  it.each(outcomes)('describes $state from the saved status and does not expose internal IDs', async expected => {
    const writes = install('candidate', expected.state)
    mount(locale)
    await decide(expected.decisions, writes)
    expect(success(locale)).toHaveTextContent(locale === 'en-US' ? expected.en : expected.zh)
    expect(success(locale)).not.toHaveTextContent('internal-')
    if (locale === 'en-US' && expected.state === 'partially_applied') {
      fireEvent.click(screen.getByRole('button', { name: 'Switch fixture language' }))
      expect(success('zh-CN')).toHaveTextContent(expected.zh)
      expect(writes).toHaveLength(1)
    }
  })

  it('describes a real revoked outcome without the wrong applied result', async () => {
    const writes = install('applied', 'revoked')
    mount(locale)
    const row = await screen.findByRole('article', { name: applied })
    fireEvent.change(within(row).getByRole('textbox', { name: '撤销编码计划理由' }), { target: { value: reason } })
    fireEvent.click(within(row).getByRole('button', { name: '撤销本批次' }))
    await waitFor(() => expect(screen.queryByRole('article', { name: applied })).not.toBeInTheDocument())
    expect(success(locale)).toHaveTextContent(locale === 'en-US' ? 'Coding plan revoked. Existing codes were kept.' : '编码计划已撤销，既有代码保留。')
    expect(writes).toEqual([{ url: path + '/revoke', body: { expected_version: version, reason }, idempotency: expect.any(String) }])
  })
})

it('does not imply success for an unexpected status in a decision reply', async () => {
  const writes = install('candidate', 'future_fixture_status')
  mount('en-US')
  await decide(['confirmed', 'confirmed', 'confirmed'], writes)
  expect(success('en-US')).toBeNull()
})

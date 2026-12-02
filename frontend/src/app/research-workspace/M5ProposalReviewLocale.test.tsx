import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { type M5Proposal, M5ProposalReview } from './M5ProposalReview'

afterEach(cleanup)

const proposal: M5Proposal = {
  proposalId: 'same-proposal-7',
  status: 'pending',
  kind: 'revise_section',
  targetLabel: '研究伦理',
  before: '旧版原文保留',
  after: '模型建议原文保留',
  rationale: '模型理由原文保留',
  provenance: { releaseLabel: 'Release-X1', modelLabel: 'provider · model', agentRunLabel: 'run-8' },
}

const view = (locale: AppLocale, props: ComponentProps<typeof M5ProposalReview>) => (
  <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
    <M5ProposalReview {...props} />
  </AppLocaleContext.Provider>
)

it('switches the review and required feedback to English without rewriting or submitting content', async () => {
  const comment = '审阅者原样理由'
  const rawError = '服务器原文：这条意见暂未保存'
  const onReject = vi.fn().mockRejectedValueOnce(new Error(rawError)).mockResolvedValueOnce(undefined)
  const onAccept = vi.fn()
  const props = { proposal, onAccept, onReject }
  const { rerender } = render(view('zh-CN', props))
  const initial = screen.getByRole('textbox', { name: '拒绝理由（必填，将写入审阅记录）' })
  fireEvent.change(initial, { target: { value: `  ${comment}  ` } })

  rerender(view('en-US', props))
  const card = screen.getByRole('article', { name: 'Proposed changes to 研究伦理' })
  const reason = within(card).getByRole('textbox', { name: 'Rejection reason (required, saved in the review record)' })
  const reject = within(card).getByRole('button', { name: 'Reject suggestion' })
  expect(reason).toBeRequired()
  expect(reason).toHaveValue(`  ${comment}  `)
  expect(within(card).getByRole('region', { name: 'Before' })).toHaveTextContent(proposal.before!)
  expect(within(card).getByRole('region', { name: 'Proposed draft' })).toHaveTextContent(proposal.after)
  expect(within(card).getByText(proposal.rationale)).toBeVisible()
  expect(within(card).getByText(proposal.provenance.modelLabel)).toBeVisible()
  expect(onReject).not.toHaveBeenCalled()
  expect(onAccept).not.toHaveBeenCalled()

  fireEvent.click(reject)
  expect(await within(card).findByText(rawError)).toBeVisible()
  expect(reason).toHaveValue(`  ${comment}  `)
  expect(reject).toBeEnabled()
  fireEvent.click(reject)
  expect(await within(card).findByText('Suggestion rejected. The formal document was not changed.')).toBeVisible()
  expect(onReject.mock.calls).toEqual([[proposal.proposalId, comment], [proposal.proposalId, comment]])
  expect(onAccept).not.toHaveBeenCalled()
})

it('keeps both explicit actions locked while approval is pending across an interface-language change', async () => {
  let release!: () => void
  const onAccept = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
  const onReject = vi.fn()
  const props = { proposal, onAccept, onReject }
  const { rerender } = render(view('en-US', props))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '不能与接受一起发出' } })
  fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' }))
  expect(screen.getByRole('button', { name: 'Reject suggestion' })).toBeDisabled()

  rerender(view('zh-CN', props))
  const sameCard = screen.getByRole('article', { name: '研究伦理修改建议' })
  expect(sameCard).toHaveAttribute('aria-busy', 'true')
  const locked = within(sameCard).getByRole('button', { name: '接受建议' })
  expect(locked).toBeDisabled()
  fireEvent.click(locked)
  release()
  expect(await within(sameCard).findByText('建议已接受，正式文档已生成新版本。')).toBeVisible()
  expect(sameCard).toHaveAttribute('aria-busy', 'false')
  expect(onAccept.mock.calls).toEqual([[proposal.proposalId]])
  expect(onReject).not.toHaveBeenCalled()
})

it('distinguishes local fallback copy from a server-supplied abort decision', async () => {
  const onAccept = vi.fn().mockRejectedValueOnce(null)
  const onReject = vi.fn()
  const props = { proposal, onAccept, onReject }
  const { rerender } = render(view('en-US', props))
  fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' }))
  expect(await screen.findByText('Could not process the suggestion. Try again.')).toBeVisible()
  rerender(view('zh-CN', props))
  expect(screen.getByRole('status')).toHaveTextContent('处理建议失败，请重试。')

  const rawDecision = '原来的中断决定，原样保留'
  // A fresh proposal card has no outstanding client-side error.
  cleanup()
  render(view('en-US', { ...props, proposal: { ...proposal, status: 'aborted', decisionReason: rawDecision } }))
  expect(screen.getByText('Generation interrupted')).toBeVisible()
  expect(screen.getByRole('status').textContent).toBe(rawDecision)
  expect(screen.getByRole('button', { name: 'Accept suggestion' })).toBeDisabled()
  expect(onAccept).toHaveBeenCalledTimes(1)
  expect(onReject).not.toHaveBeenCalled()
})

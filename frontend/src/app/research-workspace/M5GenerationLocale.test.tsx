import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { M5GenerationState, type M5GenerationAttempt } from './M5GenerationState'

afterEach(cleanup)

const originalPlan = '已确认方案 · plan-700'
const rawFailure = '服务端原样消息：这次尚未生成，不翻译。'
const view = (locale: AppLocale, props: ComponentProps<typeof M5GenerationState>) => (
  <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
    <M5GenerationState {...props} />
  </AppLocaleContext.Provider>
)

it('changes only generation copy during a running and explicitly retried request', async () => {
  let fail!: (e: Error) => void
  const onGenerate = vi.fn<(attempt: M5GenerationAttempt) => Promise<void>>()
    .mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject }))
    .mockResolvedValueOnce(undefined)
  const createIdempotencyKey = vi.fn(() => 'exact-generation-request')
  const props = { theoryPlanLabel: originalPlan, onGenerate, createIdempotencyKey }
  const { rerender } = render(view('en-US', props))
  expect(screen.getByRole('region', { name: 'Start from the approved plan' })).toBeVisible()
  expect(screen.getByText(originalPlan)).toBeVisible()
  expect(onGenerate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Generate a research framework draft' }))
  expect(screen.getByRole('button', { name: 'Generating draft' })).toBeDisabled()

  rerender(view('zh-CN', props))
  const pending = screen.getByRole('button', { name: '正在生成草稿' })
  expect(pending).toBeDisabled()
  fireEvent.click(pending)
  fail(new Error(rawFailure))
  expect(await screen.findByText(rawFailure)).toBeVisible()
  rerender(view('en-US', props))
  expect(screen.getByRole('status').textContent).toBe(rawFailure)
  expect(onGenerate).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Retry the original request' }))
  expect(await screen.findByText('Draft generated. Review the suggestions before accepting them.')).toBeVisible()
  expect(onGenerate).toHaveBeenCalledTimes(2)
  expect(onGenerate.mock.calls[1][0]).toBe(onGenerate.mock.calls[0][0])
  expect(createIdempotencyKey).toHaveBeenCalledTimes(1)
  expect(onGenerate.mock.calls[0][0].idempotencyKey).toBe('exact-generation-request')
})

it('localizes a non-Error fallback without processing or rewriting the supplied plan', async () => {
  const onGenerate = vi.fn().mockRejectedValueOnce(null)
  const props = { theoryPlanLabel: originalPlan, onGenerate, createIdempotencyKey: () => 'known-attempt' }
  const { rerender } = render(view('en-US', props))
  fireEvent.click(screen.getByRole('button', { name: 'Generate a research framework draft' }))
  expect(await screen.findByText('Could not generate a draft. Retry the original request.')).toBeVisible()
  rerender(view('zh-CN', props))
  expect(screen.getByRole('status')).toHaveTextContent('草稿生成失败，请重试原请求。')
  expect(screen.getByRole('button', { name: '重试原请求' })).toBeEnabled()
  expect(screen.getByText(originalPlan)).toBeVisible()
  expect(onGenerate).toHaveBeenCalledTimes(1)
})

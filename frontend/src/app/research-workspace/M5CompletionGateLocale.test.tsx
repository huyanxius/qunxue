import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { M5CompletionGate } from './M5CompletionGate'

afterEach(cleanup)

const readyGate = { ready: true, checks: [], blockers: [] }
const rawError = '服务端保留的原样错误。'
const view = (locale: AppLocale, props: ComponentProps<typeof M5CompletionGate>) => (
  <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
    <M5CompletionGate {...props} />
  </AppLocaleContext.Provider>
)

it('localizes the readiness count and leaves the server check rows and blockers intact', () => {
  const onConfirm = vi.fn()
  render(view('en-US', {
    gate: {
      ready: false,
      checks: [
        { code: 'release', label: '服务端已通过条件', passed: true },
        { code: 'provenance', label: '服务端第一条条件', passed: false },
        { code: 'sections', label: '服务端第二条条件', passed: false },
      ],
      blockers: ['服务端缺口详情'],
    },
    saveState: 'saved',
    onConfirm,
  }))
  const region = screen.getByRole('region', { name: 'Delivery requirements' })
  expect(within(region).getByText('2 checks remaining')).toBeVisible()
  expect(within(region).getByText('服务端缺口详情').parentElement).toHaveAttribute('aria-label', 'Unmet requirements')
  expect(within(region).getAllByRole('listitem').map(row => [row.textContent, row.classList.contains('is-passed')])).toEqual([
    ['服务端已通过条件', true], ['服务端第一条条件', false], ['服务端第二条条件', false],
  ])
  const confirm = within(region).getByRole('button', { name: 'Complete research' })
  expect(confirm).toBeDisabled()
  fireEvent.click(confirm)
  expect(onConfirm).not.toHaveBeenCalled()
})

it.each([
  ['saving', 'Saving your changes. You can complete the research once they are saved.'],
  ['unsaved', 'Save your changes before checking the completion requirements.'],
] as const)('keeps %s changes ahead of lower-priority error text', (saveState, message) => {
  const onConfirm = vi.fn()
  render(view('en-US', { gate: readyGate, saveState, error: rawError, onConfirm }))
  expect(screen.getByRole('status')).toHaveTextContent(message)
  const confirm = screen.getByRole('button', { name: 'Complete research' })
  expect(confirm).toBeDisabled()
  fireEvent.click(confirm)
  expect(onConfirm).not.toHaveBeenCalled()
})

it('keeps one pending confirmation when the app language changes and localizes its result', async () => {
  let complete!: () => void
  const held = new Promise<void>((resolve) => { complete = resolve })
  const onConfirm = vi.fn(() => held)
  const props = { gate: readyGate, saveState: 'saved' as const, version: 3, onConfirm }
  const { rerender } = render(view('en-US', props))
  const action = screen.getByRole('button', { name: 'Complete research' })
  fireEvent.click(action)
  expect(action).toBeDisabled()
  expect(screen.getByRole('region', { name: 'Delivery requirements' })).toHaveAttribute('aria-busy', 'true')

  rerender(view('zh-CN', props))
  const pending = screen.getByRole('button', { name: '完成研究' })
  expect(pending).toBeDisabled()
  fireEvent.click(pending)
  complete()
  expect(await screen.findByRole('button', { name: '等待最新检查' })).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent('正在等待本版的最新完成检查。')

  rerender(view('en-US', props))
  expect(screen.getByRole('status')).toHaveTextContent('Waiting for the latest delivery checks for this version.')
  const resolved = { ...props, version: 4, completed: true }
  rerender(view('en-US', resolved))
  expect(screen.getByRole('status')).toHaveTextContent('Research is complete. You can now export the final package.')
  expect(screen.getByRole('region', { name: 'Delivery requirements' })).toHaveAttribute('aria-busy', 'false')
  expect(onConfirm).toHaveBeenCalledTimes(1)
})

it('localizes an unknown failure but does not translate a supplied error', async () => {
  const onConfirm = vi.fn().mockRejectedValueOnce(null).mockRejectedValueOnce(new Error(rawError))
  const props = { gate: readyGate, saveState: 'saved' as const, onConfirm }
  const { rerender } = render(view('en-US', props))
  fireEvent.click(screen.getByRole('button', { name: 'Complete research' }))
  expect(await screen.findByText('Could not complete the research. Try again.')).toBeVisible()
  rerender(view('zh-CN', props))
  expect(screen.getByRole('status')).toHaveTextContent('完成研究失败，请重试。')

  fireEvent.click(screen.getByRole('button', { name: '完成研究' }))
  expect(await screen.findByText(rawError)).toBeVisible()
  rerender(view('en-US', props))
  expect(screen.getByRole('status').textContent).toBe(rawError)
  expect(screen.getByRole('button', { name: 'Complete research' })).toBeEnabled()
  expect(onConfirm).toHaveBeenCalledTimes(2)
})

it.each([
  {
    locale: 'zh-CN',
    confirmedLabel: '文稿版本已确认',
    completedLabel: '研究已完成',
    blocked: '文稿版本已确认。完成其余检查后，才可导出正式成果包。',
    checking: '正在等待本版的最新完成检查。',
    saving: '正在保存当前修改，保存完成后才能提交。',
    unsaved: '请先保存当前修改，再检查完成条件。',
    done: '研究已完成，正式成果包现已可以导出。',
  },
  {
    locale: 'en-US',
    confirmedLabel: 'Document version confirmed',
    completedLabel: 'Research complete',
    blocked: 'The document version is confirmed. Finish the remaining checks before exporting the final package.',
    checking: 'Waiting for the latest delivery checks for this version.',
    saving: 'Saving your changes. You can complete the research once they are saved.',
    unsaved: 'Save your changes before checking the completion requirements.',
    done: 'Research is complete. You can now export the final package.',
  },
] as const)('only promises export after current confirmed checks pass ($locale)', ({
  locale, confirmedLabel, completedLabel, blocked, checking, saving, unsaved, done,
}) => {
  const onConfirm = vi.fn()
  const props = { gate: readyGate, saveState: 'saved' as const, version: 14, completed: true, onConfirm }
  const blockedGate = {
    ready: false,
    checks: [{ code: 'delivery_package', label: '服务端成果检查', passed: false }],
    blockers: ['服务端要求确认方法计划。'],
  }
  const { rerender } = render(view(locale, { ...props, gate: blockedGate }))
  expect(screen.getByRole('status')).toHaveTextContent(blocked)
  expect(screen.getByText('服务端要求确认方法计划。')).toBeVisible()
  expect(screen.getByRole('button', { name: confirmedLabel })).toBeDisabled()
  expect(screen.queryByText(done)).not.toBeInTheDocument()

  for (const [stageProps, expected] of [
    [{ version: null }, checking],
    [{ busy: true }, checking],
    [{ saveState: 'saving' }, saving],
    [{ saveState: 'unsaved' }, unsaved],
    [{ error: rawError }, rawError],
  ] as const) {
    rerender(view(locale, { ...props, ...stageProps }))
    expect(screen.getByRole('status')).toHaveTextContent(expected)
    expect(screen.queryByText(done)).not.toBeInTheDocument()
    const button = screen.getByRole('button', { name: confirmedLabel })
    expect(button).toBeDisabled()
    fireEvent.click(button)
  }
  rerender(view(locale, props))
  expect(screen.getByRole('status')).toHaveTextContent(done)
  expect(screen.getByRole('button', { name: completedLabel })).toBeDisabled()
  expect(onConfirm).not.toHaveBeenCalled()
})


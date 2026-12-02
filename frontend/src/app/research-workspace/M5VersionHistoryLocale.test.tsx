import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { M5VersionHistory, type M5DocumentVersion } from './M5VersionHistory'

afterEach(cleanup)

const versions: readonly M5DocumentVersion[] = [
  { version: 3, createdAt: '2026-09-05T14:00:00Z', actorLabel: '调用方提供的姓名', summary: '作者保留的原版备注', status: 'draft', restoredFromVersion: 1 },
  { version: 2, createdAt: '2026-09-05T12:00:00Z', actorLabel: '作者原名', summary: '历史作者原文', status: 'confirmed' },
]
const rawError = '服务端拒绝恢复：旧版本暂不可用。'
const view = (locale: AppLocale, props: ComponentProps<typeof M5VersionHistory>) => (
  <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
    <M5VersionHistory {...props} />
  </AppLocaleContext.Provider>
)

it('localizes version controls without changing dates or caller-provided row content', () => {
  const props = { currentVersion: 3, versions, onRestore: vi.fn() }
  const { rerender } = render(view('zh-CN', props))
  const before = screen.getAllByRole('listitem').map(row => row.querySelector('small')?.textContent)
  rerender(view('en-US', props))
  const region = screen.getByRole('region', { name: 'Restorable versions' })
  const rows = within(region).getAllByRole('listitem')
  expect(rows.map(row => row.querySelector('small')?.textContent)).toEqual(before)
  expect(within(rows[0]).getByText('Current version')).toBeVisible()
  expect(within(rows[0]).getByText('Restored from version 1')).toBeVisible()
  expect(within(rows[0]).getByText('作者保留的原版备注')).toBeVisible()
  expect(within(rows[0]).queryByRole('button')).not.toBeInTheDocument()
  expect(within(rows[1]).getByText('Final version')).toBeVisible()
  expect(within(rows[1]).getByText('历史作者原文')).toBeVisible()
  expect(within(rows[1]).getByRole('button', { name: 'Restore version 2' })).toBeEnabled()
  expect(props.onRestore).not.toHaveBeenCalled()
})

it('does not duplicate a pending restore on language switch and localizes the success status', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const onRestore = vi.fn(() => held)
  const props = { currentVersion: 3, versions, onRestore }
  const { rerender } = render(view('en-US', props))
  const action = screen.getByRole('button', { name: 'Restore version 2' })
  fireEvent.click(action)
  expect(action).toBeDisabled()
  expect(screen.getByRole('region', { name: 'Restorable versions' })).toHaveAttribute('aria-busy', 'true')

  rerender(view('zh-CN', props))
  const pending = screen.getByRole('button', { name: '恢复第 2 版' })
  expect(pending).toBeDisabled()
  fireEvent.click(pending)
  release()
  expect(await screen.findByText('已从第 2 版创建新的可编辑版本。')).toBeVisible()
  rerender(view('en-US', props))
  expect(screen.getByRole('status')).toHaveTextContent('Created a new editable version from version 2.')
  expect(screen.getByRole('region', { name: 'Restorable versions' })).toHaveAttribute('aria-busy', 'false')
  expect(onRestore.mock.calls).toEqual([[2]])
})

it('localizes only the generic error and preserves actual refusal text and retry', async () => {
  const onRestore = vi.fn().mockRejectedValueOnce(null).mockRejectedValueOnce(new Error(rawError))
  const props = { currentVersion: 3, versions, onRestore }
  const { rerender } = render(view('en-US', props))
  fireEvent.click(screen.getByRole('button', { name: 'Restore version 2' }))
  expect(await screen.findByText('Could not restore the version. Try again.')).toBeVisible()
  rerender(view('zh-CN', props))
  expect(screen.getByRole('status')).toHaveTextContent('版本恢复失败，请重试。')
  fireEvent.click(screen.getByRole('button', { name: '恢复第 2 版' }))
  expect(await screen.findByText(rawError)).toHaveClass('is-error')
  rerender(view('en-US', props))
  expect(screen.getByRole('status').textContent).toBe(rawError)
  expect(screen.getByRole('button', { name: 'Restore version 2' })).toBeEnabled()
  expect(onRestore.mock.calls).toEqual([[2], [2]])
})

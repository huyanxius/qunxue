import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleContext } from '../../i18n/appLocale'
import { M5CompletionGate } from './M5CompletionGate'

afterEach(cleanup)

const readyGate = { ready: true, checks: [], blockers: [] }
const blockedGate = { ready: false, checks: [], blockers: ['This version still needs delivery checks.'] }
const Complete = () => screen.getByRole('button', { name: 'Complete research' })
const Delivery = () => screen.getByRole('region', { name: 'Delivery requirements' })
const Done = () => screen.queryByText('Research is complete. You can now export the final package.')

function pendingConfirmation() {
  let resolve!: () => void
  let reject!: (cause: Error) => void
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function gate(props: ComponentProps<typeof M5CompletionGate>) {
  return (
    <AppLocaleContext.Provider value={{ locale: 'en-US', setLocale: () => {}, text: (_zh, en) => en }}>
      <M5CompletionGate {...props} />
    </AppLocaleContext.Provider>
  )
}

it('does not leave a newer draft waiting on a late result for the previous version', async () => {
  const old = pendingConfirmation()
  const next = pendingConfirmation()
  const onOldConfirm = vi.fn(() => old.promise)
  const onCurrentConfirm = vi.fn(() => next.promise)
  const initial = { gate: readyGate, saveState: 'saved' as const, version: 13, onConfirm: onOldConfirm }
  const current = { ...initial, version: 15, onConfirm: onCurrentConfirm }
  const { rerender } = render(gate(initial))
  fireEvent.click(Complete())
  expect(onOldConfirm).toHaveBeenCalledTimes(1)

  // Confirmation wrote v14, but its response is still pending; the active
  // document has since moved to a newer draft and received its own gate.
  rerender(gate(current))
  expect(Delivery()).toHaveAttribute('aria-busy', 'true')
  expect(Complete()).toBeDisabled()
  fireEvent.click(Complete())
  expect(onCurrentConfirm).not.toHaveBeenCalled()
  expect(Done()).toBeNull()
  await act(async () => old.resolve())

  expect(Delivery()).toHaveAttribute('aria-busy', 'false')
  expect(Complete()).toBeEnabled()
  expect(Done()).toBeNull()
  rerender(gate({ ...current, gate: blockedGate }))
  expect(Complete()).toBeDisabled()
  fireEvent.click(Complete())
  expect(onCurrentConfirm).not.toHaveBeenCalled()

  rerender(gate(current))
  fireEvent.click(Complete())
  fireEvent.click(Complete())
  expect(onCurrentConfirm).toHaveBeenCalledTimes(1)
  await act(async () => next.resolve())
  expect(screen.getByRole('button', { name: 'Waiting for delivery checks' })).toBeDisabled()
  expect(Done()).toBeNull()
  rerender(gate({ ...current, version: 16, completed: true }))
  expect(Done()).toBeVisible()
})

it('does not show an older attempt error on the active draft but keeps its own error visible', async () => {
  const old = pendingConfirmation()
  const next = pendingConfirmation()
  const onOldConfirm = vi.fn(() => old.promise)
  const onCurrentConfirm = vi.fn(() => next.promise)
  const initial = { gate: readyGate, saveState: 'saved' as const, version: 13, onConfirm: onOldConfirm }
  const current = { ...initial, version: 15, onConfirm: onCurrentConfirm }
  const { rerender } = render(gate(initial))
  fireEvent.click(Complete())
  rerender(gate(current))
  await act(async () => old.reject(new Error('v13 confirmation failed')))
  expect(screen.getByRole('status')).not.toHaveTextContent('v13 confirmation failed')
  expect(Complete()).toBeEnabled()
  fireEvent.click(Complete())
  await act(async () => next.reject(new Error('v15 confirmation failed')))
  expect(screen.getByRole('status')).toHaveTextContent('v15 confirmation failed')
  expect(Complete()).toBeEnabled()
  expect(Done()).toBeNull()
  expect(onOldConfirm).toHaveBeenCalledTimes(1)
  expect(onCurrentConfirm).toHaveBeenCalledTimes(1)
})

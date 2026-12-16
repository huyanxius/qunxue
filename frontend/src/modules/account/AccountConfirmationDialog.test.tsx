// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { AccountConfirmationDialog } from './AccountConfirmationDialog'
import { NativeModal } from '../../ui/NativeModal'

afterEach(cleanup)

function Fixture({ submit, outside, removeTrigger = false }: { submit(): void; outside(): void; removeTrigger?: boolean }) {
  const [visible, setVisible] = useState(false)
  const [pending, setPending] = useState(false)
  const [reason, setReason] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const fallback = useRef<HTMLHeadingElement>(null)
  const [hasTrigger, setHasTrigger] = useState(true)
  return (
    <NativeModal aria-label="Settings" onDismiss={outside}>
      <h2 ref={fallback} tabIndex={-1}>Account action</h2>
      {hasTrigger ? <button ref={trigger} type="button" onClick={() => setVisible(true)}>Open</button> : null}
      {visible ? (
        <AccountConfirmationDialog
          title="Confirm" description="Review the reason." confirmLabel="Submit"
          cancelLabel="Cancel" pendingLabel="Submitting" pending={pending} confirmDisabled={!reason}
          triggerRef={trigger} fallbackFocusRef={fallback} onCancel={() => setVisible(false)}
          onConfirm={() => {
            submit()
            if (removeTrigger) { setHasTrigger(false); setVisible(false) }
            else setPending(true)
          }}
        >
          <label>Reason<input value={reason} onChange={event => setReason(event.target.value)} /></label>
        </AccountConfirmationDialog>
      ) : null}
      <button type="button" onClick={() => setPending(false)}>Finish fixture attempt</button>
    </NativeModal>
  )
}

it('keeps the live form focused as text and callbacks change, and restores the invoker after cancel', () => {
  const submit = vi.fn()
  const outside = vi.fn()
  render(<Fixture submit={submit} outside={outside} />)
  const open = screen.getByRole('button', { name: 'Open' })
  fireEvent.click(open)
  const dialog = screen.getByRole('dialog', { name: 'Confirm' })
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
  const reason = within(dialog).getByRole('textbox', { name: 'Reason' })
  reason.focus()
  fireEvent.change(reason, { target: { value: 'new synthetic reason' } })
  expect(reason).toHaveFocus()
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  expect(outside).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: 'Confirm' })).toBeNull()
  expect(open).toHaveFocus()
})

it('blocks dismiss and repeat activation while a confirmation is in flight', () => {
  const submit = vi.fn()
  const outside = vi.fn()
  render(<Fixture submit={submit} outside={outside} />)
  fireEvent.click(screen.getByRole('button', { name: 'Open' }))
  const dialog = screen.getByRole('dialog', { name: 'Confirm' })
  const confirm = within(dialog).getByRole('button', { name: 'Submit' })
  expect(confirm).toBeDisabled()
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'synthetic reason' } })
  fireEvent.click(confirm)
  fireEvent.click(confirm)
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  expect(submit).toHaveBeenCalledTimes(1)
  expect(outside).not.toHaveBeenCalled()
  expect(confirm).toBeDisabled()
  expect(dialog).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Finish fixture attempt' }))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog', { name: 'Confirm' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus()
})

it('returns focus to the action section when success removes the original control', async () => {
  const submit = vi.fn()
  render(<Fixture submit={submit} outside={vi.fn()} removeTrigger />)
  fireEvent.click(screen.getByRole('button', { name: 'Open' }))
  const dialog = screen.getByRole('dialog', { name: 'Confirm' })
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'synthetic reason' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Submit' }))
  expect(submit).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Open' })).toBeNull()
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Account action' })).toHaveFocus())
})

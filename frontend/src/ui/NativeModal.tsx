import { useLayoutEffect, useRef, type ComponentPropsWithoutRef, type KeyboardEvent, type RefObject } from 'react'

type NativeModalProps = Omit<ComponentPropsWithoutRef<'dialog'>, 'open' | 'onCancel' | 'onClose'> & {
  onDismiss(): void
  closeBlocked?: boolean
  cycleTab?: boolean
  initialFocusRef?: RefObject<HTMLElement | null>
  returnFocusRef?: RefObject<HTMLElement | null>
  fallbackFocusRef?: RefObject<HTMLElement | null>
}

const tabStopSelector = 'a[href], button, input, select, textarea, summary, [contenteditable], [tabindex]'

function cycleNativeModalTab(event: KeyboardEvent<HTMLDialogElement>) {
  const { currentTarget: modal, target } = event
  if (event.key !== 'Tab' || !(target instanceof Element) || target.closest('dialog') !== modal) return
  const slots = [...modal.querySelectorAll<HTMLElement>(tabStopSelector)].filter(element =>
    element.closest('dialog') === modal &&
    element.tabIndex >= 0 &&
    !element.matches(':disabled') &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible')
  // Native modal inertness excludes background controls. Account confirmations
  // also wrap at the browser-chrome boundary to preserve their keyboard loop.
  const first = slots[0]
  const last = slots.at(-1)
  const active = modal.ownerDocument.activeElement
  if (!first || !last || !slots.includes(active as HTMLElement)
      || event.shiftKey && active === first || !event.shiftKey && active === last) {
    event.preventDefault()
    const destination = event.shiftKey ? last : first
    destination?.focus()
  }
}

// Native top-layer scope works both in a page and inside another native modal.
// Keep opening/closing tied to mounting, never to a form's per-render callback.
export function NativeModal({
  onDismiss, closeBlocked = false, cycleTab = false, onKeyDown, initialFocusRef, returnFocusRef, fallbackFocusRef, ...props
}: NativeModalProps) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const active = dialog.ownerDocument.activeElement
    const fallback = fallbackFocusRef?.current
    const restore = returnFocusRef?.current ?? (active instanceof HTMLElement ? active : null)
    dialog.showModal()
    initialFocusRef?.current?.focus({ preventScroll: true })
    return () => {
      if (dialog.open) dialog.close()
      if (restore?.isConnected) restore.focus({ preventScroll: true })
      if (fallback) queueMicrotask(() => {
        // A successful action can remove its invoker in the same commit.
        // Do not steal focus from a newly opened modal or a destination.
        const owner = dialog.ownerDocument
        if (fallback.isConnected && owner.activeElement === owner.body) {
          fallback.focus({ preventScroll: true })
        }
      })
    }
  }, [initialFocusRef, returnFocusRef, fallbackFocusRef])

  return (
    <dialog {...props} ref={ref}
      onKeyDown={event => {
        onKeyDown?.(event)
        if (cycleTab && !event.defaultPrevented) cycleNativeModalTab(event)
      }}
      onCancel={event => {
        event.preventDefault()
        event.stopPropagation()
        if (!closeBlocked) onDismiss()
      }}
    />
  )
}

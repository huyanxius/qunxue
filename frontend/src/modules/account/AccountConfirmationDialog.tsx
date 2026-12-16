import { ShieldCheckIcon, WarningIcon } from '@phosphor-icons/react'
import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { NativeModal } from '../../ui/NativeModal'
import './account-controls.css'

type ConfirmationDialogProps = {
  title: string
  description: string
  confirmLabel: string
  cancelLabel?: string
  pendingLabel?: string
  pending: boolean
  confirmDisabled?: boolean
  tone?: 'default' | 'danger'
  error?: string | null
  triggerRef: RefObject<HTMLElement | null>
  fallbackFocusRef?: RefObject<HTMLElement | null>
  children?: ReactNode
  onCancel(): void
  onConfirm(): void
}

export function AccountConfirmationDialog({
  title,
  description,
  confirmLabel,
  cancelLabel = '取消',
  pendingLabel = '正在处理…',
  pending,
  confirmDisabled = false,
  tone = 'default',
  error,
  triggerRef,
  fallbackFocusRef,
  children,
  onCancel,
  onConfirm,
}: ConfirmationDialogProps) {
  const titleId = useId()
  const descriptionId = useId()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)

  useLayoutEffect(() => {
    if (!pending) return
    const heading = headingRef.current
    const modal = heading?.closest('dialog')
    const focused = heading?.ownerDocument.activeElement
    if (heading && (!modal?.contains(focused ?? null) || focused?.matches(':disabled'))) {
      heading.focus({ preventScroll: true })
    }
  }, [pending])

  return (
    <NativeModal
      className="qs-confirmation"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      closeBlocked={pending}
      cycleTab
      initialFocusRef={cancelRef}
      returnFocusRef={triggerRef}
      fallbackFocusRef={fallbackFocusRef}
      onDismiss={onCancel}
    >
      <section className={`qs-dialog qs-dialog--${tone}`} aria-busy={pending || undefined}>
        <span className="qs-dialog-mark" aria-hidden="true">
          {tone === 'danger' ? (
            <WarningIcon size={20} weight="regular" />
          ) : (
            <ShieldCheckIcon size={20} weight="regular" />
          )}
        </span>
        <h2 id={titleId} ref={headingRef} tabIndex={-1}>{title}</h2>
        <p id={descriptionId}>{description}</p>
        {children ? <div className="qs-dialog-body">{children}</div> : null}
        {error ? (
          <p className="qs-alert" role="alert">
            {error}
          </p>
        ) : null}
        <div className="qs-actions">
          <button
            className="qs-button"
            type="button"
            disabled={pending}
            ref={cancelRef}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            className={`qs-button ${tone === 'danger' ? 'qs-button--danger' : 'qs-button--primary'}`}
            type="button"
            disabled={pending || confirmDisabled}
            onClick={onConfirm}
          >
            {pending ? pendingLabel : confirmLabel}
          </button>
        </div>
      </section>
    </NativeModal>
  )
}

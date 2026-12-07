import { TrashIcon } from '@phosphor-icons/react'
import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react'

import { subscribeToResolvedScheme } from '../../styles/appearanceSubscriptions'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '../../ui'

export type MyResearchDeleteDialogProps = {
  name: string
  title: string
  description: string
  cancel: string
  confirm: string
  busy: boolean
  error: string | null
  unavailable: string
  presentationSource: RefObject<HTMLDivElement | null>
  onDismiss(): void
  onConfirm(): void
  onRestoreFocus(): void
}

const dialogColorRoles = ['--qx-color-surface-raised', '--qx-color-ink', '--qx-color-ink-soft',
  '--qx-color-muted', '--qx-color-rule', '--qx-color-rule-strong', '--qx-color-accent', '--qx-color-danger', '--work-home-ink'] as const

export default function MyResearchDeleteDialog({
  name, title, description, cancel, confirm, busy, error,
  presentationSource, onDismiss, onConfirm, onRestoreFocus,
}: MyResearchDeleteDialogProps) {
  const [style, setStyle] = useState<CSSProperties | null>(null)
  useLayoutEffect(() => {
    function syncTheme() {
      const next: CSSProperties & Partial<Record<typeof dialogColorRoles[number], string>> = {}
      const source = presentationSource.current
      if (source) {
        // The portal is outside the workbench. The production stylesheet
        // resolves these values, so refresh the projection on scheme changes.
        const theme = getComputedStyle(source)
        for (const role of dialogColorRoles) next[role] = theme.getPropertyValue(role)
        next.fontFamily = theme.fontFamily
        next.fontSize = theme.fontSize
      }
      setStyle(next)
    }
    syncTheme()
    return subscribeToResolvedScheme(syncTheme)
  }, [presentationSource])

  if (!style) return null
  return (
    <AlertDialog open onOpenChange={open => { if (!open && !busy) onDismiss() }}>
      <AlertDialogContent
        className="delete-dialog"
        style={style}
        aria-modal="true"
        aria-busy={busy || undefined}
        onEscapeKeyDown={event => { if (busy) event.preventDefault() }}
        onCloseAutoFocus={event => { event.preventDefault(); onRestoreFocus() }}
      >
        <span className="delete-dialog__icon" aria-hidden="true">
          <TrashIcon size={19} weight="regular" />
        </span>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <p className="delete-dialog__question">{name}</p>
        <AlertDialogDescription>{description}</AlertDialogDescription>
        {error ? <p className="delete-dialog__error" role="alert">{error}</p> : null}
        <AlertDialogFooter className="delete-dialog__actions">
          <AlertDialogCancel aria-disabled={busy || undefined} onClick={event => { if (busy) event.preventDefault() }}>
            {cancel}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            className="delete-dialog__confirm"
            aria-disabled={busy || undefined}
            onClick={event => { event.preventDefault(); if (!busy) onConfirm() }}
          >
            {confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

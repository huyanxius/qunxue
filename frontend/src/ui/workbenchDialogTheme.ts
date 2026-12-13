import type { CSSProperties } from 'react'

// AlertDialog is portalled outside both the workbench and the app frame.
// Project only the roles used by its content; the overlay is a root sibling.
export const workbenchDialogRoles = [
  '--qx-color-surface-raised', '--qx-color-ink', '--qx-color-ink-soft', '--qx-color-muted',
  '--qx-color-rule', '--qx-color-rule-strong', '--qx-color-accent', '--qx-color-danger',
  '--qx-workbench-ink', '--qx-workbench-danger-tint', '--qx-workbench-on-danger',
  '--qx-workbench-shadow-dialog', '--qx-workbench-heading', '--qx-text-control',
  '--qx-radius-pill', '--qx-control-height',
] as const

export function projectWorkbenchDialogTheme(source: HTMLElement | null): CSSProperties {
  if (!source) return {}
  const theme = getComputedStyle(source)
  const style: CSSProperties & Partial<Record<typeof workbenchDialogRoles[number], string>> = {
    fontFamily: theme.fontFamily,
    fontSize: theme.fontSize,
  }
  for (const role of workbenchDialogRoles) style[role] = theme.getPropertyValue(role)
  return style
}

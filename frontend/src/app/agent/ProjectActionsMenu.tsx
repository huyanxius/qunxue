import { DotsThreeIcon, TrashIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import { useAppLocale } from '../../i18n/appLocale'
import { ProjectPopover } from './ProjectPopover'
import { agentProjectShellCopy } from './projectShellCopy'

export function ProjectActionsMenu({ taskId, title, onDelete }: {
  taskId: string
  title: string
  onDelete: (taskId: string) => Promise<void>
}) {
  const { locale } = useAppLocale()
  const { actions: copy, cancel } = agentProjectShellCopy(locale)
  const anchor = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<'menu' | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!mode) return
    panel.current?.querySelector('button')?.focus()
    const outside = (event: PointerEvent) => {
      if (!busy && !panel.current?.contains(event.target as Node) && !anchor.current?.contains(event.target as Node)) setMode(null)
    }
    const dismiss = () => { if (!busy && window.innerWidth > 760) setMode(null) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) { setMode(null); anchor.current?.focus() } }
    const scroll = (event: Event) => { if (!panel.current?.contains(event.target as Node)) dismiss() }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', scroll, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', scroll, true)
    }
  }, [mode, busy])
  async function remove() {
    if (busy) return
    setBusy(true); setError(null)
    try { await onDelete(taskId); setMode(null) }
    catch (cause) { setError(cause instanceof Error ? cause.message : copy.deletionFailed) }
    finally { setBusy(false) }
  }
  return <>
    <button ref={anchor} type="button" className="project-conversation-list__actions"
      aria-label={copy.open(title)} aria-haspopup="menu" aria-expanded={Boolean(mode)}
      onClick={() => { if (!busy) { setError(null); setMode(mode ? null : 'menu') } }}>
      <DotsThreeIcon size={18} weight="bold" aria-hidden="true" />
    </button>
    {/* Measure each mode's fresh frame so a CSS transition cannot leave the menu's size in the placement calculation. */}
    {mode ? <ProjectPopover key={mode} anchor={anchor.current} panelRef={panel} variant={mode} error={error}>
      {mode === 'menu' ? <div role="menu" aria-label={copy.menu}>
        <button type="button" role="menuitem" className="is-danger" onClick={() => setMode('delete')}><TrashIcon size={14} />{copy.deleteProject}</button>
      </div> : <div role="dialog" aria-label={copy.deleteProject}>
        <strong className="project-conversation-list__delete-title" title={title}>{copy.deleteTitle(title)}</strong>
        <p className="project-conversation-list__delete-description">{copy.deleteDescription}</p>
        <div>
          <button type="button" disabled={busy} onClick={() => { setMode(null); anchor.current?.focus() }}>{cancel}</button>
          <button type="button" className="is-danger" aria-label={copy.confirmDelete} disabled={busy} onClick={() => { void remove() }}>{busy ? copy.deleting : copy.delete}</button>
        </div>
      </div>}
    </ProjectPopover> : null}
  </>
}

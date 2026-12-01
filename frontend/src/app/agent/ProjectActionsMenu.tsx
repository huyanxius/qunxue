import { DotsThreeIcon, TrashIcon } from '@phosphor-icons/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAppLocale } from '../../i18n/appLocale'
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
  const [position, setPosition] = useState({ left: 0, top: 0 })
  useLayoutEffect(() => {
    if (!mode || !anchor.current) return
    const place = () => {
      const target = anchor.current
      if (!target) return
      const rect = target.getBoundingClientRect()
      const viewport = window.innerWidth <= 760 ? window.visualViewport : null
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0
      const width = viewport?.width ?? window.innerWidth, height = viewport?.height ?? window.innerHeight
      setPosition({
        left: Math.max(left + 8, Math.min(rect.right + 8, left + width - (panel.current?.offsetWidth || 244) - 8)),
        top: Math.max(top + 8, Math.min(rect.top, top + height - (panel.current?.offsetHeight || 180) - 8)),
      })
    }
    place()
    const viewport = window.visualViewport
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    return () => { viewport?.removeEventListener('resize', place); viewport?.removeEventListener('scroll', place); window.removeEventListener('resize', place) }
  }, [mode, error])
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
    {mode ? createPortal(<div key={mode} ref={panel} className={`agent-conversation-history__popover is-${mode}`} style={position}>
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
      {error ? <p role="alert">{error}</p> : null}
    </div>, (window.innerWidth <= 760 ? anchor.current?.closest('.desktop-rail') : null) ?? anchor.current?.closest('.app-frame') ?? document.body) : null}
  </>
}

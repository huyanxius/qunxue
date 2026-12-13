import { useEffect, useRef, type FormEvent } from 'react'
import { useAppLocale } from '../../i18n/appLocale'
import { ProjectPopover } from './ProjectPopover'
import { agentProjectShellCopy } from './projectShellCopy'

export function ProjectCreatePopover({ anchor, title, saving, error, onTitleChange, onCancel, onSubmit }: {
  anchor: HTMLElement
  title: string
  saving: boolean
  error: string | null
  onTitleChange: (title: string) => void
  onCancel: () => void
  onSubmit: (event: FormEvent) => void
}) {
  const { locale } = useAppLocale()
  const { create: copy, cancel } = agentProjectShellCopy(locale)
  const popoverRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    popoverRef.current?.querySelector('input')?.focus()
  }, [])
  useEffect(() => {
    const dismissOutside = (event: PointerEvent) => {
      if (!saving && !popoverRef.current?.contains(event.target as Node) && !anchor.contains(event.target as Node)) onCancel()
    }
    const dismissOnResize = () => { if (!saving && window.innerWidth > 760) onCancel() }
    document.addEventListener('pointerdown', dismissOutside)
    window.addEventListener('resize', dismissOnResize)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      window.removeEventListener('resize', dismissOnResize)
    }
  }, [anchor, onCancel, saving])
  return <ProjectPopover anchor={anchor} panelRef={popoverRef} variant="rename" error={error}>
    <form role="dialog" aria-label={copy.title} onSubmit={onSubmit}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !saving) { event.preventDefault(); event.stopPropagation(); onCancel(); anchor.focus() }
      }}>
      <strong>{copy.title}</strong>
      <input aria-label={copy.name} value={title} maxLength={300} disabled={saving}
        placeholder={copy.name} onChange={(event) => onTitleChange(event.target.value)} />
      <div>
        <button type="button" disabled={saving} onClick={() => { onCancel(); anchor.focus() }}>{cancel}</button>
        <button className="is-primary" type="submit" disabled={saving || !title.trim()}>{saving ? copy.creating : copy.submit}</button>
      </div>
    </form>
  </ProjectPopover>
}

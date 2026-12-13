import { CheckIcon, FileTextIcon, XIcon } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'

import { useAppLocale, type AppLocale } from '../../i18n/appLocale'
import { BrandLoading } from '../../ui/BrandLoading'
import { getMaterialWorkspaceCopy, type MaterialWorkspaceCopy } from './materialWorkspaceCopy'
import type { ResearchMaterial } from './researchMaterialsModel'
import './agent-material-attachment-picker.css'

type AgentMaterialAttachmentPickerProps = {
  inline?: boolean
  loading?: boolean
  materials: ResearchMaterial[]
  selectedIds: ReadonlySet<string>
  onToggle: (material: ResearchMaterial) => void
  onClose: () => void
  locale?: AppLocale
}

function unavailableReason(material: ResearchMaterial, copy: MaterialWorkspaceCopy['picker']) {
  if (material.unavailableReason === 'ocr_required') {
    return copy.ocr
  }
  if (material.unavailableReason === 'transcription_unavailable') {
    return copy.noTranscription
  }
  if (material.unavailableReason === 'transcription_required') {
    return copy.transcription
  }
  if (material.ingestionStatus === 'queued') {
    return copy.queued
  }
  if (material.status === 'processing' || material.status === 'uploaded') {
    return copy.processing
  }
  if (material.status === 'failed') {
    return copy.failed
  }
  return copy.unavailable
}

export function AgentMaterialAttachmentPicker({
  materials,
  inline = false,
  loading = false,
  selectedIds,
  onToggle,
  onClose,
  locale,
}: AgentMaterialAttachmentPickerProps) {
  const { locale: appLocale } = useAppLocale()
  const { picker: copy } = getMaterialWorkspaceCopy(locale ?? appLocale)
  const [query, setQuery] = useState('')
  const visibleMaterials = materials.filter((material) => material.filename.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  useEffect(() => {
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [onClose])

  return (
    <div className={inline ? "agent-material-picker__inline" : "agent-material-picker__backdrop"} role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section className="agent-material-picker" role="dialog" aria-modal={inline ? undefined : true} aria-label={copy.region}>
        <header>
          <div>
            <strong>{copy.heading}</strong>
            <small>{copy.scope}</small>
          </div>
          <button type="button" aria-label={copy.close} onClick={onClose}><XIcon size={17} /></button>
        </header>
        <input className="agent-material-picker__search" type="search" aria-label={copy.search} placeholder={copy.searchPlaceholder} value={query} onChange={(event) => setQuery(event.target.value)} />
        <div className="agent-material-picker__list" aria-busy={loading}>
          {visibleMaterials.length ? visibleMaterials.map((material) => {
            const ready = material.status === 'ready'
            const status = ready ? copy.ready : unavailableReason(material, copy)
            const selected = selectedIds.has(material.materialId)
            return (
              <label key={material.materialId} className={`agent-material-picker__item${ready ? '' : ' is-disabled'}`}>
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={!ready}
                  aria-label={ready ? material.filename : copy.disabled(material.filename, status)}
                  onChange={() => onToggle(material)}
                />
                <span className="agent-material-picker__file"><FileTextIcon size={18} /></span>
                <span className="agent-material-picker__copy">
                  <b>{material.filename}</b>
                  <small>{status}</small>
                </span>
                {selected ? <CheckIcon size={16} weight="bold" /> : null}
              </label>
            )
          }) : loading ? (
            <BrandLoading compact message={copy.loading} />
          ) : (
            <p className="agent-material-picker__empty">{query ? copy.noMatch : copy.empty}</p>
          )}
        </div>
        <footer>
          <span>{copy.selected(selectedIds.size)}</span>
          <button type="button" onClick={onClose}>{copy.done}</button>
        </footer>
      </section>
    </div>
  )
}

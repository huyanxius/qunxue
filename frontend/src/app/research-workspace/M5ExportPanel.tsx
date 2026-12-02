import { CircleNotchIcon, FileTextIcon, FileTsIcon } from '@phosphor-icons/react'
import { useRef, useState } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import { getM5ExportPanelCopy } from './m5ExportPanelCopy'
import './m5-research-delivery.css'

type ExportFormat = 'markdown' | 'json'
type ExportNotice =
  | { kind: 'downloaded'; format: ExportFormat }
  | { kind: 'failed'; detail: string | null }

type Props = {
  confirmed: boolean
  gateReady: boolean
  saveState: 'saved' | 'saving' | 'unsaved'
  onExport: (format: ExportFormat) => Promise<void>
}

export function M5ExportPanel({ confirmed, gateReady, saveState, onExport }: Props) {
  const { locale } = useAppLocale()
  const copy = getM5ExportPanelCopy(locale)
  const [busyFormat, setBusyFormat] = useState<ExportFormat | null>(null)
  const [notice, setNotice] = useState<ExportNotice | null>(null)
  const lockRef = useRef(false)
  const ready = confirmed && gateReady && saveState === 'saved'
  const message = notice?.kind === 'downloaded' ? copy.downloaded[notice.format]
    : notice?.kind === 'failed' ? notice.detail ?? copy.failed
      : ready ? copy.ready : copy.waiting

  async function exportAs(format: ExportFormat) {
    if (!ready || lockRef.current) return
    lockRef.current = true
    setBusyFormat(format)
    setNotice(null)
    try {
      await onExport(format)
      setNotice({ kind: 'downloaded', format })
    } catch (failure: unknown) {
      setNotice({ kind: 'failed', detail: failure instanceof Error ? failure.message : null })
    } finally {
      lockRef.current = false
      setBusyFormat(null)
    }
  }

  return (
    <section className="m5-export-panel" aria-labelledby="m5-export-heading" aria-busy={busyFormat !== null}>
      <div className="m5-panel-heading">
        <div>
          <span className="m5-panel-kicker">{copy.kicker}</span>
          <h3 id="m5-export-heading">{copy.heading}</h3>
        </div>
      </div>
      <p>{copy.description}</p>
      <div className="m5-panel-actions">
        <button type="button" className="m5-secondary-button" disabled={!ready || busyFormat !== null} onClick={() => void exportAs('markdown')}>
          {busyFormat === 'markdown' ? <CircleNotchIcon className="m5-spin" aria-hidden="true" /> : <FileTextIcon aria-hidden="true" />}
          {copy.download.markdown}
        </button>
        <button type="button" className="m5-primary-button" disabled={!ready || busyFormat !== null} onClick={() => void exportAs('json')}>
          {busyFormat === 'json' ? <CircleNotchIcon className="m5-spin" aria-hidden="true" /> : <FileTsIcon aria-hidden="true" />}
          {copy.download.json}
        </button>
      </div>
      <p className={`m5-live-message ${notice?.kind === 'failed' ? 'is-error' : ''}`} role="status" aria-live="polite">
        {message}
      </p>
    </section>
  )
}

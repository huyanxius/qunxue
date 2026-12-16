import { CircleNotchIcon, FileTextIcon, FileTsIcon } from '@phosphor-icons/react'
import { useRef, useState } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import { getM5ExportPanelCopy } from './m5ExportPanelCopy'
import './m5-research-delivery.css'

type ExportFormat = 'markdown' | 'json'
type FeedbackScope = object | null | undefined
type ExportNotice =
  | { kind: 'downloaded'; format: ExportFormat }
  | { kind: 'failed'; detail: string | null }

type Props = {
  confirmed: boolean
  gateReady: boolean
  saveState: 'saved' | 'saving' | 'unsaved'
  feedbackScope?: FeedbackScope
  onExport: (format: ExportFormat) => Promise<void>
}

export function M5ExportPanel({ confirmed, gateReady, saveState, feedbackScope, onExport }: Props) {
  const { locale } = useAppLocale()
  const copy = getM5ExportPanelCopy(locale)
  const [busy, setBusy] = useState<{ scope: FeedbackScope; format: ExportFormat } | null>(null)
  const [feedback, setFeedback] = useState<{ scope: FeedbackScope; notice: ExportNotice } | null>(null)
  const lockRef = useRef<typeof busy>(null)
  const busyFormat = busy && busy.scope === feedbackScope ? busy.format : null
  const notice = feedback && feedback.scope === feedbackScope ? feedback.notice : null
  const ready = confirmed && gateReady && saveState === 'saved'
  const message = notice?.kind === 'downloaded' ? copy.downloaded[notice.format]
    : notice?.kind === 'failed' ? notice.detail ?? copy.failed
      : ready ? copy.ready : copy.waiting

  async function exportAs(format: ExportFormat) {
    if (!ready || (lockRef.current && lockRef.current.scope === feedbackScope)) return
    const request = { scope: feedbackScope, format }
    lockRef.current = request
    setBusy(request)
    setFeedback(null)
    try {
      await onExport(format)
      if (lockRef.current === request) setFeedback({ scope: request.scope, notice: { kind: 'downloaded', format } })
    } catch (failure: unknown) {
      if (lockRef.current === request && !(failure instanceof DOMException && failure.name === 'AbortError')) {
        setFeedback({ scope: request.scope, notice: { kind: 'failed', detail: failure instanceof Error ? failure.message : null } })
      }
    } finally {
      if (lockRef.current === request) {
        lockRef.current = null
        setBusy(null)
      }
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
        <button type="button" data-document-action="secondary" disabled={!ready || busyFormat !== null} onClick={() => void exportAs('markdown')}>
          {busyFormat === 'markdown' ? <CircleNotchIcon className="m5-spin" aria-hidden="true" /> : <FileTextIcon aria-hidden="true" />}
          {copy.download.markdown}
        </button>
        <button type="button" data-document-action="primary" disabled={!ready || busyFormat !== null} onClick={() => void exportAs('json')}>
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

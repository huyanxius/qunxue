import { workspaceControls } from '../../ui/workspaceControls'
import { useAppLocale, type AppLocale } from '../../i18n/appLocale'
import { BrandLoading } from '../../ui/BrandLoading'
import {
  ArchiveBoxIcon,
  CheckCircleIcon,
  DownloadSimpleIcon,
  FileArrowUpIcon,
  ShieldCheckIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useId, useState, type ChangeEvent } from 'react'

import {
  exportResearchArchive,
  listResearchAuditEvents,
  previewQdpxImport,
  type ResearchArchiveDownload,
  type QdpxImportPreview,
  type ResearchAuditEvent,
} from './researchExchangeApi'
import { getResearchArchiveCopy } from './researchArchiveCopy'
import './research-exchange.css'

type ResearchArchivePanelProps = {
  readonly taskId: string
}

function downloadArchive(value: ResearchArchiveDownload) {
  const url = URL.createObjectURL(value.blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = value.filename
  anchor.click()
  URL.revokeObjectURL(url)
}

function formatTime(value: string, locale: AppLocale) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(locale, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

type ArchiveErrorKey = 'auditError' | 'exportError' | 'previewError'
type ArchiveDisplayError = { message: string } | { key: ArchiveErrorKey }

function displayError(cause: unknown, fallback: ArchiveErrorKey): ArchiveDisplayError {
  return cause instanceof Error ? { message: cause.message } : { key: fallback }
}

export function ResearchArchivePanel({ taskId }: ResearchArchivePanelProps) {
  const { locale } = useAppLocale()
  const copy = getResearchArchiveCopy(locale)
  const exportPrivacyId = useId()
  const [events, setEvents] = useState<ResearchAuditEvent[]>([])
  const [auditLoading, setAuditLoading] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [exported, setExported] = useState<ResearchArchiveDownload | null>(null)
  const [preview, setPreview] = useState<QdpxImportPreview | null>(null)
  const [error, setError] = useState<ArchiveDisplayError | null>(null)

  const loadAudit = useCallback(async (signal?: AbortSignal) => {
    setAuditLoading(true)
    try {
      setEvents(await listResearchAuditEvents(taskId, signal))
    } catch (cause: unknown) {
      if ((cause as { name?: string } | null)?.name !== 'AbortError') {
        setError(displayError(cause, 'auditError'))
      }
    } finally {
      if (!signal?.aborted) setAuditLoading(false)
    }
  }, [taskId])

  useEffect(() => {
    const controller = new AbortController()
    void loadAudit(controller.signal)
    return () => controller.abort()
  }, [loadAudit])

  async function handleExport() {
    setExporting(true)
    setError(null)
    setExported(null)
    try {
      const value = await exportResearchArchive(taskId)
      setExported(value)
      downloadArchive(value)
      await loadAudit()
    } catch (cause: unknown) {
      setError(displayError(cause, 'exportError'))
    } finally {
      setExporting(false)
    }
  }

  async function handlePreview(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setPreviewing(true)
    setPreview(null)
    setError(null)
    try {
      setPreview(await previewQdpxImport(taskId, file))
      await loadAudit()
    } catch (cause: unknown) {
      setError(displayError(cause, 'previewError'))
    } finally {
      setPreviewing(false)
    }
  }

  return (
    <section className="research-exchange" role="region" aria-label={copy.region}>
      <header className="research-exchange__header">
        <div>
          <h2>{copy.title}</h2>
          <p>{copy.description}</p>
        </div>
        <ShieldCheckIcon size={24} aria-hidden="true" />
      </header>

      <div className="research-exchange__actions">
        <article className={workspaceControls.panelSurface}>
          <ArchiveBoxIcon size={22} aria-hidden="true" />
          <div>
            <h3>{copy.exportTitle}</h3>
            <p>{copy.exportDescription}</p>
            <p id={exportPrivacyId}>{copy.exportPrivacy}</p>
          </div>
          <button
            className={workspaceControls.primaryAction}
            type="button"
            aria-describedby={exportPrivacyId}
            disabled={exporting}
            onClick={() => void handleExport()}
          >
            <DownloadSimpleIcon size={16} aria-hidden="true" />
            {exporting ? copy.exportPending : copy.exportAction}
          </button>
        </article>

        <article className={workspaceControls.panelSurface}>
          <FileArrowUpIcon size={22} aria-hidden="true" />
          <div>
            <h3>{copy.previewTitle}</h3>
            <p>{copy.previewDescription}</p>
          </div>
          <label className={workspaceControls.action + (previewing ? ' is-disabled' : '')}>
            <span>{previewing ? copy.previewPending : copy.previewAction}</span>
            <input
              type="file"
              accept=".qdpx,application/vnd.qdpx,application/zip"
              aria-label={copy.previewAction}
              disabled={previewing}
              onChange={(event) => void handlePreview(event)}
            />
          </label>
        </article>
      </div>

      {error && ('key' in error || error.message) && (
        <div className={'research-exchange__notice ' + workspaceControls.dangerNotice} role="alert">
          <WarningCircleIcon size={17} aria-hidden="true" />
          {'key' in error ? copy[error.key] : error.message}
        </div>
      )}

      {exported && (
        <div className={'research-exchange__notice ' + workspaceControls.notice}>
          <CheckCircleIcon size={17} aria-hidden="true" />
          <span>
            {copy.exportedNotice(exported.lossCount, exported.blockingLossCount)}
          </span>
        </div>
      )}

      {preview && (
        <article className="research-exchange__preview">
          <div>
            <span>QDPX {preview.specification_version}</span>
            <h3>{preview.project.name}</h3>
            <p>{preview.project.origin}</p>
          </div>
          <dl>
            <div><dt>{copy.sources}</dt><dd>{preview.project.source_count}</dd></div>
            <div><dt>{copy.codes}</dt><dd>{preview.project.code_count}</dd></div>
            <div><dt>{copy.memos}</dt><dd>{preview.project.memo_count}</dd></div>
            <div><dt>{copy.cases}</dt><dd>{preview.project.case_count}</dd></div>
          </dl>
          <p>{copy.previewNotice}</p>
        </article>
      )}

      <section className="research-exchange__audit" aria-labelledby="research-exchange-audit-title">
        <div>
          <h3 id="research-exchange-audit-title">{copy.auditTitle}</h3>
        </div>
        {auditLoading ? <BrandLoading compact message={copy.auditPending} /> : events.length === 0 ? (
          <p>{copy.auditEmpty}</p>
        ) : (
          <ol>
            {events.map((event) => (
              <li key={event.event_id}>
                <code>{event.event_type}</code>
                <span>{copy.objectVersion(event.object_version)}</span>
                <time dateTime={event.occurred_at}>{formatTime(event.occurred_at, locale)}</time>
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  )
}

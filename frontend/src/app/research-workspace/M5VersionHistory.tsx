import { ArrowCounterClockwiseIcon, CircleNotchIcon } from '@phosphor-icons/react'
import { useRef, useState } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import { getM5VersionHistoryCopy } from './m5VersionHistoryCopy'
import './m5-research-delivery.css'

export type M5DocumentVersion = Readonly<{
  version: number
  createdAt: string
  actorLabel: string
  summary: string
  status: 'draft' | 'confirmed'
  restoredFromVersion?: number | null
}>

type Props = {
  currentVersion: number
  versions: readonly M5DocumentVersion[]
  restoreDisabled?: boolean
  onRestore: (version: number) => Promise<void>
}

function displayDate(value: string) {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(parsed)
}

export function M5VersionHistory({ currentVersion, versions, restoreDisabled = false, onRestore }: Props) {
  const copy = getM5VersionHistoryCopy(useAppLocale().locale)
  const [busyVersion, setBusyVersion] = useState<number | null>(null)
  const [restoredVersion, setRestoredVersion] = useState<number | null>(null)
  const [error, setError] = useState<{ detail: string | null } | null>(null)
  const lockRef = useRef(false)
  const errorMessage = error ? error.detail ?? copy.failed : null

  async function restore(version: number) {
    if (restoreDisabled || version === currentVersion || lockRef.current) return
    lockRef.current = true
    setBusyVersion(version)
    setError(null)
    try {
      await onRestore(version)
      setRestoredVersion(version)
    } catch (failure: unknown) {
      setError({ detail: failure instanceof Error ? failure.message : null })
    } finally {
      lockRef.current = false
      setBusyVersion(null)
    }
  }

  return (
    <section className="m5-version-history" aria-labelledby="m5-version-heading" aria-busy={busyVersion !== null}>
      <div className="m5-panel-heading">
        <div>
          <span className="m5-panel-kicker">{copy.kicker}</span>
          <h3 id="m5-version-heading">{copy.heading}</h3>
        </div>
        <span className="m5-status-chip">{copy.version(currentVersion)}</span>
      </div>
      <ol className="m5-version-list">
        {versions.map((version) => {
          const current = version.version === currentVersion
          return (
            <li key={version.version}>
              <div>
                <strong>{copy.version(version.version)}</strong>
                {current && <span>{copy.current}</span>}
                {version.status === 'confirmed' && <span>{copy.confirmed}</span>}
                <small>{displayDate(version.createdAt)} · {version.actorLabel}</small>
                <p>{version.summary}</p>
                {version.restoredFromVersion && <em>{copy.restoredFrom(version.restoredFromVersion)}</em>}
              </div>
              {!current && (
                <button type="button" data-document-action="quiet" disabled={restoreDisabled || busyVersion !== null} onClick={() => void restore(version.version)} aria-label={copy.restore(version.version)}>
                  {busyVersion === version.version
                    ? <CircleNotchIcon className="m5-spin" aria-hidden="true" />
                    : <ArrowCounterClockwiseIcon aria-hidden="true" />}
                </button>
              )}
            </li>
          )
        })}
      </ol>
      <p className={`m5-live-message ${errorMessage ? 'is-error' : ''}`} role="status" aria-live="polite">
        {errorMessage ?? (restoredVersion ? copy.restored(restoredVersion) : '')}
      </p>
    </section>
  )
}

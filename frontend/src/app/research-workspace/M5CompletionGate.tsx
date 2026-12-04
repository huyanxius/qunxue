import { CheckCircleIcon, CircleNotchIcon, WarningCircleIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import { getM5CompletionGateCopy } from './m5CompletionGateCopy'
import './m5-research-delivery.css'

export type M5CompletionCheck = Readonly<{
  code: string
  label: string
  passed: boolean
  detail?: string | null
}>

export type M5CompletionGateData = Readonly<{
  ready: boolean
  checks: readonly M5CompletionCheck[]
  blockers: readonly string[]
}>

type Props = {
  gate: M5CompletionGateData
  saveState: 'saved' | 'saving' | 'unsaved'
  busy?: boolean
  error?: string | null
  version?: number | null
  completed?: boolean
  verification?: 'checking' | 'failed' | 'outdated' | null
  onRetryVerification?: () => void
  onConfirm: () => Promise<void> | void
}

export function M5CompletionGate({ gate, saveState, busy = false, error, version, completed = false, verification, onRetryVerification, onConfirm }: Props) {
  const copy = getM5CompletionGateCopy(useAppLocale().locale)
  const [localBusy, setLocalBusy] = useState(false)
  const [localError, setLocalError] = useState<{ detail: string | null; version: Props['version'] } | null>(null)
  const [locallyCompleted, setLocallyCompleted] = useState(completed)
  const lockRef = useRef(false)
  const isBusy = busy || localBusy || verification === 'checking'
  const isCompleted = completed || locallyCompleted
  const canConfirm = gate.ready && saveState === 'saved' && !isBusy && !isCompleted && !verification
  const saveMessage = saveState === 'saved'
    ? null
    : saveState === 'saving'
      ? copy.saving
      : copy.unsaved
  const failureMessage = localError && localError.version === version ? localError.detail ?? copy.failed : null
  const verificationMessage = verification === 'checking' ? copy.checking
    : verification === 'failed' ? (completed ? copy.verificationFailed : copy.verificationDraftFailed)
      : verification === 'outdated' ? copy.verificationOutdated : null
  const feedback = verificationMessage ?? saveMessage ?? failureMessage ?? error ?? null
  const awaitingGate = isBusy || (!completed && locallyCompleted) || (completed && version == null)
  const canAnnounceExport = completed && gate.ready && saveState === 'saved' && !awaitingGate && feedback === null
  const completionStatus = awaitingGate
    ? copy.checking
    : completed ? canAnnounceExport ? copy.done : copy.confirmedBlocked : ''
  const completedLabel = canAnnounceExport ? copy.completed : completed ? copy.versionConfirmed : copy.waitingForChecks

  useEffect(() => {
    setLocallyCompleted(completed)
  }, [completed, version])

  async function confirm() {
    if (!canConfirm || lockRef.current) return
    lockRef.current = true
    setLocalBusy(true)
    setLocalError(null)
    try {
      await onConfirm()
      setLocallyCompleted(true)
    } catch (reason: unknown) {
      setLocalError({ detail: reason instanceof Error ? reason.message : null, version })
    } finally {
      lockRef.current = false
      setLocalBusy(false)
    }
  }

  return (
    <section className="m5-completion-gate" aria-labelledby="m5-completion-heading" aria-busy={isBusy}>
      <div className="m5-panel-heading">
        <div>
          <span className="m5-panel-kicker">{copy.kicker}</span>
          <h3 id="m5-completion-heading">{copy.heading}</h3>
        </div>
        <span className={`m5-status-chip ${gate.ready ? 'is-ready' : ''}`}>
          {verification ? copy.waitingForChecks : gate.ready ? copy.ready : copy.checksRemaining(gate.checks.filter((check) => !check.passed).length)}
        </span>
      </div>

      <ul className="m5-check-list">
        {gate.checks.map((check) => (
          <li key={check.code} className={check.passed ? 'is-passed' : ''}>
            {check.passed
              ? <CheckCircleIcon aria-hidden="true" weight="fill" />
              : <WarningCircleIcon aria-hidden="true" weight="fill" />}
            <span>{check.label}</span>
          </li>
        ))}
      </ul>

      {gate.blockers.length > 0 && (
        <div className="m5-completion-gate__blockers" aria-label={copy.unmet}>
          {gate.blockers.map((blocker) => <p key={blocker}>{blocker}</p>)}
        </div>
      )}

      <div className="m5-panel-actions">
        <button type="button" className="m5-primary-button" disabled={!canConfirm} onClick={() => void confirm()}>
          {isBusy && <CircleNotchIcon className="m5-spin" aria-hidden="true" />}
          {isCompleted ? completedLabel : copy.confirm}
        </button>
        {(verification === 'failed' || verification === 'outdated') && onRetryVerification ? (
          <button type="button" className="m5-secondary-button" onClick={onRetryVerification}>{copy.recheck}</button>
        ) : null}
      </div>
      <p className="m5-live-message" role="status" aria-live="polite">
        {feedback ?? completionStatus}
      </p>
    </section>
  )
}

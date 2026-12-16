import { ArrowRightIcon, CheckIcon, CircleNotchIcon, XIcon } from '@phosphor-icons/react'
import { useRef, useState } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import { getM5ProposalReviewCopy } from './m5ProposalReviewCopy'

import './m5-research-delivery.css'

export type M5Proposal = Readonly<{
  proposalId: string
  status: 'pending' | 'accepted' | 'rejected' | 'aborted'
  kind: 'create' | 'revise_section'
  targetLabel: string
  before: string | null
  after: string
  rationale: string
  decisionReason?: string | null
  provenance: Readonly<{
    releaseLabel: string
    modelLabel: string
    agentRunLabel: string
  }>
}>

type Props = {
  proposal: M5Proposal
  allowAccept?: boolean
  onAccept: (proposalId: string) => Promise<void>
  onReject: (proposalId: string, reason: string) => Promise<void>
}

type ProposalReviewError =
  | { kind: 'reasonRequired' | 'unknown' }
  | { kind: 'provided'; message: string }

export function M5ProposalReview({ proposal, allowAccept = true, onAccept, onReject }: Props) {
  const copy = getM5ProposalReviewCopy(useAppLocale().locale)
  const [busyAction, setBusyAction] = useState<'accept' | 'reject' | null>(null)
  const [result, setResult] = useState<'accepted' | 'rejected' | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<ProposalReviewError | null>(null)
  const lockRef = useRef(false)
  const finalStatus = result ?? proposal.status
  const pending = finalStatus === 'pending'
  const errorMessage = error?.kind === 'provided' ? error.message : error ? copy.error[error.kind] : null
  const resultMessage = finalStatus === 'aborted' && proposal.decisionReason
    ? proposal.decisionReason
    : copy.result[finalStatus]

  async function decide(action: 'accept' | 'reject') {
    if (!pending || lockRef.current || (action === 'accept' && !allowAccept)) return
    const rejectionReason = reason.trim()
    if (action === 'reject' && !rejectionReason) {
      setError({ kind: 'reasonRequired' })
      return
    }
    lockRef.current = true
    setBusyAction(action)
    setError(null)
    try {
      if (action === 'accept') await onAccept(proposal.proposalId)
      else await onReject(proposal.proposalId, rejectionReason)
      setResult(action === 'accept' ? 'accepted' : 'rejected')
    } catch (failure: unknown) {
      setError(failure instanceof Error ? { kind: 'provided', message: failure.message } : { kind: 'unknown' })
    } finally {
      lockRef.current = false
      setBusyAction(null)
    }
  }

  return (
    <article className="m5-proposal" aria-label={copy.article(proposal.targetLabel)} aria-busy={busyAction !== null}>
      <div className="m5-panel-heading">
        <div>
          <span className="m5-panel-kicker">{copy.kind[proposal.kind]}</span>
          <h3>{proposal.targetLabel}</h3>
        </div>
        <span className={`m5-status-chip is-${finalStatus}`}>
          {copy.status[finalStatus]}
        </span>
      </div>

      <p className="m5-proposal__rationale">{proposal.rationale}</p>
      <div className="m5-proposal__comparison">
        <section aria-label={copy.before}>
          <span>{copy.before}</span>
          <p>{proposal.before?.trim() || copy.noBefore}</p>
        </section>
        <ArrowRightIcon className="m5-proposal__arrow" aria-hidden="true" />
        <section aria-label={copy.after}>
          <span>{copy.after}</span>
          <p>{proposal.after}</p>
        </section>
      </div>

      <dl className="m5-provenance">
        <div><dt>{copy.knowledge}</dt><dd>{proposal.provenance.releaseLabel}</dd></div>
        <div><dt>{copy.model}</dt><dd>{proposal.provenance.modelLabel}</dd></div>
        <div><dt>{copy.run}</dt><dd>{proposal.provenance.agentRunLabel}</dd></div>
      </dl>

      {pending && (
        <label className="m5-proposal__reason">
          <span>{copy.rejectionReason}</span>
          <textarea data-document-field required value={reason} onChange={(event) => setReason(event.target.value)} rows={2} />
        </label>
      )}

      <div className="m5-panel-actions">
        <button type="button" data-document-action="secondary" disabled={!pending || busyAction !== null || !reason.trim()} onClick={() => void decide('reject')}>
          {busyAction === 'reject' ? <CircleNotchIcon className="m5-spin" aria-hidden="true" /> : <XIcon aria-hidden="true" />}
          {copy.reject}
        </button>
        <button type="button" data-document-action="primary" disabled={!pending || !allowAccept || busyAction !== null} onClick={() => void decide('accept')}>
          {busyAction === 'accept' ? <CircleNotchIcon className="m5-spin" aria-hidden="true" /> : <CheckIcon aria-hidden="true" />}
          {copy.accept}
        </button>
      </div>
      <p className={`m5-live-message ${errorMessage ? 'is-error' : ''}`} role="status" aria-live="polite">
        {errorMessage ?? resultMessage}
      </p>
    </article>
  )
}

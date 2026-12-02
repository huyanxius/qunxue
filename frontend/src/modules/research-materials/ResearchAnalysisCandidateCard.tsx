import { useState } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import { getAnalysisCandidateReviewCopy } from './analysisCandidateReviewCopy'

import type { AnalysisRecordStatus } from './researchAnalysisModel'

export type ResearchAnalysisDecision = Exclude<AnalysisRecordStatus, 'candidate'>

type ResearchAnalysisCandidateCardProps = {
  readonly kindLabel: string
  readonly title: string
  readonly detail: string
  readonly rationale?: string | null
  readonly version: number
  readonly onDecide: (
    decision: ResearchAnalysisDecision,
    reason: string,
    expectedVersion: number,
  ) => void | Promise<void>
}

export function ResearchAnalysisCandidateCard({
  kindLabel,
  title,
  detail,
  rationale = null,
  version,
  onDecide,
}: ResearchAnalysisCandidateCardProps) {
  const copy = getAnalysisCandidateReviewCopy(useAppLocale().locale)
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState<ResearchAnalysisDecision | null>(null)
  const [error, setError] = useState<{ raw: string } | 'fallback' | null>(null)
  const normalizedReason = reason.trim()
  const visibleError = error === 'fallback' ? copy.failed : error?.raw

  async function decide(decision: ResearchAnalysisDecision) {
    if (!normalizedReason || pending) return
    setPending(decision)
    setError(null)
    try {
      await onDecide(decision, normalizedReason, version)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? { raw: cause.message } : 'fallback')
    } finally {
      setPending(null)
    }
  }

  return (
    <article className="research-analysis-candidate" aria-label={copy.article(kindLabel, title)}>
      <header>
        <span>{copy.prompt}</span>
        <small>{kindLabel}</small>
      </header>
      <strong>{title}</strong>
      <p>{detail}</p>
      {rationale ? <blockquote>{rationale}</blockquote> : null}
      <label>
        <span>{copy.rationale}</span>
        <textarea
          aria-label={copy.rationale}
          disabled={pending !== null}
          onChange={(event) => setReason(event.target.value)}
          placeholder={copy.placeholder}
          rows={2}
          value={reason}
        />
      </label>
      {visibleError ? <p className="research-analysis-candidate__error" role="alert">{visibleError}</p> : null}
      <footer>
        <button type="button" disabled={!normalizedReason || pending !== null} onClick={() => { void decide('rejected') }}>
          {pending === 'rejected' ? copy.rejecting : copy.reject(kindLabel)}
        </button>
        <button type="button" disabled={!normalizedReason || pending !== null} onClick={() => { void decide('confirmed') }}>
          {pending === 'confirmed' ? copy.confirming : copy.confirm(kindLabel)}
        </button>
      </footer>
    </article>
  )
}

export type { ResearchAnalysisCandidateCardProps }

import { useState } from 'react'

import './case-comparison.css'

import { CaseComparisonComposer } from './CaseComparisonComposer'
import type { AppLocale } from '../../i18n/appLocale'
import { comparisonNextStepLabel, getCaseComparisonReviewCopy, type CaseComparisonReviewCopy } from './caseComparisonReviewCopy'
import { getManualAnalysisFailure } from './manualAnalysisCopy'

import type {
  AnalysisAnnotation,
  AnalysisRecordStatus,
  CaseComparison,
  CreateCaseComparisonInput,
} from './researchAnalysisModel'

export type CaseComparisonDecision = Exclude<AnalysisRecordStatus, 'candidate'>

type ResearchCaseComparisonProps = {
  readonly locale: AppLocale
  readonly annotations: AnalysisAnnotation[]
  readonly comparisons: CaseComparison[]
  readonly materialNames?: Readonly<Record<string, string>>
  readonly onCreate?: (body: CreateCaseComparisonInput) => void | Promise<void>
  readonly onDecide?: (
    comparisonId: string,
    decision: CaseComparisonDecision,
    reason: string,
    expectedVersion: number,
  ) => void | Promise<void>
}

function distinct(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
}

function ComparisonDiagnostics({
  comparison,
  copy,
}: {
  comparison: CaseComparison
  copy: CaseComparisonReviewCopy
}) {
  const grouped = comparison.findings.reduce<Record<string, string[]>>((current, finding) => {
    current[finding.kind] = [...(current[finding.kind] ?? []), finding.statement]
    return current
  }, {})
  const competing = distinct([
    ...(grouped.competing_explanation ?? []),
    ...comparison.competing_explanations,
  ])
  const gaps = distinct([...(grouped.evidence_gap ?? []), ...comparison.evidence_gaps])

  return (
    <div className="research-comparison__diagnostics">
      {(['support', 'counterexample', 'contradict'] as const).map((kind) => (
        grouped[kind]?.length ? (
          <section key={kind}>
            <h5>{copy.findings[kind]}</h5>
            {grouped[kind].map((statement) => <p key={statement}>{statement}</p>)}
          </section>
        ) : null
      ))}
      {competing.length ? <section><h5>{copy.findings.competing_explanation}</h5>{competing.map((item) => <p key={item}>{item}</p>)}</section> : null}
      {gaps.length ? <section><h5>{copy.findings.evidence_gap}</h5>{gaps.map((item) => <p key={item}>{item}</p>)}</section> : null}
      {comparison.next_steps.length ? (
        <section>
          <h5>{copy.nextActions}</h5>
          {comparison.next_steps.map((step) => (
            <p key={`${step.kind}:${step.action}`}><span>{comparisonNextStepLabel(copy, step.kind)}</span>{step.action}</p>
          ))}
        </section>
      ) : null}
      <section className="research-comparison__theory"><h5>{copy.theory}</h5><p>{comparison.theory_implication}</p></section>
    </div>
  )
}

function CandidateComparison({
  comparison,
  onDecide,
  copy,
}: {
  comparison: CaseComparison
  copy: CaseComparisonReviewCopy
  onDecide?: ResearchCaseComparisonProps['onDecide']
}) {
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState<CaseComparisonDecision | null>(null)
  const [error, setError] = useState<{ cause: unknown } | null>(null)
  const visibleError = error ? getManualAnalysisFailure(error.cause, copy.failed) : null
  const normalizedReason = reason.trim()

  async function decide(decision: CaseComparisonDecision) {
    if (!onDecide || !normalizedReason || pending) return
    setPending(decision)
    setError(null)
    try {
      await onDecide(comparison.comparison_id, decision, normalizedReason, comparison.version)
    } catch (cause: unknown) {
      setError({ cause })
    } finally {
      setPending(null)
    }
  }

  return (
    <article className="research-comparison research-comparison--candidate" aria-label={copy.candidateArticle(comparison.title)}>
      <header><span>{copy.agentPending}</span><small>{comparison.case_labels.join(' · ')}</small></header>
      <strong>{comparison.title}</strong>
      <p className="research-comparison__question">{comparison.question}</p>
      <ComparisonDiagnostics comparison={comparison} copy={copy} />
      {onDecide ? (
        <>
          <label>
            <span>{copy.rationale}</span>
            <textarea aria-label={copy.rationaleInput} value={reason} disabled={pending !== null} onChange={(event) => setReason(event.target.value)} rows={2} />
          </label>
          {visibleError ? <p role="alert" className="research-analysis-candidate__error">{visibleError}</p> : null}
          <footer>
            <button type="button" disabled={!normalizedReason || pending !== null} onClick={() => { void decide('rejected') }}>{copy.reject}</button>
            <button type="button" disabled={!normalizedReason || pending !== null} onClick={() => { void decide('confirmed') }}>{copy.confirm}</button>
          </footer>
        </>
      ) : null}
    </article>
  )
}

function ConfirmedComparison({
  comparison,
  copy,
}: {
  comparison: CaseComparison
  copy: CaseComparisonReviewCopy
}) {
  return (
    <article className="research-comparison" aria-label={copy.confirmedArticle(comparison.title)}>
      <header><span>{copy.confirmed}</span><small>{comparison.case_labels.join(' · ')}</small></header>
      <strong>{comparison.title}</strong>
      <p className="research-comparison__question">{comparison.question}</p>
      <ComparisonDiagnostics comparison={comparison} copy={copy} />
    </article>
  )
}

export function ResearchCaseComparison({
  locale,
  annotations,
  comparisons,
  materialNames = {},
  onCreate,
  onDecide,
}: ResearchCaseComparisonProps) {
  const copy = getCaseComparisonReviewCopy(locale)
  const candidates = comparisons.filter((item) => item.source === 'agent' && item.status === 'candidate')
  const confirmed = comparisons.filter((item) => item.status === 'confirmed')

  return (
    <section className="research-comparisons" lang={locale} aria-label={copy.region}>
      {candidates.length ? (
        <div className="research-comparisons__list">
          <h4>{copy.awaitingReview}</h4>
          {candidates.map((comparison) => <CandidateComparison key={comparison.comparison_id} comparison={comparison} copy={copy} onDecide={onDecide} />)}
        </div>
      ) : null}
      {confirmed.length ? (
        <div className="research-comparisons__list">
          <h4>{copy.confirmedGroup}</h4>
          {confirmed.map((comparison) => (
            <ConfirmedComparison key={comparison.comparison_id} comparison={comparison} copy={copy} />
          ))}
        </div>
      ) : null}
      <CaseComparisonComposer copy={copy} annotations={annotations}
        materialNames={materialNames} onCreate={onCreate} />
    </section>
  )
}

export type { ResearchCaseComparisonProps }

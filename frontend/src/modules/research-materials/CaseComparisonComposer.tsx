import { useMemo, useState } from 'react'

import { canSaveComparison, comparisonBody, comparisonUnits, newComparisonDraft } from './caseComparisonDraft'
import type { CaseComparisonReviewCopy } from './caseComparisonReviewCopy'
import { getManualAnalysisFailure } from './manualAnalysisCopy'
import type { AnalysisAnnotation, CreateCaseComparisonInput } from './researchAnalysisModel'

type Props = {
  copy: CaseComparisonReviewCopy
  annotations: readonly AnalysisAnnotation[]
  materialNames: Readonly<Record<string, string>>
  onCreate?: (body: CreateCaseComparisonInput) => void | Promise<void>
}

export function CaseComparisonComposer({ copy, annotations, materialNames, onCreate }: Props) {
  const form = copy.composer
  const actions = { ...copy.nextSteps, research_question: form.reviseQuestion }
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(newComparisonDraft)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<{ cause: unknown } | null>(null)
  const visibleError = error ? getManualAnalysisFailure(error.cause, form.failed) : null
  const units = useMemo(
    () => open ? comparisonUnits(annotations, materialNames) : [],
    [open, annotations, materialNames],
  )
  // Preserve selection order for the request; index it once for all rows.
  const selectedUnits = useMemo(() => new Set(draft.unitIds), [draft.unitIds])
  const selectedEvidence = useMemo(() => new Set(draft.annotationIds), [draft.annotationIds])
  const ready = canSaveComparison(draft)

  function update(fields: Partial<typeof draft>) {
    setDraft((current) => ({ ...current, ...fields }))
  }

  function toggle(field: 'unitIds' | 'annotationIds', id: string) {
    setDraft((current) => {
      const selected = current[field]
      const next = selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id]
      return { ...current, [field]: next }
    })
  }

  function close() {
    setOpen(false)
    setDraft(newComparisonDraft())
    setError(null)
  }

  async function save() {
    if (!onCreate || !ready || pending) return
    setPending(true)
    setError(null)
    try {
      await onCreate(comparisonBody(draft, units))
      close()
    } catch (cause: unknown) {
      setError({ cause })
    } finally {
      setPending(false)
    }
  }

  return <>
    {onCreate && (
      <button className="research-comparisons__create" type="button" onClick={() => setOpen(true)}>
        {form.create}
      </button>
    )}
    {open && (
      <form className="research-comparison-form" aria-label={form.create}
        onSubmit={(event) => { event.preventDefault(); void save() }}>
        <fieldset>
          <legend>{form.units} <small>{form.minimum}</small></legend>
          {units.map(({ id, kind, value }) => (
            <label key={id}>
              <input type="checkbox" checked={selectedUnits.has(id)} onChange={() => toggle('unitIds', id)} />
              <span>{form.prefix[kind]}{value}</span>
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>{form.evidence}</legend>
          {annotations.map(({ annotation_id: id, quote }) => (
            <label key={id}>
              <input type="checkbox" checked={selectedEvidence.has(id)} onChange={() => toggle('annotationIds', id)} />
              <span>{quote}</span>
            </label>
          ))}
        </fieldset>
        <label>
          <span>{form.title}</span>
          <input aria-label={form.title} value={draft.title} onChange={(event) => update({ title: event.target.value })} />
        </label>
        <label>
          <span>{form.question}</span>
          <textarea aria-label={form.question} rows={2} value={draft.question}
            onChange={(event) => update({ question: event.target.value })} />
        </label>
        {(['support', 'counterexample', 'contradict', 'competing_explanation', 'evidence_gap'] as const).map((kind) => (
          <label key={kind}>
            <span>{copy.findings[kind]}</span>
            <textarea aria-label={copy.findings[kind]} rows={2} value={draft[kind]}
              onChange={(event) => update({ [kind]: event.target.value })} />
          </label>
        ))}
        <label>
          <span>{copy.theory}</span>
          <textarea aria-label={copy.theory} rows={3} value={draft.theory}
            onChange={(event) => update({ theory: event.target.value })} />
        </label>
        <div className="research-comparison-form__next-step">
          <label>
            <span>{form.actionKind}</span>
            <select aria-label={form.actionKind} value={draft.nextStepKind}
              onChange={(event) => update({ nextStepKind: event.target.value })}>
              {Object.entries(actions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label>
            <span>{form.priority}</span>
            <select aria-label={form.priority} value={draft.nextStepPriority}
              onChange={(event) => update({ nextStepPriority: event.target.value })}>
              {Object.entries(form.priorities).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        <label>
          <span>{copy.nextActions}</span>
          <textarea aria-label={copy.nextActions} rows={2} value={draft.nextStepAction}
            onChange={(event) => update({ nextStepAction: event.target.value })} />
        </label>
        {visibleError ? <p role="alert">{visibleError}</p> : null}
        <footer>
          <button type="button" onClick={close}>{form.cancel}</button>
          <button type="submit" disabled={!ready || pending}>{pending ? form.saving : form.save}</button>
        </footer>
      </form>
    )}
  </>
}

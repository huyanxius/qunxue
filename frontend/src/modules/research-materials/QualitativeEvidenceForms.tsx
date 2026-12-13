import { useMemo, useState } from 'react'

import { evidenceChoices, toggle, type EvidenceChoice, type MatrixSubject } from './qualitativeEvidence'
import type { QualitativeWorkspaceCopy } from './qualitativeWorkspaceCopy'
import type {
  ComparisonFindingKind,
  CreateAnalysisMemoLinkInput,
  CreateAnalysisThemeInput,
  MemoTargetKind,
  ResearchAnalysisSnapshot,
  SaveAnalysisCaseProfileInput,
  SaveCaseThemeMatrixCellInput,
} from './researchAnalysisModel'

type FormProps<T> = {
  readonly snapshot: ResearchAnalysisSnapshot
  readonly copy: QualitativeWorkspaceCopy
  readonly onSave: (body: T) => void | Promise<void>
}

function Checklist<T extends string>({ legend, choices, selected, onChange, accessibleLabel }: {
  legend: string
  choices: readonly EvidenceChoice<T>[]
  selected: T[]
  onChange: (next: T[]) => void
  accessibleLabel?: (label: string) => string
}) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      {choices.map(({ value, label }) => (
        <label key={value}>
          <input
            type="checkbox"
            aria-label={accessibleLabel?.(label)}
            checked={selected.includes(value)}
            onChange={() => onChange(toggle(selected, value))}
          />
          {label}
        </label>
      ))}
    </fieldset>
  )
}

export function ThemeForm({ snapshot, copy, onSave }: FormProps<CreateAnalysisThemeInput>) {
  const [label, setLabel] = useState('')
  const [concept, setConcept] = useState('')
  const [codes, setCodes] = useState<string[]>([])
  const [annotations, setAnnotations] = useState<string[]>([])
  const choices = useMemo(() => evidenceChoices(snapshot), [snapshot])
  const fields = copy.theme
  return (
    <form aria-label={fields.create} onSubmit={(event) => {
      event.preventDefault()
      void onSave({
        label: label.trim(), central_concept: concept.trim(),
        code_ids: codes, annotation_ids: annotations,
      })
    }}>
      <label><span>{fields.label}</span><input value={label} onChange={(event) => setLabel(event.target.value)} /></label>
      <label><span>{fields.concept}</span><textarea value={concept} onChange={(event) => setConcept(event.target.value)} /></label>
      <Checklist legend={fields.codes} choices={choices.codes} selected={codes} onChange={setCodes} />
      <Checklist legend={fields.evidence} choices={choices.annotations} selected={annotations} onChange={setAnnotations} />
      <button type="submit" disabled={!label.trim() || !concept.trim() || !codes.length || !annotations.length}>
        {fields.save}
      </button>
    </form>
  )
}

const targetKinds: readonly MemoTargetKind[] = ['project', 'material', 'source', 'code', 'case', 'comparison', 'draft']

export function MemoLinkForm({ snapshot, copy, onSave }: FormProps<CreateAnalysisMemoLinkInput>) {
  const [memoId, setMemoId] = useState('')
  const [kind, setKind] = useState<MemoTargetKind>('project')
  const [target, setTarget] = useState(snapshot.task_id)
  const [annotations, setAnnotations] = useState<string[]>([])
  const choices = useMemo(() => evidenceChoices(snapshot), [snapshot])
  const fields = copy.memo
  return (
    <form aria-label={fields.create} onSubmit={(event) => {
      event.preventDefault()
      void onSave({ memo_id: memoId, target_kind: kind, target_ref: target.trim(), annotation_ids: annotations })
    }}>
      <select aria-label={fields.memo} value={memoId} onChange={(event) => setMemoId(event.target.value)}>
        <option value="">{fields.choose}</option>
        {choices.memos.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select>
      <select aria-label={fields.target} value={kind} onChange={(event) => setKind(event.target.value as MemoTargetKind)}>
        {targetKinds.map((item) => <option key={item} value={item}>{fields.targets[item]}</option>)}
      </select>
      <input aria-label={fields.reference} value={target} onChange={(event) => setTarget(event.target.value)} />
      <Checklist legend={fields.evidence} choices={choices.annotations} selected={annotations} onChange={setAnnotations} />
      <button type="submit" disabled={!memoId || !target.trim() || !annotations.length}>{fields.save}</button>
    </form>
  )
}

export function CaseProfileForm({ snapshot, copy, onSave }: FormProps<SaveAnalysisCaseProfileInput>) {
  const [caseRef, setCaseRef] = useState('')
  const [label, setLabel] = useState('')
  const [attributeName, setAttributeName] = useState('')
  const [attributeValue, setAttributeValue] = useState('')
  const [summary, setSummary] = useState('')
  const [annotations, setAnnotations] = useState<string[]>([])
  const [memos, setMemos] = useState<string[]>([])
  const choices = useMemo(() => evidenceChoices(snapshot), [snapshot])
  const fields = copy.profile
  return (
    <form aria-label={fields.create} onSubmit={(event) => {
      event.preventDefault()
      void onSave({
        expected_version: null, case_ref: caseRef.trim(), display_label: label.trim(),
        attributes: attributeName.trim() && attributeValue.trim()
          ? [{ name: attributeName.trim(), value: attributeValue.trim() }] : [],
        summary: summary.trim(), annotation_ids: annotations, memo_ids: memos,
      })
    }}>
      <p>{fields.rule}</p>
      <label>
        <span>{fields.reference}</span>
        <input aria-label={fields.reference} value={caseRef} onChange={(event) => setCaseRef(event.target.value)} />
      </label>
      <label>
        <span>{fields.label}</span>
        <input aria-label={fields.label} value={label} onChange={(event) => setLabel(event.target.value)} />
      </label>
      <div>
        <label>
          <span>{fields.attribute}</span>
          <input aria-label={fields.attribute} value={attributeName} onChange={(event) => setAttributeName(event.target.value)} />
        </label>
        <label>
          <span>{fields.value}</span>
          <input aria-label={fields.value} value={attributeValue} onChange={(event) => setAttributeValue(event.target.value)} />
        </label>
      </div>
      <label>
        <span>{fields.summary}</span>
        <textarea aria-label={fields.summary} value={summary} onChange={(event) => setSummary(event.target.value)} />
      </label>
      <Checklist
        legend={fields.evidence} choices={choices.annotations} selected={annotations}
        onChange={setAnnotations} accessibleLabel={fields.sourceLabel}
      />
      <Checklist
        legend={fields.memos} choices={choices.memos} selected={memos}
        onChange={setMemos} accessibleLabel={fields.memoLabel}
      />
      <button type="submit" disabled={!caseRef.trim() || !label.trim() || !summary.trim() || !annotations.length}>
        {fields.save}
      </button>
    </form>
  )
}

const findingKinds: readonly ComparisonFindingKind[] = [
  'support', 'counterexample', 'contradict', 'competing_explanation', 'evidence_gap',
]

export function MatrixCellForm({ snapshot, subjects, copy, onSave }: FormProps<SaveCaseThemeMatrixCellInput> & {
  readonly subjects: readonly MatrixSubject[]
}) {
  const [profile, setProfile] = useState('')
  const [subjectKey, setSubjectKey] = useState('')
  const [summary, setSummary] = useState('')
  const [annotations, setAnnotations] = useState<string[]>([])
  const [memos, setMemos] = useState<string[]>([])
  const [findings, setFindings] = useState<ComparisonFindingKind[]>([])
  const subject = subjects.find((item) => item.ref === subjectKey)
  const choices = useMemo(() => evidenceChoices(snapshot), [snapshot])
  const fields = copy.cell
  return (
    <form aria-label={fields.add} onSubmit={(event) => {
      event.preventDefault()
      if (!subject) return
      void onSave({
        expected_version: null, case_profile_id: profile,
        subject_kind: subject.kind, subject_id: subject.id,
        summary: summary.trim(), annotation_ids: annotations,
        memo_ids: memos, finding_kinds: findings,
      })
    }}>
      <select aria-label={fields.profile} value={profile} onChange={(event) => setProfile(event.target.value)}>
        <option value="">{fields.chooseCase}</option>
        {snapshot.workspace?.case_profiles.map((item) => (
          <option key={item.profile_id} value={item.profile_id}>{item.display_label}</option>
        ))}
      </select>
      <select aria-label={fields.subject} value={subjectKey} onChange={(event) => setSubjectKey(event.target.value)}>
        <option value="">{fields.chooseSubject}</option>
        {subjects.map((item) => <option key={item.ref} value={item.ref}>{item.label}</option>)}
      </select>
      <textarea aria-label={fields.summary} value={summary} onChange={(event) => setSummary(event.target.value)} />
      <Checklist legend={fields.evidence} choices={choices.annotations} selected={annotations} onChange={setAnnotations} />
      <Checklist legend={fields.memos} choices={choices.memos} selected={memos} onChange={setMemos} />
      <Checklist
        legend={fields.findings}
        choices={findingKinds.map((value) => ({ value, label: fields.labels[value] }))}
        selected={findings}
        onChange={setFindings}
      />
      <button type="submit" disabled={!profile || !subject || !summary.trim() || !annotations.length}>{fields.save}</button>
    </form>
  )
}

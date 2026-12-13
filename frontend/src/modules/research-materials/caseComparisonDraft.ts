import type { AnalysisAnnotation, CreateCaseComparisonInput } from './researchAnalysisModel'

// These prefixes are part of existing saved case_labels. They are not UI
// strings: changing locale must never rename a case or break a replay.
const savedPrefix = { case: '案例：', time: '时间：', material: '材料：' }
export type ComparisonUnitKind = keyof typeof savedPrefix
type ComparisonUnit = {
  id: string
  kind: ComparisonUnitKind
  value: string
}

const findingKinds = ['support', 'counterexample', 'contradict'] as const
export function newComparisonDraft() {
  return {
    unitIds: [] as string[],
    annotationIds: [] as string[],
    title: '',
    question: '',
    support: '',
    counterexample: '',
    contradict: '',
    competing_explanation: '',
    evidence_gap: '',
    theory: '',
    nextStepKind: 'interview',
    nextStepAction: '',
    nextStepPriority: 'medium',
  }
}
type Draft = ReturnType<typeof newComparisonDraft>

export function comparisonUnits(
  annotations: readonly AnalysisAnnotation[],
  materialNames: Readonly<Record<string, string>>,
): ComparisonUnit[] {
  const units = new Map<string, ComparisonUnit>()
  function add(kind: ComparisonUnitKind, key: string, value: string) {
    const id = `${kind}:${key}`
    units.set(id, { id, kind, value })
  }
  // Preserve first occurrence within each group, independently of click order.
  for (const { case_label } of annotations) if (case_label) add('case', case_label, case_label)
  for (const { observed_at } of annotations) if (observed_at) add('time', observed_at, observed_at)
  for (const { material_id } of annotations) add('material', material_id, materialNames[material_id] ?? material_id)
  return [...units.values()]
}

export function canSaveComparison(draft: Draft) {
  return Boolean(
    draft.unitIds.length >= 2 && draft.annotationIds.length
    && draft.title.trim() && draft.question.trim() && draft.theory.trim()
    && findingKinds.some((kind) => draft[kind].trim()),
  )
}

export function comparisonBody(draft: Draft, units: readonly ComparisonUnit[]): CreateCaseComparisonInput {
  const selectedIds = new Set(draft.unitIds)
  const selected = units.filter((unit) => selectedIds.has(unit.id))
  const times = selected.filter((unit) => unit.kind === 'time').map((unit) => unit.value.trim()).filter(Boolean)
  const action = draft.nextStepAction.trim()
  return {
    title: draft.title.trim(),
    question: draft.question.trim(),
    case_labels: selected.map(({ kind, value }) => savedPrefix[kind] + value),
    time_labels: [...new Set(times)],
    findings: findingKinds.flatMap((kind) => {
      const statement = draft[kind].trim()
      return statement ? [{ kind, statement, annotation_ids: draft.annotationIds }] : []
    }),
    competing_explanations: draft.competing_explanation.trim() ? [draft.competing_explanation.trim()] : [],
    evidence_gaps: draft.evidence_gap.trim() ? [draft.evidence_gap.trim()] : [],
    next_steps: action ? [{ kind: draft.nextStepKind, action, priority: draft.nextStepPriority }] : [],
    theory_implication: draft.theory.trim(),
  }
}

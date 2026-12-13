import type {
  AnalysisCode,
  AnalysisTheme,
  CaseThemeMatrixCell,
  MatrixSubjectKind,
  ResearchAnalysisSnapshot,
} from './researchAnalysisModel'

export type EvidenceChoice<T extends string = string> = { value: T; label: string }

export function evidenceChoices({ annotations, codes, memos }: ResearchAnalysisSnapshot) {
  return {
    annotations: annotations.map((item) => ({ value: item.annotation_id, label: item.quote })),
    codes: codes.filter((item) => item.status === 'confirmed')
      .map((item) => ({ value: item.code_id, label: item.label })),
    memos: memos.filter((item) => item.status === 'confirmed')
      .map((item) => ({ value: item.memo_id, label: item.title })),
  }
}

export function confirmedThemes(themes: readonly AnalysisTheme[]) {
  return themes.filter((theme) => theme.status === 'confirmed')
}

export type MatrixSubject = { kind: MatrixSubjectKind; id: string; label: string; ref: string }

function subjectRef(kind: MatrixSubjectKind, id: string) {
  return `${kind}:${id}`
}

export function matrixSubjects(codes: readonly AnalysisCode[], themes: readonly AnalysisTheme[]): MatrixSubject[] {
  const subjects: MatrixSubject[] = []
  for (const code of codes) {
    if (code.status === 'confirmed') {
      subjects.push({ kind: 'code', id: code.code_id, label: code.label, ref: subjectRef('code', code.code_id) })
    }
  }
  for (const theme of confirmedThemes(themes)) {
    subjects.push({ kind: 'theme', id: theme.theme_id, label: theme.label, ref: subjectRef('theme', theme.theme_id) })
  }
  return subjects
}

// Index by stable case ID, then by the same typed reference as the picker.
// A code and a theme can share an ID. Match the first stored cell, as the
// original row scan did; never fill a gap using a label or another case.
export function indexMatrixCells(cells: readonly CaseThemeMatrixCell[]) {
  const rows = new Map<string, Map<string, CaseThemeMatrixCell>>()
  for (const cell of cells) {
    const profileId = cell.case_profile_id
    let row = rows.get(profileId)
    if (!row) {
      row = new Map()
      rows.set(profileId, row)
    }
    const ref = subjectRef(cell.subject_kind, cell.subject_id)
    if (!row.has(ref)) row.set(ref, cell)
  }
  return rows
}

export function toggle<T extends string>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value]
}

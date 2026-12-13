import { useMemo, useState } from 'react'

import type { AppLocale } from '../../i18n/appLocale'
import { getCodebookAnalysisCopy, type CodebookAnalysisCopy, type CodebookWrite } from './codebookAnalysisCopy'
import { getManualAnalysisFailure } from './manualAnalysisCopy'
import { CaseProfileForm, MatrixCellForm, MemoLinkForm, ThemeForm } from './QualitativeEvidenceForms'
import { confirmedThemes, indexMatrixCells, matrixSubjects, toggle } from './qualitativeEvidence'
import { getQualitativeWorkspaceCopy, type QualitativeWorkspaceCopy } from './qualitativeWorkspaceCopy'
import './qualitative-matrix.css'

import type {
  CodebookLifecycle,
  ConfigureCodebookEntryInput,
  CreateAnalysisMemoLinkInput,
  CreateAnalysisThemeInput,
  ResearchAnalysisSnapshot,
  SaveAnalysisCaseProfileInput,
  SaveCaseThemeMatrixCellInput,
  SetQualitativeMethodInput,
  TransitionCodebookEntryInput,
} from './researchAnalysisModel'

type QualitativeWorkspacePanelProps = {
  readonly snapshot: ResearchAnalysisSnapshot
  readonly locale?: AppLocale
  readonly onConfigureCodebook: (codeId: string, body: ConfigureCodebookEntryInput) => void | Promise<void>
  readonly onTransitionCodebook: (codeId: string, body: TransitionCodebookEntryInput) => void | Promise<void>
  readonly onCreateTheme: (body: CreateAnalysisThemeInput) => void | Promise<void>
  readonly onConfirmTheme: (themeId: string, reason: string, expectedVersion: number) => void | Promise<void>
  readonly onAttachMemo: (body: CreateAnalysisMemoLinkInput) => void | Promise<void>
  readonly onSaveCaseProfile: (body: SaveAnalysisCaseProfileInput) => void | Promise<void>
  readonly onSaveMatrixCell: (body: SaveCaseThemeMatrixCellInput) => void | Promise<void>
  readonly onSetMethod: (body: SetQualitativeMethodInput) => void | Promise<void>
}

type WorkspaceTab = 'codebook' | 'themes' | 'cases' | 'matrix'

type WriteFallback =
  | { readonly codebook: CodebookWrite }
  | { readonly action: keyof QualitativeWorkspaceCopy['failures'] }
type WriteFailure = { readonly cause: unknown; readonly fallback: WriteFallback }

function lines(value: string): string[] {
  return value.split('\n').map((item) => item.trim()).filter(Boolean)
}

export function QualitativeWorkspacePanel({
  snapshot,
  locale = 'zh-CN',
  onConfigureCodebook,
  onTransitionCodebook,
  onCreateTheme,
  onConfirmTheme,
  onAttachMemo,
  onSaveCaseProfile,
  onSaveMatrixCell,
  onSetMethod,
}: QualitativeWorkspacePanelProps) {
  const codebook = getCodebookAnalysisCopy(locale)
  const copy = getQualitativeWorkspaceCopy(locale)
  const workspace = snapshot.workspace
  const methodPresets = snapshot.method_presets ?? []
  const [tab, setTab] = useState<WorkspaceTab>('codebook')
  const [selectedMethod, setSelectedMethod] = useState(workspace?.method_preset.method ?? methodPresets[0]?.method)
  const [error, setError] = useState<WriteFailure | null>(null)
  const visibleError = error === null ? null : getManualAnalysisFailure(
    error.cause,
    'codebook' in error.fallback
      ? codebook[error.fallback.codebook].failed
      : copy.failures[error.fallback.action],
  )

  if (!workspace || !selectedMethod) return null
  const preset = methodPresets.find((item) => item.method === selectedMethod)

  async function run(operation: () => void | Promise<void>, fallback: WriteFallback): Promise<boolean> {
    setError(null)
    try {
      await operation()
      return true
    } catch (cause: unknown) {
      setError({ cause, fallback })
      return false
    }
  }

  async function report(operation: () => void | Promise<void>, fallback: WriteFallback): Promise<void> {
    await run(operation, fallback)
  }

  async function setMethod(method: typeof selectedMethod) {
    const previousMethod = selectedMethod
    setSelectedMethod(method)
    const saved = await run(
      () => onSetMethod({
        method,
        expected_version: workspace.method_preset.version || null,
      }),
      { action: 'method' },
    )
    if (!saved) setSelectedMethod(previousMethod)
  }

  const suggestedThemes = workspace.candidate_themes.filter((theme) => theme.status === 'candidate')
  return (
    <section className="qual-workspace" aria-label={copy.workspace}>
      <header className="qual-workspace__method">
        <label>
          <span>{copy.method}</span>
          <select aria-label={copy.method} value={selectedMethod} onChange={(event) => { void setMethod(event.target.value as typeof selectedMethod) }}>
            {methodPresets.map((item) => <option key={item.method} value={item.method}>{item.label}</option>)}
          </select>
        </label>
        {preset ? <div><strong>{preset.matrix_axes.join(' × ')}</strong><p>{preset.prompts}</p><small>{preset.guardrails}</small></div> : null}
      </header>
      {visibleError ? <p role="alert" className="qual-workspace__error">{visibleError}</p> : null}

      {suggestedThemes.length ? (
        <section className="qual-workspace__theme-candidates" aria-label={copy.pending.region}>
          <span>{copy.pending.title}</span>
          {suggestedThemes.map((theme) => (
            <ThemeCandidate
              key={theme.theme_id}
              theme={theme}
              copy={copy.pending}
              onConfirm={(themeId, reason, expectedVersion) =>
                report(() => onConfirmTheme(themeId, reason, expectedVersion), { action: 'confirm' })}
            />
          ))}
        </section>
      ) : null}

      <nav className="qual-workspace__tabs" aria-label={copy.tabs}>
        <button type="button" aria-pressed={tab === 'codebook'} onClick={() => setTab('codebook')}>{codebook.title}</button>
        <button type="button" aria-pressed={tab === 'themes'} onClick={() => setTab('themes')}>{copy.themes}</button>
        <button type="button" aria-pressed={tab === 'cases'} onClick={() => setTab('cases')}>{copy.cases}</button>
        <button type="button" aria-pressed={tab === 'matrix'} onClick={() => setTab('matrix')}>{copy.matrix}</button>
      </nav>

      {tab === 'codebook' ? (
        <CodebookPanel
          snapshot={snapshot}
          copy={codebook}
          onConfigure={(codeId, body) => report(() => onConfigureCodebook(codeId, body), { codebook: 'boundary' })}
          onTransition={(codeId, body) => report(() => onTransitionCodebook(codeId, body), { codebook: 'lifecycle' })}
        />
      ) : null}
      {tab === 'themes' ? (
        <ThemesAndMemosPanel
          snapshot={snapshot}
          copy={copy}
          onCreateTheme={(body) => report(() => onCreateTheme(body), { action: 'theme' })}
          onAttachMemo={(body) => report(() => onAttachMemo(body), { action: 'memo' })}
        />
      ) : null}
      {tab === 'cases' ? (
        <CaseProfilesPanel snapshot={snapshot} copy={copy} onSave={(body) => report(() => onSaveCaseProfile(body), { action: 'profile' })} />
      ) : null}
      {tab === 'matrix' ? (
        <CaseThemeMatrixPanel snapshot={snapshot} copy={copy} onSave={(body) => report(() => onSaveMatrixCell(body), { action: 'matrix' })} />
      ) : null}
    </section>
  )
}

function ThemeCandidate({ theme, copy, onConfirm }: {
  theme: NonNullable<ResearchAnalysisSnapshot['workspace']>['candidate_themes'][number]
  copy: QualitativeWorkspaceCopy['pending']
  onConfirm: QualitativeWorkspacePanelProps['onConfirmTheme']
}) {
  const [reason, setReason] = useState('')
  return (
    <article>
      <strong>{theme.label}</strong>
      <p>{theme.central_concept}</p>
      <label>
        <span>{copy.reason}</span>
        <input aria-label={copy.reasonFor(theme.label)} value={reason} onChange={(event) => setReason(event.target.value)} />
      </label>
      <button type="button" disabled={!reason.trim()} onClick={() => { void onConfirm(theme.theme_id, reason.trim(), theme.version) }}>
        {copy.confirm}
      </button>
    </article>
  )
}

function CodebookPanel({ snapshot, copy, onConfigure, onTransition }: {
  snapshot: ResearchAnalysisSnapshot
  copy: CodebookAnalysisCopy
  onConfigure: QualitativeWorkspacePanelProps['onConfigureCodebook']
  onTransition: QualitativeWorkspacePanelProps['onTransitionCodebook']
}) {
  const [editingCodeId, setEditingCodeId] = useState<string | null>(null)
  const entries = snapshot.workspace?.codebook_entries ?? []
  const confirmedCodes = snapshot.codes.filter((item) => item.status === 'confirmed')
  return (
    <section className="qual-codebook" aria-label={copy.title}>
      {confirmedCodes.map((code) => {
        const entry = entries.find((item) => item.code_id === code.code_id)
        return (
          <article key={code.code_id}>
            <header><div><strong>{code.label}</strong><p>{code.definition}</p></div><span>{entry ? `v${entry.version} · ${copy.lifecycle.state[entry.lifecycle]}` : copy.incomplete}</span></header>
            {entry ? <><dl><dt>{copy.inclusion}</dt><dd>{entry.inclusion_rules.join(copy.ruleSeparator)}</dd><dt>{copy.exclusion}</dt><dd>{entry.exclusion_rules.join(copy.ruleSeparator)}</dd><dt>{copy.examples}</dt><dd>{copy.exampleCount(entry.positive_example_annotation_ids.length, entry.negative_example_annotation_ids.length)}</dd></dl><CodeLifecycleEditor codeId={code.code_id} entry={entry} codes={confirmedCodes} copy={copy} onTransition={onTransition} /></> : null}
            <button type="button" aria-label={copy.editLabel(Boolean(entry), code.label)} onClick={() => setEditingCodeId(code.code_id)}>{entry ? copy.revise : copy.complete}</button>
            {editingCodeId === code.code_id ? <CodebookForm code={code} entry={entry} annotations={snapshot.annotations} codes={confirmedCodes} copy={copy} onCancel={() => setEditingCodeId(null)} onSave={onConfigure} /> : null}
          </article>
        )
      })}
      {!confirmedCodes.length ? <p>{copy.empty}</p> : null}
    </section>
  )
}

function CodebookForm({ code, entry, annotations, codes, copy, onCancel, onSave }: {
  copy: CodebookAnalysisCopy
  code: ResearchAnalysisSnapshot['codes'][number]
  entry: NonNullable<ResearchAnalysisSnapshot['workspace']>['codebook_entries'][number] | undefined
  annotations: ResearchAnalysisSnapshot['annotations']
  codes: ResearchAnalysisSnapshot['codes']
  onCancel: () => void
  onSave: QualitativeWorkspacePanelProps['onConfigureCodebook']
}) {
  const [included, setIncluded] = useState(entry?.inclusion_rules.join('\n') ?? '')
  const [excluded, setExcluded] = useState(entry?.exclusion_rules.join('\n') ?? '')
  const [parent, setParent] = useState(entry?.parent_code_id ?? '')
  const [positive, setPositive] = useState(entry?.positive_example_annotation_ids ?? [])
  const [negative, setNegative] = useState(entry?.negative_example_annotation_ids ?? [])
  const canSave = lines(included).length && lines(excluded).length && positive.length && negative.length
  return (
    <form aria-label={copy.formLabel(code.label)} onSubmit={(event) => { event.preventDefault(); if (!canSave) return; void onSave(code.code_id, { expected_version: entry?.version ?? null, inclusion_rules: lines(included), exclusion_rules: lines(excluded), parent_code_id: parent || null, positive_example_annotation_ids: positive, negative_example_annotation_ids: negative }) }}>
      <label><span>{copy.inclusionRules} <small>{copy.onePerLine}</small></span><textarea aria-label={copy.inclusionRules} value={included} onChange={(event) => setIncluded(event.target.value)} /></label>
      <label><span>{copy.exclusionRules} <small>{copy.onePerLine}</small></span><textarea aria-label={copy.exclusionRules} value={excluded} onChange={(event) => setExcluded(event.target.value)} /></label>
      <label><span>{copy.parent}</span><select aria-label={copy.parent} value={parent} onChange={(event) => setParent(event.target.value)}><option value="">{copy.noParent}</option>{codes.filter((item) => item.code_id !== code.code_id).map((item) => <option key={item.code_id} value={item.code_id}>{item.label}</option>)}</select></label>
      <fieldset><legend>{copy.positive}</legend>{annotations.map((item) => <label key={item.annotation_id}><input type="checkbox" aria-label={copy.positiveExample(item.quote)} checked={positive.includes(item.annotation_id)} onChange={() => setPositive(toggle(positive, item.annotation_id))} /><span>{item.quote}</span></label>)}</fieldset>
      <fieldset><legend>{copy.negative}</legend>{annotations.map((item) => <label key={item.annotation_id}><input type="checkbox" aria-label={copy.negativeExample(item.quote)} checked={negative.includes(item.annotation_id)} onChange={() => setNegative(toggle(negative, item.annotation_id))} /><span>{item.quote}</span></label>)}</fieldset>
      <footer><button type="button" onClick={onCancel}>{copy.cancel}</button><button type="submit" disabled={!canSave}>{copy.boundary.save}</button></footer>
    </form>
  )
}

function CodeLifecycleEditor({ codeId, entry, codes, copy, onTransition }: {
  copy: CodebookAnalysisCopy
  codeId: string
  entry: NonNullable<ResearchAnalysisSnapshot['workspace']>['codebook_entries'][number]
  codes: ResearchAnalysisSnapshot['codes']
  onTransition: QualitativeWorkspacePanelProps['onTransitionCodebook']
}) {
  const [open, setOpen] = useState(false)
  const [lifecycle, setLifecycle] = useState<CodebookLifecycle>('retired')
  const [related, setRelated] = useState<string[]>([])
  const [reason, setReason] = useState('')
  return (
    <div className="qual-codebook__lifecycle">
      <button type="button" onClick={() => setOpen(!open)}>{copy.lifecycle.edit}</button>
      {open ? (
        <form aria-label={copy.lifecycle.form} onSubmit={(event) => { event.preventDefault(); void onTransition(codeId, { expected_version: entry.version, lifecycle, related_code_ids: related, reason: reason.trim() }) }}>
          <select aria-label={copy.lifecycle.select} value={lifecycle} onChange={(event) => setLifecycle(event.target.value as CodebookLifecycle)}>
            <option value="merged">{copy.lifecycle.action.merged}</option>
            <option value="split">{copy.lifecycle.action.split}</option>
            <option value="retired">{copy.lifecycle.action.retired}</option>
          </select>
          {lifecycle !== 'retired' ? <fieldset><legend>{copy.lifecycle.related}</legend>{codes.filter((item) => item.code_id !== codeId).map((item) => <label key={item.code_id}><input type="checkbox" checked={related.includes(item.code_id)} onChange={() => setRelated(toggle(related, item.code_id))} />{item.label}</label>)}</fieldset> : null}
          <input aria-label={copy.lifecycle.reason} value={reason} onChange={(event) => setReason(event.target.value)} />
          <button type="submit" disabled={!reason.trim() || (lifecycle !== 'retired' && !related.length)}>{copy.lifecycle.save}</button>
        </form>
      ) : null}
    </div>
  )
}

type EvidenceViewProps = {
  snapshot: ResearchAnalysisSnapshot
  copy: QualitativeWorkspaceCopy
}

function ThemesAndMemosPanel({ snapshot, copy, onCreateTheme, onAttachMemo }: EvidenceViewProps & {
  onCreateTheme: QualitativeWorkspacePanelProps['onCreateTheme']
  onAttachMemo: QualitativeWorkspacePanelProps['onAttachMemo']
}) {
  const [mode, setMode] = useState<'theme' | 'memo' | null>(null)
  return (
    <section className="qual-themes" aria-label={copy.themes}>
      <div className="qual-workspace__actions">
        <button type="button" onClick={() => setMode('theme')}>{copy.theme.create}</button>
        <button type="button" onClick={() => setMode('memo')}>{copy.memo.create}</button>
      </div>
      {confirmedThemes(snapshot.workspace?.formal_themes ?? []).map((theme) => (
        <article key={theme.theme_id}>
          <span>{copy.theme.confirmed}</span>
          <strong>{theme.label}</strong>
          <p>{theme.central_concept}</p>
          <small>{copy.theme.counts(theme.annotation_ids.length, theme.code_ids.length)}</small>
        </article>
      ))}
      {mode === 'theme' ? <ThemeForm snapshot={snapshot} copy={copy} onSave={onCreateTheme} /> : null}
      {mode === 'memo' ? <MemoLinkForm snapshot={snapshot} copy={copy} onSave={onAttachMemo} /> : null}
    </section>
  )
}

function CaseProfilesPanel({ snapshot, copy, onSave }: EvidenceViewProps & {
  onSave: QualitativeWorkspacePanelProps['onSaveCaseProfile']
}) {
  const [open, setOpen] = useState(false)
  return (
    <section className="qual-cases" aria-label={copy.cases}>
      <button type="button" onClick={() => setOpen(true)}>{copy.profile.create}</button>
      {snapshot.workspace?.case_profiles.map((profile) => (
        <article key={profile.profile_id}>
          <strong>{profile.display_label}</strong>
          <span>{profile.attributes.map((item) => `${item.name}：${item.value}`).join(' · ')}</span>
          <p>{profile.summary}</p>
          <small>{copy.evidenceCount(profile.annotation_ids.length, profile.memo_ids.length)}</small>
        </article>
      ))}
      {open ? <CaseProfileForm snapshot={snapshot} copy={copy} onSave={onSave} /> : null}
    </section>
  )
}

function CaseThemeMatrixPanel({ snapshot, copy, onSave }: EvidenceViewProps & {
  onSave: QualitativeWorkspacePanelProps['onSaveMatrixCell']
}) {
  const workspace = snapshot.workspace
  const [open, setOpen] = useState(false)
  const subjects = useMemo(
    () => matrixSubjects(snapshot.codes, workspace?.formal_themes ?? []),
    [snapshot.codes, workspace?.formal_themes],
  )
  const rows = useMemo(() => indexMatrixCells(workspace?.matrix_cells ?? []), [workspace?.matrix_cells])
  const fields = copy.cell
  return (
    <section className="qual-matrix" aria-label={fields.region}>
      <button type="button" onClick={() => setOpen(true)}>{fields.add}</button>
      <div className="qual-matrix__table" role="table" tabIndex={0} aria-label={fields.region}>
        <div role="row" className="qual-matrix__row">
          <span role="columnheader">{fields.header}</span>
          {subjects.map((subject) => <span role="columnheader" key={subject.ref}>{subject.label}</span>)}
        </div>
        {workspace?.case_profiles.map((profile) => {
          const row = rows.get(profile.profile_id)
          return (
            <div role="row" className="qual-matrix__row" key={profile.profile_id}>
              <strong role="rowheader">{profile.display_label}</strong>
              {subjects.map((subject) => {
                const cell = row?.get(subject.ref)
                return (
                  <article role="cell" key={subject.ref}>
                    {cell ? (
                      <>
                        <p>{cell.summary}</p>
                        <small>{copy.evidenceCount(cell.annotation_ids.length, cell.memo_ids.length)}</small>
                        <div>{cell.finding_kinds.map((kind) => <span key={kind}>{fields.labels[kind] ?? kind}</span>)}</div>
                      </>
                    ) : <span>{fields.empty}</span>}
                  </article>
                )
              })}
            </div>
          )
        })}
      </div>
      {open ? <MatrixCellForm snapshot={snapshot} subjects={subjects} copy={copy} onSave={onSave} /> : null}
    </section>
  )
}

export type { QualitativeWorkspacePanelProps }

import { BrandLoading } from '../../ui/BrandLoading'
import { useMemo, useState } from 'react'

import { useAppLocale, type AppLocale } from '../../i18n/appLocale'
import { getAnalysisCandidateReviewCopy } from './analysisCandidateReviewCopy'
import { getManualAnalysisCopy, getManualAnalysisFailure } from './manualAnalysisCopy'

import type {
  AnalysisMemoKind,
  ConfigureCodebookEntryInput,
  CreateAnalysisCodeInput,
  CreateAnalysisMemoLinkInput,
  CreateAnalysisMemoInput,
  CreateAnalysisThemeInput,
  CreateCaseComparisonInput,
  AnalysisCodingPlan,
  ResearchAnalysisSnapshot,
  SaveAnalysisCaseProfileInput,
  SaveCaseThemeMatrixCellInput,
  SetQualitativeMethodInput,
  TransitionCodebookEntryInput,
} from './researchAnalysisModel'
import { QualitativeWorkspacePanel } from './QualitativeWorkspacePanel'
import {
  ResearchAnalysisCandidateCard,
  type ResearchAnalysisDecision,
} from './ResearchAnalysisCandidateCard'
import {
  ResearchCaseComparison,
  type CaseComparisonDecision,
} from './ResearchCaseComparison'

type ResearchAnalysisWorkspaceProps = {
  readonly snapshot: ResearchAnalysisSnapshot
  readonly selectedMaterialId: string | null
  readonly manualLocale?: AppLocale
  readonly materialNames?: Readonly<Record<string, string>>
  readonly onCreateCode: (body: CreateAnalysisCodeInput) => void | Promise<void>
  readonly onCreateMemo: (body: CreateAnalysisMemoInput) => void | Promise<void>
  readonly onDecideCode: (codeId: string, decision: ResearchAnalysisDecision, reason: string, expectedVersion: number) => void | Promise<void>
  readonly onDecideMemo: (memoId: string, decision: ResearchAnalysisDecision, reason: string, expectedVersion: number) => void | Promise<void>
  readonly onDecideCodingPlan?: (planId: string, body: { expected_version: number; decisions: Array<{ item_id: string; decision: 'confirmed' | 'rejected'; reason: string }> }) => void | Promise<void>
  readonly onRevokeCodingPlan?: (planId: string, body: { expected_version: number; reason: string }) => void | Promise<void>
  readonly onCreateComparison?: (body: CreateCaseComparisonInput) => void | Promise<void>
  readonly onDecideComparison?: (comparisonId: string, decision: CaseComparisonDecision, reason: string, expectedVersion: number) => void | Promise<void>
  readonly onConfigureCodebook?: (codeId: string, body: ConfigureCodebookEntryInput) => void | Promise<void>
  readonly onTransitionCodebook?: (codeId: string, body: TransitionCodebookEntryInput) => void | Promise<void>
  readonly onCreateTheme?: (body: CreateAnalysisThemeInput) => void | Promise<void>
  readonly onConfirmTheme?: (themeId: string, reason: string, expectedVersion: number) => void | Promise<void>
  readonly onAttachMemo?: (body: CreateAnalysisMemoLinkInput) => void | Promise<void>
  readonly onSaveCaseProfile?: (body: SaveAnalysisCaseProfileInput) => void | Promise<void>
  readonly onSaveMatrixCell?: (body: SaveCaseThemeMatrixCellInput) => void | Promise<void>
  readonly onSetMethod?: (body: SetQualitativeMethodInput) => void | Promise<void>
}

const unchangedComposerCopy = getAnalysisCandidateReviewCopy('zh-CN')

export function ResearchAnalysisWorkspace({
  snapshot,
  selectedMaterialId,
  manualLocale,
  materialNames,
  onCreateCode,
  onCreateMemo,
  onDecideCode,
  onDecideMemo,
  onDecideCodingPlan,
  onRevokeCodingPlan,
  onCreateComparison,
  onDecideComparison,
  onConfigureCodebook,
  onTransitionCodebook,
  onCreateTheme,
  onConfirmTheme,
  onAttachMemo,
  onSaveCaseProfile,
  onSaveMatrixCell,
  onSetMethod,
}: ResearchAnalysisWorkspaceProps) {
  const { locale } = useAppLocale()
  const reviewCopy = getAnalysisCandidateReviewCopy(locale)
  const copy = getManualAnalysisCopy(manualLocale ?? locale)
  const composerMemoKinds = manualLocale ? getAnalysisCandidateReviewCopy(manualLocale).memoKinds : reviewCopy.memoKinds
  const [scope, setScope] = useState<'material' | 'task'>(selectedMaterialId ? 'material' : 'task')
  const [composer, setComposer] = useState<'code' | 'memo' | null>(null)
  const [selectedAnnotationIds, setSelectedAnnotationIds] = useState<string[]>([])
  const [selectedCodeIds, setSelectedCodeIds] = useState<string[]>([])
  const [codeLabel, setCodeLabel] = useState('')
  const [codeDefinition, setCodeDefinition] = useState('')
  const [codeRationale, setCodeRationale] = useState('')
  const [memoTitle, setMemoTitle] = useState('')
  const [memoContent, setMemoContent] = useState('')
  const [memoKind, setMemoKind] = useState<AnalysisMemoKind>('analytic')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<{ cause: unknown } | null>(null)
  const visibleError = error && composer ? getManualAnalysisFailure(error.cause, copy[composer].failed) : null

  const visibleAnnotations = useMemo(() => (
    scope === 'material' && selectedMaterialId
      ? snapshot.annotations.filter((annotation) => annotation.material_id === selectedMaterialId)
      : snapshot.annotations
  ), [scope, selectedMaterialId, snapshot.annotations])
  const confirmedCodes = snapshot.codes.filter((code) => code.status === 'confirmed')
  const candidateCodes = snapshot.codes.filter((code) => code.status === 'candidate' && code.source === 'agent')
  const confirmedMemos = snapshot.memos.filter((memo) => memo.status === 'confirmed')
  const candidateMemos = snapshot.memos.filter((memo) => memo.status === 'candidate' && memo.source === 'agent')
  const candidatePlans = (snapshot.coding_plans ?? []).filter((plan) => plan.status === 'candidate' && plan.source === 'agent')
  // Batch-plan presentation remains a separate flow; its batch-only heading is unchanged.
  const reviewHeading = candidateCodes.length || candidateMemos.length ? reviewCopy : unchangedComposerCopy

  function toggle(values: string[], value: string, setValues: (next: string[]) => void) {
    setValues(values.includes(value) ? values.filter((item) => item !== value) : [...values, value])
  }

  function resetComposer() {
    setComposer(null)
    setSelectedAnnotationIds([])
    setSelectedCodeIds([])
    setCodeLabel('')
    setCodeDefinition('')
    setCodeRationale('')
    setMemoTitle('')
    setMemoContent('')
    setMemoKind('analytic')
    setError(null)
  }

  async function submitCode() {
    if (!codeLabel.trim() || !codeDefinition.trim() || !codeRationale.trim() || !selectedAnnotationIds.length || pending) return
    setPending(true)
    setError(null)
    try {
      await onCreateCode({
        label: codeLabel.trim(),
        definition: codeDefinition.trim(),
        rationale: codeRationale.trim(),
        annotation_ids: selectedAnnotationIds,
      })
      resetComposer()
    } catch (cause: unknown) {
      setError({ cause })
    } finally {
      setPending(false)
    }
  }

  async function submitMemo() {
    if (!memoTitle.trim() || !memoContent.trim() || pending) return
    setPending(true)
    setError(null)
    try {
      await onCreateMemo({
        title: memoTitle.trim(),
        content: memoContent.trim(),
        memo_kind: memoKind,
        annotation_ids: selectedAnnotationIds,
        code_ids: selectedCodeIds,
      })
      resetComposer()
    } catch (cause: unknown) {
      setError({ cause })
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="research-analysis" role="region" aria-label={copy.workspace.region}>
      <header className="research-analysis__header">
        <div>
          <strong>{copy.workspace.records}</strong>
          <span>{copy.workspace.counts(snapshot.annotations.length, confirmedCodes.length, confirmedMemos.length, snapshot.comparisons.filter((item) => item.status === 'confirmed').length)}</span>
        </div>
        <div className="research-analysis__scope" aria-label={copy.workspace.scope}>
          {selectedMaterialId ? <button type="button" aria-pressed={scope === 'material'} onClick={() => setScope('material')}>{copy.workspace.thisMaterial}</button> : null}
          <button type="button" aria-pressed={scope === 'task'} onClick={() => setScope('task')}>{copy.workspace.wholeProject}</button>
        </div>
      </header>

      <div className="research-analysis__actions" aria-label={copy.workspace.actions}>
        <button className="qx-button qx-button--primary" type="button" onClick={() => { resetComposer(); setComposer('code') }}>{copy.code.open}</button>
        <button className="qx-button" type="button" onClick={() => { resetComposer(); setComposer('memo') }}>{copy.memo.open}</button>
      </div>

      <div className="research-analysis__annotations" aria-label={copy.workspace.evidence}>
        {visibleAnnotations.map((annotation) => (
          <article key={annotation.annotation_id}>
            <blockquote>{annotation.quote}</blockquote>
            <p>{annotation.note}</p>
            {annotation.reflection ? <p className="is-reflection"><span>{copy.workspace.reflection}</span>{annotation.reflection}</p> : null}
            <small>{[annotation.case_label, annotation.observed_at, copy.workspace.locator(annotation.locator)].filter(Boolean).join(' · ')}</small>
          </article>
        ))}
        {!visibleAnnotations.length ? <p className="research-analysis__empty">{copy.workspace.emptyEvidence}</p> : null}
      </div>

      {candidateCodes.length || candidateMemos.length || candidatePlans.length ? (
        <section className="research-analysis__candidates" aria-label={reviewHeading.group}>
          <h4>{reviewHeading.heading}</h4>
          {candidateCodes.map((code) => (
            <ResearchAnalysisCandidateCard
              key={code.code_id}
              kindLabel={reviewCopy.code}
              title={code.label}
              detail={code.definition}
              rationale={code.rationale}
              version={code.version}
              onDecide={(decision, reason, version) => onDecideCode(code.code_id, decision, reason, version)}
            />
          ))}
          {candidateMemos.map((memo) => (
            <ResearchAnalysisCandidateCard
              key={memo.memo_id}
              kindLabel={reviewCopy.memo}
              title={memo.title}
              detail={memo.content}
              version={memo.version}
              onDecide={(decision, reason, version) => onDecideMemo(memo.memo_id, decision, reason, version)}
            />
          ))}
          {candidatePlans.map((plan) => (
            <CodingPlanCard key={plan.plan_id} plan={plan} onDecide={onDecideCodingPlan} />
          ))}
        </section>
      ) : null}

      <section className="research-analysis__confirmed" aria-label={reviewCopy.confirmedGroup}>
        {confirmedCodes.map((code) => (
          <article key={code.code_id}>
            <span>{reviewCopy.confirmed}</span>
            <strong>{code.label}</strong>
            <p>{code.definition}</p>
          </article>
        ))}
        {confirmedMemos.map((memo) => (
          <article key={memo.memo_id}>
            <span>{reviewCopy.confirmed} · {reviewCopy.memoKinds[memo.memo_kind]}</span>
            <strong>{memo.title}</strong>
            <p>{memo.content}</p>
          </article>
        ))}
        {(snapshot.coding_plans ?? []).filter((plan) => plan.status === 'applied' || plan.status === 'partially_applied').map((plan) => (
          <AppliedCodingPlanRow key={plan.plan_id} plan={plan} onRevoke={onRevokeCodingPlan} />
        ))}
      </section>

      <ResearchCaseComparison
        locale={manualLocale ?? locale}
        annotations={snapshot.annotations}
        comparisons={snapshot.comparisons}
        materialNames={materialNames}
        onCreate={onCreateComparison}
        onDecide={onDecideComparison}
      />

      {snapshot.workspace
        && onConfigureCodebook
        && onTransitionCodebook
        && onCreateTheme
        && onConfirmTheme
        && onAttachMemo
        && onSaveCaseProfile
        && onSaveMatrixCell
        && onSetMethod ? (
          <QualitativeWorkspacePanel
            snapshot={snapshot}
            codebookLocale={manualLocale ?? locale}
            onConfigureCodebook={onConfigureCodebook}
            onTransitionCodebook={onTransitionCodebook}
            onCreateTheme={onCreateTheme}
            onConfirmTheme={onConfirmTheme}
            onAttachMemo={onAttachMemo}
            onSaveCaseProfile={onSaveCaseProfile}
            onSaveMatrixCell={onSaveMatrixCell}
            onSetMethod={onSetMethod}
          />
        ) : null}

      {composer ? (
        <form className="research-analysis__composer" aria-label={copy[composer].open} onSubmit={(event) => {
          event.preventDefault()
          if (composer === 'code') void submitCode()
          else void submitMemo()
        }}>
          <fieldset>
            <legend>{copy[composer].evidence}</legend>
            {visibleAnnotations.map((annotation) => (
              <label key={annotation.annotation_id}>
                <input type="checkbox" checked={selectedAnnotationIds.includes(annotation.annotation_id)} onChange={() => toggle(selectedAnnotationIds, annotation.annotation_id, setSelectedAnnotationIds)} />
                <span>{annotation.quote}</span>
              </label>
            ))}
          </fieldset>
          {composer === 'code' ? (
            <>
              <label><span>{copy.code.name}</span><input aria-label={copy.code.name} value={codeLabel} onChange={(event) => setCodeLabel(event.target.value)} /></label>
              <label><span>{copy.code.definition}</span><textarea aria-label={copy.code.definition} value={codeDefinition} onChange={(event) => setCodeDefinition(event.target.value)} rows={2} /></label>
              <label><span>{copy.code.rationale}</span><textarea aria-label={copy.code.rationale} value={codeRationale} onChange={(event) => setCodeRationale(event.target.value)} rows={2} /></label>
            </>
          ) : (
            <>
              <label><span>{copy.memo.title}</span><input aria-label={copy.memo.title} value={memoTitle} onChange={(event) => setMemoTitle(event.target.value)} /></label>
              <label><span>{copy.memo.kind}</span><select aria-label={copy.memo.kind} value={memoKind} onChange={(event) => setMemoKind(event.target.value as AnalysisMemoKind)}>{Object.entries(composerMemoKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <label><span>{copy.memo.content}</span><textarea aria-label={copy.memo.content} value={memoContent} onChange={(event) => setMemoContent(event.target.value)} rows={4} /></label>
              {confirmedCodes.length ? <fieldset><legend>{copy.memo.codes}</legend>{confirmedCodes.map((code) => <label key={code.code_id}><input type="checkbox" checked={selectedCodeIds.includes(code.code_id)} onChange={() => toggle(selectedCodeIds, code.code_id, setSelectedCodeIds)} /><span>{code.label}</span></label>)}</fieldset> : null}
            </>
          )}
          {visibleError ? <p role="alert">{visibleError}</p> : null}
          <footer>
            <button className="qx-button" type="button" onClick={resetComposer}>{copy.cancel}</button>
            <button className="qx-button qx-button--primary" type="submit" disabled={pending || (composer === 'code' ? !selectedAnnotationIds.length || !codeLabel.trim() || !codeDefinition.trim() || !codeRationale.trim() : !memoTitle.trim() || !memoContent.trim())}>{pending ? copy.saving : copy[composer].save}</button>
          </footer>
        </form>
      ) : null}
    </section>
  )
}

export type { ResearchAnalysisWorkspaceProps }

function CodingPlanCard({
  plan,
  onDecide,
}: {
  readonly plan: AnalysisCodingPlan
  readonly onDecide?: ResearchAnalysisWorkspaceProps['onDecideCodingPlan']
}) {
  const [reason, setReason] = useState('')
  const [decisions, setDecisions] = useState<Record<string, 'confirmed' | 'rejected'>>({})
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const allDecided = plan.items.every((item) => decisions[item.item_id])

  async function choose(itemId: string, decision: 'confirmed' | 'rejected') {
    if (!onDecide || !reason.trim() || pending) return
    const next = { ...decisions, [itemId]: decision }
    setDecisions(next)
    if (!plan.items.every((item) => next[item.item_id])) return
    setPending(true)
    setError(null)
    try {
      await onDecide(plan.plan_id, {
        expected_version: plan.version,
        decisions: plan.items.map((item) => ({ item_id: item.item_id, decision: next[item.item_id], reason: reason.trim() })),
      })
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : '编码计划未保存。')
      setDecisions({})
    } finally {
      setPending(false)
    }
  }

  return (
    <article className="research-analysis-candidate research-analysis-candidate--plan" aria-label={`编码计划候选：${plan.title}`}>
      <header><span>编码计划 · 待确认</span><strong>{plan.title}</strong></header>
      <p>{plan.rationale}</p>
      <div className="research-analysis-plan__items">
        {plan.items.map((item) => (
          <div key={item.item_id} className="research-analysis-plan__item">
            <blockquote>{item.quote}</blockquote>
            <p>{item.code_label} · 置信度 {Math.round(item.confidence * 100)}%</p>
            <small>{[item.locator.page ? `第 ${item.locator.page} 页` : '', item.locator.section_path.join(' / '), `字符 ${item.quote_start}–${item.quote_end}`].filter(Boolean).join(' · ')}</small>
            <footer>
              <button type="button" disabled={!reason.trim() || pending || Boolean(decisions[item.item_id])} onClick={() => void choose(item.item_id, 'rejected')}>拒绝此项</button>
              <button type="button" className="is-primary" disabled={!reason.trim() || pending || Boolean(decisions[item.item_id])} onClick={() => void choose(item.item_id, 'confirmed')}>确认此项</button>
            </footer>
          </div>
        ))}
      </div>
      <label><span>逐条判断依据</span><textarea aria-label="编码计划判断依据" value={reason} onChange={(event) => setReason(event.target.value)} rows={2} placeholder="回到原文核对后再确认或拒绝" /></label>
      {!onDecide ? <p>当前界面暂不支持确认，请回到研究分析页。</p> : null}
      {allDecided && pending ? <BrandLoading compact message="正在保存编码计划…" /> : null}
      {error ? <p role="alert" className="research-analysis-candidate__error">{error}</p> : null}
    </article>
  )
}

function AppliedCodingPlanRow({
  plan,
  onRevoke,
}: {
  readonly plan: AnalysisCodingPlan
  readonly onRevoke?: ResearchAnalysisWorkspaceProps['onRevokeCodingPlan']
}) {
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState(false)
  async function revoke() {
    if (!onRevoke || !reason.trim() || pending) return
    setPending(true)
    try {
      await onRevoke(plan.plan_id, { expected_version: plan.version, reason: reason.trim() })
    } finally {
      setPending(false)
    }
  }
  return (
    <article className="research-analysis-confirmed-plan" aria-label={`已应用编码计划：${plan.title}`}>
      <span>已应用编码计划 · {plan.items.filter((item) => item.status === 'applied').length}/{plan.items.length} 项</span>
      <strong>{plan.title}</strong>
      {onRevoke ? <footer><input aria-label="撤销编码计划理由" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="需要撤回时填写理由" /><button type="button" disabled={!reason.trim() || pending} onClick={() => void revoke()}>撤销本批次</button></footer> : null}
    </article>
  )
}

import { BrandLoading } from '../../ui/BrandLoading'
import { WarningCircleIcon } from '@phosphor-icons/react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import type { ResearchAnalysisDecision } from './ResearchAnalysisCandidateCard'
import { ResearchAnalysisWorkspace } from './ResearchAnalysisWorkspace'
import { ResearchCyclePanel } from './ResearchCyclePanel'
import {
  codingPlanReceipt,
  getCodingPlanReceiptCopy,
  type CodingPlanReceipt,
  type CodingPlanReceiptAction,
} from './analysisCodingPlanReceipt'
import { getAnalysisPanelReviewFeedback, type AnalysisReviewOutcome } from './analysisPanelReviewFeedback'
import { getCodebookAnalysisCopy, type CodebookWrite } from './codebookAnalysisCopy'
import { getManualAnalysisCopy, getManualAnalysisFailure } from './manualAnalysisCopy'
import {
  attachAnalysisMemo,
  configureCodebookEntry,
  confirmAnalysisTheme,
  createAnalysisCode,
  createAnalysisMemo,
  createAnalysisTheme,
  createCaseComparison,
  decideAnalysisCode,
  decideAnalysisMemo,
  decideCaseComparison,
  decideCodingPlan,
  revokeCodingPlan,
  getAnalysisSnapshot,
  getResearchCycleSnapshot,
  saveAnalysisCaseProfile,
  saveCaseThemeMatrixCell,
  setQualitativeMethod,
  transitionCodebookEntry,
} from './researchAnalysisApi'
import type {
  AnalysisCodingPlan,
  ConfigureCodebookEntryInput,
  CreateAnalysisCodeInput,
  CreateAnalysisMemoInput,
  CreateAnalysisMemoLinkInput,
  CreateAnalysisThemeInput,
  CreateCaseComparisonInput,
  DecideCodingPlanInput,
  RevokeCodingPlanInput,
  ResearchAnalysisSnapshot,
  SaveAnalysisCaseProfileInput,
  SaveCaseThemeMatrixCellInput,
  SetQualitativeMethodInput,
  TransitionCodebookEntryInput,
} from './researchAnalysisModel'
import type { ResearchCycleSnapshot } from './researchCycleModel'
import { listResearchMaterials } from './researchMaterialsApi'
import type { ResearchMaterial } from './researchMaterialsModel'
import './research-materials.css'

type ResearchAnalysisPanelProps = {
  readonly embedded?: boolean
  readonly onChanged?: () => void
  readonly taskId: string
  readonly refreshKey?: number
}

type CodebookSaveOutcome = { kind: 'codebookSave'; operation: CodebookWrite }

type ScopedOutcome = AnalysisReviewOutcome
  | CodebookSaveOutcome
  | { kind: 'codingPlan'; receipt: CodingPlanReceipt }
  | { kind: 'manualSave'; record: 'code' | 'memo' }

type ScopedNotice = {
  readonly taskId: string
  readonly outcome: ScopedOutcome | null
}

/**
 * 分析：把材料里已经标出来的片段收拢成编码、主题和案例比较。
 *
 * 这里和材料工具是两件事，所以是两个组件。它们曾经共用一个组件、靠一个 mode 开关切换，
 * 结果两边的布局互相牵制——材料侧为了迁就分析侧藏掉了自己的工具栏，分析侧又拿不到自己的
 * 页头。拆开之后，各自只对自己的任务负责，共享的只有下面那层 API。
 */
export function ResearchAnalysisPanel({ taskId, refreshKey = 0, embedded = false, onChanged }: ResearchAnalysisPanelProps) {
  const { locale } = useAppLocale()
  // The embedded coding workspace is a separate entry and keeps its own manual copy.
  const manualLocale = embedded ? 'zh-CN' : locale
  const copy = getManualAnalysisCopy(manualLocale)
  const codebookCopy = getCodebookAnalysisCopy(manualLocale)
  const [snapshot, setSnapshot] = useState<ResearchAnalysisSnapshot | null>(null)
  const [cycle, setCycle] = useState<ResearchCycleSnapshot | null>(null)
  const [materials, setMaterials] = useState<readonly ResearchMaterial[]>([])
  const [loading, setLoading] = useState(true)
  const [cycleLoading, setCycleLoading] = useState(false)
  const [error, setError] = useState<{ cause: unknown } | null>(null)
  const visibleError = error ? getManualAnalysisFailure(error.cause, copy.panel.unavailable) : null
  const [cycleError, setCycleError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | ScopedNotice | null>(null)
  const loadGeneration = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const cycleAbortRef = useRef<AbortController | null>(null)
  const scopedOutcome = typeof notice !== 'string' && notice?.taskId === taskId ? notice.outcome : null
  const visibleNotice = typeof notice === 'string' ? notice
    : scopedOutcome?.kind === 'codingPlan' ? getCodingPlanReceiptCopy(locale, scopedOutcome.receipt)
    : scopedOutcome?.kind === 'manualSave' ? copy[scopedOutcome.record].saved
    : scopedOutcome?.kind === 'codebookSave' ? codebookCopy[scopedOutcome.operation].saved
    : scopedOutcome ? getAnalysisPanelReviewFeedback(locale, scopedOutcome)
    : null

  useEffect(() => {
    setNotice((current) => current && typeof current !== 'string' && current.taskId !== taskId ? null : current)
  }, [taskId])

  const loadAnalysis = useCallback(async (signal?: AbortSignal) => {
    const generation = ++loadGeneration.current
    setLoading(true)
    setError(null)
    try {
      const result = await getAnalysisSnapshot(taskId, signal)
      if (signal?.aborted || generation !== loadGeneration.current) return
      setSnapshot(result)
    } catch (cause: unknown) {
      if (
        (cause as { name?: string } | null)?.name !== 'AbortError'
        && !signal?.aborted
        && generation === loadGeneration.current
      ) setError({ cause })
    } finally {
      if (!signal?.aborted && generation === loadGeneration.current) setLoading(false)
    }
  }, [taskId])

  useEffect(() => {
    const controller = new AbortController()
    abortRef.current?.abort()
    abortRef.current = controller
    void loadAnalysis(controller.signal)
    return () => {
      controller.abort()
      if (abortRef.current === controller) abortRef.current = null
      loadGeneration.current += 1
    }
  }, [taskId, refreshKey, loadAnalysis])

  useEffect(() => {
    const controller = new AbortController()
    void listResearchMaterials(taskId, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setMaterials(result.items.filter((item) => item.status !== 'deleted'))
      })
      .catch(() => {
        // 材料名只用于把编码显示成人看得懂的来源，取不到就退回 ID，不打断分析。
      })
    return () => controller.abort()
  }, [taskId])

  useEffect(() => {
    const controller = new AbortController()
    cycleAbortRef.current?.abort()
    cycleAbortRef.current = controller
    setCycleLoading(true)
    setCycleError(null)
    void getResearchCycleSnapshot(taskId, controller.signal).then((next) => {
      if (!controller.signal.aborted) setCycle(next)
    }).catch((cause: unknown) => {
      if ((cause as { name?: string } | null)?.name !== 'AbortError' && !controller.signal.aborted) {
        setCycleError(cause instanceof Error ? cause.message : '研究循环暂时无法加载。')
      }
    }).finally(() => {
      if (!controller.signal.aborted) setCycleLoading(false)
    })
    return () => {
      controller.abort()
      if (cycleAbortRef.current === controller) cycleAbortRef.current = null
    }
  }, [snapshot, taskId])

  async function withScopedNotice(operation: () => Promise<ScopedOutcome | null>) {
    // The pending ticket hides the previous result. Only its own successful action can finish it.
    const pending: ScopedNotice = { taskId, outcome: null }
    setNotice(pending)
    const outcome = await operation()
    setNotice((current) => current === pending ? { taskId, outcome } : current)
  }

  async function withReviewNotice(outcome: AnalysisReviewOutcome, operation: () => Promise<unknown>) {
    await withScopedNotice(async () => {
      await operation()
      return outcome
    })
  }

  async function refreshAfter(operation: () => Promise<unknown>, done: string | AnalysisReviewOutcome | CodebookSaveOutcome) {
    setError(null)
    const refresh = async () => {
      await operation()
      await loadAnalysis()
    }
    if (typeof done === 'string') {
      setNotice(null)
      await refresh()
      setNotice(done)
    } else {
      await withScopedNotice(async () => {
        await refresh()
        return done
      })
    }
    onChanged?.()
  }

  async function saveCode(body: CreateAnalysisCodeInput) {
    const created = await createAnalysisCode(taskId, body)
    setSnapshot((current) => current
      ? { ...current, codes: [...current.codes, created] }
      : { task_id: taskId, annotations: [], codes: [created], memos: [], comparisons: [] })
    setNotice(embedded ? copy.code.saved : { taskId, outcome: { kind: 'manualSave', record: 'code' } })
    onChanged?.()
  }

  async function saveMemo(body: CreateAnalysisMemoInput) {
    const created = await createAnalysisMemo(taskId, body)
    setSnapshot((current) => current
      ? { ...current, memos: [...current.memos, created] }
      : { task_id: taskId, annotations: [], codes: [], memos: [created], comparisons: [] })
    setNotice(embedded ? copy.memo.saved : { taskId, outcome: { kind: 'manualSave', record: 'memo' } })
    onChanged?.()
  }

  async function decideCode(codeId: string, decision: ResearchAnalysisDecision, reason: string, expectedVersion: number) {
    await withReviewNotice({ kind: 'code', decision }, async () => {
      const updated = await decideAnalysisCode(taskId, codeId, { decision, reason, expected_version: expectedVersion })
      setSnapshot((current) => current
        ? { ...current, codes: current.codes.map((code) => code.code_id === updated.code_id ? updated : code) }
        : current)
    })
  }

  async function decideMemo(memoId: string, decision: ResearchAnalysisDecision, reason: string, expectedVersion: number) {
    await withReviewNotice({ kind: 'memo', decision }, async () => {
      const updated = await decideAnalysisMemo(taskId, memoId, { decision, reason, expected_version: expectedVersion })
      setSnapshot((current) => current
        ? { ...current, memos: current.memos.map((memo) => memo.memo_id === updated.memo_id ? updated : memo) }
        : current)
    })
  }

  async function updateCodingPlan(action: CodingPlanReceiptAction, operation: () => Promise<AnalysisCodingPlan>) {
    await withScopedNotice(async () => {
      const updated = await operation()
      setSnapshot((current) => current
        ? { ...current, coding_plans: (current.coding_plans ?? []).map((plan) => plan.plan_id === updated.plan_id ? updated : plan) }
        : current)
      const receipt = codingPlanReceipt(action, updated)
      return receipt ? { kind: 'codingPlan', receipt } : null
    })
  }

  async function decidePlan(planId: string, body: DecideCodingPlanInput) {
    await updateCodingPlan('decision', () => decideCodingPlan(taskId, planId, body))
  }

  async function revokePlan(planId: string, body: RevokeCodingPlanInput) {
    await updateCodingPlan('revoke', () => revokeCodingPlan(taskId, planId, body))
    onChanged?.()
  }

  async function saveComparison(body: CreateCaseComparisonInput) {
    const created = await createCaseComparison(taskId, body)
    setSnapshot((current) => current
      ? { ...current, comparisons: [...current.comparisons, created] }
      : { task_id: taskId, annotations: [], codes: [], memos: [], comparisons: [created] })
    setNotice('案例比较已保存。')
    onChanged?.()
  }

  async function decideComparison(comparisonId: string, decision: ResearchAnalysisDecision, reason: string, expectedVersion: number) {
    await withReviewNotice({ kind: 'comparison', decision }, async () => {
      const updated = await decideCaseComparison(taskId, comparisonId, { decision, reason, expected_version: expectedVersion })
      setSnapshot((current) => current
        ? { ...current, comparisons: current.comparisons.map((item) => item.comparison_id === updated.comparison_id ? updated : item) }
        : current)
    })
  }

  async function configureCodebook(codeId: string, body: ConfigureCodebookEntryInput) {
    await refreshAfter(() => configureCodebookEntry(taskId, codeId, body),
      embedded ? codebookCopy.boundary.saved : { kind: 'codebookSave', operation: 'boundary' })
  }

  async function transitionCodebook(codeId: string, body: TransitionCodebookEntryInput) {
    await refreshAfter(() => transitionCodebookEntry(taskId, codeId, body),
      embedded ? codebookCopy.lifecycle.saved : { kind: 'codebookSave', operation: 'lifecycle' })
  }

  async function saveTheme(body: CreateAnalysisThemeInput) {
    await refreshAfter(() => createAnalysisTheme(taskId, body), '分析主题已保存。')
  }

  async function confirmTheme(themeId: string, reason: string, expectedVersion: number) {
    await refreshAfter(() => confirmAnalysisTheme(taskId, themeId, reason, expectedVersion), { kind: 'theme', decision: 'confirmed' })
  }

  async function attachMemo(body: CreateAnalysisMemoLinkInput) {
    await refreshAfter(() => attachAnalysisMemo(taskId, body), '备忘挂接已保存。')
  }

  async function saveCaseProfile(body: SaveAnalysisCaseProfileInput) {
    await refreshAfter(() => saveAnalysisCaseProfile(taskId, body), '个案档案已保存。')
  }

  async function saveMatrixCell(body: SaveCaseThemeMatrixCellInput) {
    await refreshAfter(() => saveCaseThemeMatrixCell(taskId, body), '比较矩阵单元已保存。')
  }

  async function saveMethod(body: SetQualitativeMethodInput) {
    await refreshAfter(() => setQualitativeMethod(taskId, body), '方法取向已保存。')
  }

  return (
    <section className={`qx-analysis${embedded ? ' is-embedded' : ''}`} role="region" aria-label={copy.panel.region}>
      {!embedded ? <header className="qx-analysis__head">
        <span className="qx-eyebrow">{copy.panel.eyebrow}</span>
        <h2>{copy.panel.heading}</h2>
        <p className="qx-analysis__summary">
          {snapshot
            ? copy.panel.summary(snapshot.annotations.length, snapshot.codes.length, snapshot.memos.length)
            : copy.panel.emptySummary}
        </p>
      </header> : null}

      {visibleNotice ? <p className="qx-message is-success" role="status">{visibleNotice}</p> : null}
      {visibleError ? <p className="qx-message is-error" role="alert"><WarningCircleIcon size={15} aria-hidden="true" />{visibleError}</p> : null}
      {cycleError ? <p className="qx-message is-error" role="alert"><WarningCircleIcon size={15} aria-hidden="true" />{cycleError}</p> : null}
      {cycleLoading && !cycle ? <BrandLoading compact message="正在整理证据缺口" /> : null}

      {loading && !snapshot ? (
        <BrandLoading compact message={copy.panel.loading} />
      ) : snapshot ? (
        <>
          {cycle?.gaps.length ? embedded ? <details className="coding-workspace__gaps"><summary>研究检查 · {cycle.gaps.length} 项待完善</summary><ResearchCyclePanel snapshot={cycle} /></details> : <ResearchCyclePanel snapshot={cycle} /> : null}
          <ResearchAnalysisWorkspace
            snapshot={snapshot}
            manualLocale={manualLocale}
            // 分析页是项目级的，没有「当前材料」这回事；传第一份材料只会凭空多出一个
            // 意义不明的筛选按钮。要按单份材料看，入口在材料阅读台那边。
            selectedMaterialId={null}
            materialNames={Object.fromEntries(materials.map((material) => [material.materialId, material.filename]))}
            onCreateCode={saveCode}
            onCreateMemo={saveMemo}
            onDecideCode={decideCode}
            onDecideMemo={decideMemo}
            onDecideCodingPlan={decidePlan}
            onRevokeCodingPlan={revokePlan}
            onCreateComparison={saveComparison}
            onDecideComparison={decideComparison}
            onConfigureCodebook={configureCodebook}
            onTransitionCodebook={transitionCodebook}
            onCreateTheme={saveTheme}
            onConfirmTheme={confirmTheme}
            onAttachMemo={attachMemo}
            onSaveCaseProfile={saveCaseProfile}
            onSaveMatrixCell={saveMatrixCell}
            onSetMethod={saveMethod}
          />
        </>
      ) : (
        <p className="research-analysis__empty">{copy.panel.unavailable}</p>
      )}
    </section>
  )
}

export type { ResearchAnalysisPanelProps }

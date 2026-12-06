import { workspaceControls } from '../../ui/workspaceControls'
import { BrandLoading } from '../../ui/BrandLoading'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import { MethodClientError, type MethodClientIssue } from './methodClientError'
import { getMethodPlanWorkspaceCopy, methodPlanChoices } from './methodPlanWorkspaceCopy'
import {
  confirmMethodPlan, createMethodPlan, getCurrentMethodPlan, listMethodPlanVersions,
  getMethodPlanPrerequisites,
  resolveMethodPlanReview, reviewMethodPlan, restoreMethodPlan, updateMethodPlan,
  type MethodKind, type MethodPlan,
} from './researchMethodApi'
import './research-method.css'

const REQUIRED_SECTIONS: Record<MethodKind, string[]> = {
  undecided: ['decision'],
  qualitative: ['design', 'research_object', 'sampling', 'material_acquisition', 'analysis', 'credibility', 'reflexivity', 'ethics'],
  quantitative: ['design', 'operationalization', 'variables_indicators', 'hypotheses', 'measurement', 'sampling', 'analysis_plan', 'conditions', 'limitations', 'ethics'],
  mixed: ['design', 'rationale', 'sequence', 'weight', 'integration', 'conflict_handling', 'common_conclusions', 'ethics'],
}

function methodError(cause: unknown, fallback: MethodClientIssue) {
  return cause instanceof Error ? cause : new MethodClientError(fallback)
}

export function MethodPlanWorkspace({ taskId }: { taskId: string }) {
  const copy = getMethodPlanWorkspaceCopy(useAppLocale().locale)
  const [plan, setPlan] = useState<MethodPlan | null>(null)
  const [versions, setVersions] = useState<MethodPlan[]>([])
  const [kind, setKind] = useState<MethodKind>('undecided')
  const [rationale, setRationale] = useState('')
  const [sections, setSections] = useState<MethodPlan['sections']>([])
  const [error, setError] = useState<Error | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [reviewNote, setReviewNote] = useState('')
  const [reviewBlocking, setReviewBlocking] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const current = await getCurrentMethodPlan(taskId)
      setPlan(current)
      if (current) {
        setKind(current.method_kind)
        setRationale(current.rationale)
        setSections(current.sections)
        setVersions(await listMethodPlanVersions(current.plan_id))
      } else {
        setVersions([])
      }
    } catch (cause) {
      setError(methodError(cause, 'loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [taskId])

  useEffect(() => { void load() }, [load])

  async function create() {
    setBusy(true)
    setError(null)
    try {
      const prerequisites = await getMethodPlanPrerequisites(taskId)
      const created = await createMethodPlan(taskId, {
        framework_id: prerequisites.frameworkId,
        theory_plan_id: prerequisites.theoryPlanId,
        method_kind: kind,
      })
      setPlan(created)
      setKind(created.method_kind)
      setRationale(created.rationale)
      setSections(created.sections)
      setVersions([created])
    } catch (cause) {
      setError(methodError(cause, 'createFailed'))
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (!plan) return
    setBusy(true)
    setError(null)
    try {
      const updated = await updateMethodPlan(plan.plan_id, {
        expected_version: plan.version,
        method_kind: kind,
        rationale,
        change_summary: '用户编辑方法计划',
        sections,
      })
      setPlan(updated)
      setKind(updated.method_kind)
      setRationale(updated.rationale)
      setSections(updated.sections)
      setVersions((items) => [updated, ...items.filter((item) => item.version !== updated.version)])
    } catch (cause) {
      setError(methodError(cause, 'saveFailed'))
    } finally {
      setBusy(false)
    }
  }

  async function act(action: () => Promise<MethodPlan>) {
    setBusy(true)
    setError(null)
    try {
      const updated = await action()
      setPlan(updated)
      setSections(updated.sections)
      setKind(updated.method_kind)
      setRationale(updated.rationale)
      setVersions((items) => [updated, ...items.filter((item) => item.version !== updated.version)])
    } catch (cause) {
      setError(methodError(cause, 'actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  const userDecisionCount = useMemo(
    () => sections.filter((section) => section.source === 'user').length,
    [sections],
  )
  const pendingReviewCount = plan?.reviews.filter((review) => review.blocking && !review.resolved_at).length ?? 0
  const missingDecisionCount = REQUIRED_SECTIONS[kind].filter((key) => {
    const section = sections.find((item) => item.key === key)
    return !section || section.source !== 'user'
  }).length
  const canConfirm = Boolean(plan && plan.status !== 'confirmed' && plan.status !== 'stale' && missingDecisionCount === 0 && pendingReviewCount === 0)

  const errorText = error instanceof MethodClientError ? copy.errors[error.issue] : error?.message ?? null

  if (loading) {
    return (
      <section className="research-method" aria-label={copy.region}>
        <BrandLoading message={copy.loading} />
      </section>
    )
  }

  if (!plan && errorText) {
    return (
      <section className="research-method" aria-label={copy.region}>
        <p className={'research-method__error ' + workspaceControls.dangerNoticeQuiet} role="alert">{errorText}</p>
        <button className={workspaceControls.action} type="button" onClick={() => void load()}>{copy.reload}</button>
      </section>
    )
  }

  if (!plan) {
    return (
      <section className="research-method" aria-label={copy.region}>
        <header className="research-method__intro">
          <p className="research-method__eyebrow">{copy.introTag}</p>
          <h1>{copy.title}</h1>
          <p>{copy.intro}</p>
        </header>
        <div className={'research-method__create-card ' + workspaceControls.panelSurface}>
          <label>
            {copy.newSelect}
            <select className={workspaceControls.strongNativeField} value={kind} disabled={busy} onChange={(event) => setKind(event.target.value as MethodKind)}>
              {methodPlanChoices.map((value) => <option key={value} value={value}>{copy.labels[value]}</option>)}
            </select>
          </label>
          <p>{copy.descriptions[kind]}</p>
          <button className={workspaceControls.primaryAction} type="button" disabled={busy} onClick={() => void create()}>
            {copy.create}
          </button>
        </div>
        {errorText ? <p className={'research-method__error ' + workspaceControls.dangerNoticeQuiet} role="alert">{errorText}</p> : null}
      </section>
    )
  }

  const isLocked = plan.status === 'confirmed' || plan.status === 'stale' || busy
  const decisionSourceLabel = plan.decision_source === 'user_decision' ? copy.source.user : copy.source.system
  return (
    <section className="research-method" aria-label={copy.region}>
      <header className="research-method__header">
        <div className="research-method__intro">
          <p className="research-method__eyebrow">{copy.introTag}</p>
          <h1>{copy.title}</h1>
          <p>{plan.research_question}</p>
        </div>
        <div className={`research-method__status research-method__status--${plan.status}`}>
          <span>{copy.version(plan.version)}</span>
          <strong>{copy.status[plan.status]}</strong>
          <small>{decisionSourceLabel}</small>
        </div>
      </header>

      {plan.status === 'stale' ? (
        <section className={'research-method__stale-banner ' + workspaceControls.notice} role="status">
          <div><strong>{copy.stale.title}</strong><p>{plan.stale_reason || copy.stale.description}</p></div>
          <button className={workspaceControls.primaryAction} type="button" disabled={busy} onClick={() => void create()}>{copy.stale.rebuild}</button>
        </section>
      ) : null}

      <div className="research-method__layout">
        <main className="research-method__main">
          <section className={'research-method__card ' + workspaceControls.panelSurface} aria-labelledby="research-method-choice">
            <div className="research-method__card-heading">
              <div><p className="research-method__eyebrow">{copy.choice.eyebrow}</p><h2 id="research-method-choice">{copy.choice.title}</h2></div>
              <span className="research-method__source-chip">{decisionSourceLabel}</span>
            </div>
            <label>
              {copy.choice.select}
              <select className={workspaceControls.strongNativeField} value={kind} disabled={isLocked} onChange={(event) => setKind(event.target.value as MethodKind)}>
                {methodPlanChoices.map((value) => <option key={value} value={value}>{copy.labels[value]}</option>)}
              </select>
            </label>
            <p className="research-method__hint">{copy.descriptions[kind]}</p>
            <label>
              {copy.choice.rationale}
              <textarea className={workspaceControls.strongNativeField} value={rationale} disabled={isLocked} onChange={(event) => setRationale(event.target.value)} />
            </label>
          </section>

          <section className={'research-method__card ' + workspaceControls.panelSurface} aria-labelledby="research-method-sections">
            <div className="research-method__card-heading">
              <div><p className="research-method__eyebrow">{copy.sections.eyebrow}</p><h2 id="research-method-sections">{copy.sections.title}</h2></div>
              <span className="research-method__progress">{copy.sections.progress(userDecisionCount, sections.length)}</span>
            </div>
            <p className="research-method__hint">{copy.sections.hint}</p>
            <fieldset disabled={isLocked} className="research-method__sections">
              <legend className="sr-only">{copy.sections.legend}</legend>
              {sections.map((section, index) => (
                <label className="research-method__section" key={section.key}>
                  <span className="research-method__section-title">
                    <span>{section.title}</span>
                    <small className={section.source === 'user' ? 'is-user' : 'is-system'}>
                      {section.source === 'user' ? copy.source.user : copy.source.system}
                    </small>
                  </span>
                  <textarea
                    className={workspaceControls.strongNativeField}
                    aria-label={section.title}
                    value={section.content}
                    onChange={(event) => setSections((items) => items.map((item, itemIndex) => itemIndex === index
                      ? { ...item, content: event.target.value, source: 'user' }
                      : item))}
                  />
                </label>
              ))}
            </fieldset>
            <div className="research-method__actions">
              <button className={workspaceControls.primaryAction} type="button" disabled={isLocked} onClick={() => void save()}>{copy.sections.save}</button>
              <button className={workspaceControls.action} type="button" disabled={!canConfirm || busy} onClick={() => void act(() => confirmMethodPlan(plan.plan_id, { expected_version: plan.version, reason: '用户确认方法计划' }))}>{copy.sections.confirm}</button>
            </div>
          </section>

          <section className={'research-method__card ' + workspaceControls.panelSurface} aria-labelledby="research-method-context">
            <div className="research-method__card-heading"><div><p className="research-method__eyebrow">{copy.context.eyebrow}</p><h2 id="research-method-context">{copy.context.title}</h2></div></div>
            <dl className="research-method__context">
              <div><dt>{copy.context.theorySummary}</dt><dd>{plan.theory_summary}</dd></div>
              <div><dt>{copy.context.theoryConcepts}</dt><dd>{plan.theory_concepts.join('；') || copy.context.notListed}</dd></div>
              <div><dt>{copy.context.evidence}</dt><dd>{plan.evidence_ref_ids.join('、') || copy.context.notListed}</dd></div>
              <div><dt>{copy.context.materials}</dt><dd>{plan.material_constraints.join('；') || copy.context.notRecorded}</dd></div>
              <div><dt>{copy.context.ethics}</dt><dd>{plan.ethical_constraints.join('；') || copy.context.notRecorded}</dd></div>
              <div><dt>{copy.context.release}</dt><dd>{plan.knowledge_release_id || copy.context.notRecorded}</dd></div>
            </dl>
            {plan.shared_context?.length ? (
              <div className="research-method__shared-context" aria-label={copy.context.pinned}>
                <h3>{copy.context.pinned}</h3>
                {plan.shared_context.map((item) => (
                  <article key={item.key}>
                    <strong>{item.title}</strong>
                    <p>{item.content}</p>
                    {item.evidence_refs.length ? (
                      <small>{copy.context.evidenceLocation(item.evidence_refs.map((ref) => ref.evidence_ref_id).join('、'))}</small>
                    ) : null}
                  </article>
                ))}
              </div>
            ) : null}
          </section>
        </main>

        <aside className="research-method__aside">
          <section className={'research-method__card research-method__readiness ' + workspaceControls.panelSurface} aria-labelledby="research-method-readiness">
            <p className="research-method__eyebrow">{copy.readiness.eyebrow}</p>
            <h2 id="research-method-readiness">{copy.readiness.title}</h2>
            <ul>
              <li className={missingDecisionCount === 0 ? 'is-ready' : ''}>{missingDecisionCount === 0 ? copy.readiness.decisionsComplete : copy.readiness.missingDecisions(missingDecisionCount)}</li>
              <li className={pendingReviewCount === 0 ? 'is-ready' : ''}>{pendingReviewCount === 0 ? copy.readiness.noBlockingReviews : copy.readiness.pendingBlockingReviews(pendingReviewCount)}</li>
              <li className={plan.status === 'stale' ? 'is-warning' : 'is-ready'}>{plan.status === 'stale' ? (plan.stale_reason || copy.readiness.stale) : copy.readiness.pinned}</li>
            </ul>
          </section>

          <section className={'research-method__card ' + workspaceControls.panelSurface} aria-labelledby="research-method-reviews">
            <div className="research-method__card-heading"><div><p className="research-method__eyebrow">{copy.reviews.eyebrow}</p><h2 id="research-method-reviews">{copy.reviews.title}</h2></div></div>
            <label>
              {copy.reviews.note}
              <textarea className={workspaceControls.strongNativeField} value={reviewNote} disabled={isLocked} onChange={(event) => setReviewNote(event.target.value)} />
            </label>
            <label className="research-method__review-blocking">
              <input type="checkbox" checked={reviewBlocking} disabled={isLocked} onChange={(event) => setReviewBlocking(event.target.checked)} />
              {copy.reviews.blocking}
            </label>
            <button
              className={workspaceControls.action}
              type="button"
              disabled={isLocked || reviewNote.trim().length === 0}
              onClick={() => void act(async () => {
                const updated = await reviewMethodPlan(plan.plan_id, {
                  expected_version: plan.version,
                  note: reviewNote.trim(),
                  blocking: reviewBlocking,
                })
                setReviewNote('')
                setReviewBlocking(false)
                return updated
              })}
            >{copy.reviews.submit}</button>
            {plan.reviews.length === 0 ? <p className="research-method__muted">{copy.reviews.empty}</p> : plan.reviews.map((review) => (
              <article className="research-method__review" key={review.review_id}>
                <strong>{review.blocking ? copy.reviews.blockingReview : copy.reviews.suggestion}</strong>
                <p>{review.note}</p>
                {review.resolved_at
                  ? <small>{copy.reviews.resolved}</small>
                  : <button className={workspaceControls.action} type="button" disabled={busy || plan.status === 'stale'} onClick={() => void act(() => resolveMethodPlanReview(plan.plan_id, review.review_id, { expected_version: plan.version, reason: '已处理审校意见' }))}>{copy.reviews.resolve}</button>}
              </article>
            ))}
          </section>

          <section className={'research-method__card ' + workspaceControls.panelSurface} aria-labelledby="research-method-history">
            <div className="research-method__card-heading"><div><p className="research-method__eyebrow">{copy.history.eyebrow}</p><h2 id="research-method-history">{copy.history.title}</h2></div></div>
            <ol className="research-method__history">
              {versions.map((item) => (
                <li key={`${item.plan_id}-${item.version}`}>
                  <div><strong>v{item.version}</strong><span>{item.change_summary}</span><small>{item.actor === 'user' ? copy.source.user : copy.history.system}</small></div>
                  {item.version !== plan.version ? <button className={workspaceControls.action} type="button" disabled={busy || plan.status === 'stale'} onClick={() => void act(() => restoreMethodPlan(plan.plan_id, { source_version: item.version, expected_version: plan.version, reason: `恢复版本 ${item.version}` }))}>{copy.history.restore}</button> : null}
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
      {errorText ? <p className={'research-method__error ' + workspaceControls.dangerNoticeQuiet} role="alert">{errorText}</p> : null}
    </section>
  )
}

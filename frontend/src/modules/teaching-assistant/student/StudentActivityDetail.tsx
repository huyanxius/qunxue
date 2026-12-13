import { learningControls } from '../../../ui/learningControls'
import { BrandLoading } from '../../../ui/BrandLoading'
import { useAppLocale } from '../../../i18n/appLocale'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DocumentSourceSegment, DocumentSourceView, DocumentWorkspace, DocumentWorkspaceToolbar, type ResearchMaterialSegment } from '../../research-materials'
import type { StudentHistoryRecord } from '../studentHistoryModels'
import { studentLearningCopy } from '../studentLearningCopy'
import { getTeachingSource, type getTeachingActivity } from '../teachingApi'
import '../../research-materials/research-materials.css'

type Activity = Awaited<ReturnType<typeof getTeachingActivity>>
type Result = NonNullable<Activity['result']>
type Citation = NonNullable<Result['citations']>[number]
type Source = Awaited<ReturnType<typeof getTeachingSource>>
type SourceError = { detail: string } | { key: 'missingCitation' | 'readFailed' }
export function StudentActivityDetail({ activity, records, busy, onSave, onRun, onShare, onRevision, onOpen, onDirty }: {
  activity: Activity; records: StudentHistoryRecord[]; busy: boolean
  onSave: (input: Activity['input'], run: boolean) => void; onRun: () => void; onShare: (value: boolean) => void
  onRevision: () => void; onOpen: (id: string) => void; onDirty: (dirty: boolean) => void
}) {
  const copy = studentLearningCopy[useAppLocale().locale]
  const [input, setInput] = useState(activity.input)
  const inputSignature = JSON.stringify(activity.input)
  useEffect(() => { setInput(JSON.parse(inputSignature) as Activity['input']) }, [inputSignature])
  const [source, setSource] = useState<Source | null>(null)
  const [citation, setCitation] = useState<Citation | null>(null)
  const [sourceError, setSourceError] = useState<SourceError | null>(null)
  const [reading, setReading] = useState(false)
  const sourceRequest = useRef<AbortController | null>(null)
  const cancelSourceRead = useCallback(() => {
    const previous = sourceRequest.current
    sourceRequest.current = null
    previous?.abort()
  }, [])
  // The detail is keyed by activity; leaving it must also cancel the transport
  // before it can interpret a delayed response as rejection of the next session.
  useLayoutEffect(() => cancelSourceRead, [cancelSourceRead])
  const assignment = activity.kind === 'assignment_review'
  const result = assignment && activity.state !== 'published' ? null : activity.result
  const running = activity.state === 'running'
  const disabled = busy || running
  function change(patch: Partial<Activity['input']>) { setInput((value) => ({ ...value, ...patch })); onDirty(true) }
  async function readSource(value: Citation | null) {
    cancelSourceRead()
    const request = new AbortController()
    sourceRequest.current = request
    setCitation(value); setReading(true); setSourceError(null); setSource(null)
    try {
      const loaded = await getTeachingSource(activity.id, request.signal)
      if (request !== sourceRequest.current) return
      if (value && !loaded.items.some((item) => (!value.material_id || item.material_id === value.material_id) && (!value.document_id || item.document_id === value.document_id) && item.segments.some((segment) => segment.segment_id === value.segment_id))) {
        setSourceError({ key: 'missingCitation' })
        return
      }
      setSource(loaded)
    } catch (e) { if (request === sourceRequest.current) setSourceError(e instanceof Error ? { detail: e.message } : { key: 'readFailed' }) }
    finally {
      if (request === sourceRequest.current) {
        sourceRequest.current = null
        setReading(false)
      }
    }
  }
  function citationButton(value: Citation, index: number) {
    return <button type="button" className="qx-button" key={`${value.segment_id}:${index}`} disabled={reading} onClick={() => void readSource(value)}>{copy.source.readCitation(value.title || copy.source.unnamedCitation(index + 1))}</button>
  }
  const sourceErrorMessage = sourceError && ('detail' in sourceError ? sourceError.detail : copy.source[sourceError.key])
  const questions = result?.diagnostic_questions ?? []
  const answersComplete = questions.length > 0 && questions.every((q) => input.diagnostic_answers?.find((a) => a.question_id === q.id)?.answer.trim())
  const prior = records.find((record) => record.id === activity.source_activity_id)
  const revisions = records.filter((record) => record.sourceActivityId === activity.id)
  const sourceItems = source?.items.filter((item) => !citation || ((!citation.material_id || item.material_id === citation.material_id) && (!citation.document_id || item.document_id === citation.document_id))) ?? []
  return <article className="student-learning__result">
    <h3>{activity.input.title || activity.input.objectives || copy.history.unnamed}</h3>
    {activity.input.difficulties ? <p>{copy.activity.originalDifficulty(activity.input.difficulties)}</p> : null}
    {running ? <BrandLoading compact message={copy.activity.running} /> : null}
    {activity.state === 'failed' ? <p role="alert" className="qx-message is-error">{activity.error_message || copy.activity.failed}</p> : null}
    {assignment ? <>
      <p>{activity.shared_with_teacher ? copy.activity.assignmentShared : copy.activity.assignmentNotShared}</p>
      {activity.input.requirements ? <><h4>{copy.form.requirements}</h4><p>{activity.input.requirements}</p></> : null}
      {activity.input.submission_text ? <><h4>{copy.activity.submittedContent}</h4><p>{activity.input.submission_text}</p></> : null}
      {!result ? <p>{copy.activity.pendingFeedback}</p> : <><h4>{copy.activity.publishedFeedback}</h4><p>{result.teacher_feedback || copy.activity.noWrittenFeedback}</p>
        {result.teacher_scores?.length ? <table aria-label={copy.activity.scores}><thead><tr><th>{copy.activity.scoreCriterion}</th><th>{copy.activity.teacherScore}</th><th>{copy.activity.scoreEvidence}</th></tr></thead><tbody>{result.teacher_scores.map((score) => <tr key={score.dimension_id}><td>{activity.input.rubric?.find((dimension) => dimension.id === score.dimension_id)?.title ?? score.dimension_id}</td><td>{score.score === null ? copy.activity.scoreDeferred : score.score}</td><td>{score.rationale}{score.citations?.map(citationButton)}</td></tr>)}</tbody></table> : null}
        {result.citations?.map(citationButton)}<div className={learningControls.actions}><button type="button" className="qx-button" disabled={busy} onClick={onRevision}>{copy.form.submitRevision}</button></div>
      </>}
      {prior ? <button type="button" className="qx-button" disabled={busy} onClick={() => onOpen(prior.id)}>{copy.activity.previousAssignment}</button> : null}
      {revisions.map((revision) => <button type="button" className="qx-button" disabled={busy} key={revision.id} onClick={() => onOpen(revision.id)}>{copy.activity.nextAssignment(revision.title || revision.id)}</button>)}
    </> : <>
      <label className="student-materials__item"><input type="checkbox" checked={activity.shared_with_teacher} disabled={disabled} onChange={(e) => onShare(e.target.checked)} />{copy.activity.shareLearning}</label>
      <p className={learningControls.hint}>{copy.activity.privateContext}</p>
      {!result && !running ? <form className={learningControls.form} onSubmit={(e) => { e.preventDefault(); if (input.objectives?.trim()) onSave(input, true) }}>
        <label>{copy.form.objectives}<textarea className={learningControls.field} value={input.objectives ?? ''} required disabled={disabled} onChange={(e) => change({ objectives: e.target.value })} /></label>
        <label>{copy.form.difficulties}<textarea className={learningControls.field} value={input.difficulties ?? ''} disabled={disabled} onChange={(e) => change({ difficulties: e.target.value })} /></label>
        <div className={learningControls.actions}><button className="research-hub__new" disabled={disabled || !input.objectives?.trim()} type="submit">{copy.form.generate}</button><button className="qx-button" disabled={disabled || !input.objectives?.trim()} type="button" onClick={() => onSave(input, false)}>{copy.form.saveDraft}</button></div>
      </form> : null}
      {result ? <>
        {questions.length ? <section aria-label={copy.activity.diagnostic}><h4>{copy.activity.diagnostic}</h4>{result.stage === 'diagnostic' ? <form className={learningControls.form} onSubmit={(e) => { e.preventDefault(); if (answersComplete) onSave(input, true) }}>{questions.map((question) => <label key={question.id}>{question.prompt}<textarea className={learningControls.field} disabled={disabled} required value={input.diagnostic_answers?.find((answer) => answer.question_id === question.id)?.answer ?? ''} onChange={(e) => change({ diagnostic_answers: questions.map((q) => ({ question_id: q.id, answer: q.id === question.id ? e.target.value : input.diagnostic_answers?.find((answer) => answer.question_id === q.id)?.answer ?? '' })) })} /></label>)}<div className={learningControls.actions}><button className="research-hub__new" disabled={disabled || !answersComplete} type="submit">{copy.activity.submitAnswers}</button><button className="qx-button" disabled={disabled} type="button" onClick={() => onSave(input, false)}>{copy.activity.saveAnswers}</button></div></form> : questions.map((question) => <div key={question.id}><strong>{question.prompt}</strong><p>{activity.input.diagnostic_answers?.find((answer) => answer.question_id === question.id)?.answer || copy.activity.unanswered}</p></div>)}</section> : null}
        {result.stage !== 'diagnostic' ? <>
          <h4>{copy.activity.identifiedDifficulties}</h4>{result.difficulties?.length ? result.difficulties.map((difficulty, index) => <div key={index}><p>{difficulty.description}</p><blockquote>{difficulty.evidence}</blockquote></div>) : <p>{copy.activity.noIdentifiedDifficulties}</p>}
          <h4>{copy.activity.recommendations}</h4>{(result.recommendations?.length ?? 0) < 3 ? <p className={learningControls.hint}>{copy.activity.recommendationsCount(result.recommendations?.length ?? 0)}</p> : null}
          {result.recommendations?.map((item, index) => <article key={index}><strong>{item.title}</strong><p>{item.reason}</p>{citationButton(item.source, index)}</article>)}
          {result.practice ? <section aria-label={copy.activity.practice}><h4>{copy.activity.practice}</h4><p>{result.practice.prompt}</p>{result.stage === 'practice' ? <form className={learningControls.form} onSubmit={(e) => { e.preventDefault(); if (input.practice_answer?.trim()) onSave(input, true) }}><label>{copy.activity.practiceAnswer}<textarea className={learningControls.field} rows={5} required disabled={disabled} value={input.practice_answer ?? ''} onChange={(e) => change({ practice_answer: e.target.value })} /></label><div className={learningControls.actions}><button className="research-hub__new" type="submit" disabled={disabled || !input.practice_answer?.trim()}>{copy.activity.submitPractice}</button><button className="qx-button" type="button" disabled={disabled} onClick={() => onSave(input, false)}>{copy.activity.saveAnswers}</button></div></form> : <><h4>{copy.activity.myPracticeAnswer}</h4><p>{activity.input.practice_answer || copy.activity.unanswered}</p></>}</section> : null}
          {result.stage === 'feedback' || result.stage === 'complete' ? <section aria-label={copy.activity.practiceFeedback}><h4>{copy.activity.feedback}</h4><p>{result.feedback}</p><h4>{copy.activity.nextSteps}</h4><ul>{result.next_steps?.map((step, index) => <li key={index}>{step}</li>)}</ul></section> : null}
        </> : <p className={learningControls.hint}>{copy.activity.answerFirst}</p>}
        {result.citations?.length ? <div className={learningControls.actions}>{result.citations.map(citationButton)}</div> : null}
      </> : null}
      {activity.state === 'failed' ? <button type="button" className="qx-button" disabled={disabled} onClick={onRun}>{copy.activity.retry}</button> : null}
    </>}
    <div className={learningControls.actions}><button type="button" className="qx-button" disabled={reading} onClick={() => void readSource(null)}>{copy.source.read}</button></div>
    {reading ? <BrandLoading compact message={copy.source.reading} /> : null}
    {sourceErrorMessage ? <p className="qx-message is-error" role="alert">{sourceErrorMessage}</p> : null}
    {source ? <DocumentWorkspace workspace={false}><DocumentWorkspaceToolbar workspace={false}><strong>{citation?.title || copy.source.name}</strong><button type="button" className="qx-button" onClick={() => { cancelSourceRead(); setSource(null) }}>{copy.source.close}</button></DocumentWorkspaceToolbar><DocumentSourceView railLabel="" empty={!sourceItems.some((item) => item.segments.length)} onPageChange={() => undefined}>
      {sourceItems.map((item, itemIndex) => <section key={itemIndex}><h4>{item.title}</h4>{item.segments.map((segment, index) => {
        const normalized: ResearchMaterialSegment = { segmentId: segment.segment_id, materialId: item.material_id || item.document_id || '', parseId: '', ordinal: index, kind: 'paragraph', text: segment.text, locator: { page: null, headingPath: [], paragraph: null, lineStart: null, lineEnd: null, charStart: null, charEnd: null } }
        return <DocumentSourceSegment key={segment.segment_id} segment={normalized} selected={citation?.segment_id === segment.segment_id} line={String(index + 1)} register={(_id, node) => { if (node && citation?.segment_id === segment.segment_id) node.scrollIntoView?.({ block: 'nearest' }) }} onSelect={() => setCitation({ material_id: item.material_id, document_id: item.document_id, segment_id: segment.segment_id, title: item.title, quote: segment.text })}>{segment.text}</DocumentSourceSegment>
      })}</section>)}
    </DocumentSourceView></DocumentWorkspace> : null}
  </article>
}

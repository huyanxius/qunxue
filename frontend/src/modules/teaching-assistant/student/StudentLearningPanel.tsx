import { learningControls } from '../../../ui/learningControls'
import { BrandLoading } from '../../../ui/BrandLoading'
import lessonArtwork from '../../../assets/classroom/humanist-seminar.webp'
import assignmentArtwork from '../../../assets/classroom/civic-observation.webp'
import { BookOpenIcon, ClipboardTextIcon, ArrowUpRightIcon, ClockIcon, LockSimpleIcon, CheckCircleIcon, FilesIcon } from '@phosphor-icons/react'
import { isCancelledError, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAppLocale } from '../../../i18n/appLocale'
import { usePrivateQueryKey } from '../../../query/privateQueryKey'
import type { SharedCourse } from '../../shared-knowledge'
import { isSubmittedAssignment, studentHistoryStateLabel, toStudentHistoryRecord, type StudentHistoryRecord } from '../studentHistoryModels'
import { studentLearningCopy, type StudentLearningCopy } from '../studentLearningCopy'
import { createTeachingActivity, getTeachingActivity, listStudentActivityHistory, runTeachingActivity, updateTeachingActivity } from '../teachingApi'
import { StudentMaterials } from './StudentMaterials'
import { StudentActivityDetail } from './StudentActivityDetail'
import './student-learning.css'
import '../classroom-workspace.css'

type Activity = Awaited<ReturnType<typeof getTeachingActivity>>
type Input = Activity['input']
const emptyRecords: StudentHistoryRecord[] = []
type PanelProps = { course: SharedCourse; onDirtyChange?: (dirty: boolean) => void }
type HistoryKey = ReturnType<typeof usePrivateQueryKey>

export function StudentLearningPanel({ course, onDirtyChange }: PanelProps) {
  const copy = studentLearningCopy[useAppLocale().locale]
  const historyKey = usePrivateQueryKey('teaching', 'student', course.id, 'activity-history')
  const [, userId, sessionId] = historyKey
  if (course.access !== 'reader') return <p className={learningControls.hint}>{copy.unavailable}</p>
  if (!userId || !sessionId) return null
  return <StudentWorkspace key={JSON.stringify(historyKey)} course={course} onDirtyChange={onDirtyChange} historyKey={historyKey} copy={copy} />
}

function StudentWorkspace({ course, onDirtyChange, historyKey: initialHistoryKey, copy }: PanelProps & { historyKey: HistoryKey; copy: StudentLearningCopy }) {
  // This workspace is keyed by the owner, session, role and course above.
  const [historyKey] = useState(initialHistoryKey)
  const activeRead = useRef<Map<string, StudentHistoryRecord> | null>(null)
  const queryClient = useQueryClient()
  const history = useQuery({
    queryKey: historyKey,
    queryFn: async ({ signal }) => {
      const accepted = new Map<string, StudentHistoryRecord>()
      activeRead.current = accepted
      try {
        const list = await listStudentActivityHistory(course.id, signal)
        signal.throwIfAborted()
        return [...Array.from(accepted.values()).reverse(), ...list.filter((record) => !accepted.has(record.id))]
      } finally {
        if (activeRead.current === accepted) activeRead.current = null
      }
    },
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // A fresh list owns its record objects. Publishing one poll keeps its sibling objects intact.
    structuralSharing: false,
  })
  const records = history.data ?? emptyRecords
  const [selected, setSelected] = useState<Activity | null>(null)
  const [kind, setKind] = useState<'learning_check' | 'assignment_review'>('learning_check')
  const [input, setInput] = useState<Input>({ objectives: '', difficulties: '', title: '', requirements: '', submission_text: '', material_ids: [], course_document_ids: [] })
  const [sourceId, setSourceId] = useState<string | null>(null)
  const [share, setShare] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const loading = history.isFetching
  const [error, setError] = useState<string | null>('')
  const [pollingError, setPollingError] = useState<string | null>('')
  const failedDetailReads = useRef(new Map<string, number>())
  const [dismissedHistoryError, setDismissedHistoryError] = useState<Error | null>(null)
  const [dirty, setDirty] = useState(false)
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false) }, [dirty, onDirtyChange])
  const visibleError = (error ?? copy.workspace.actionFailed) || (pollingError ?? copy.workspace.refreshFailed)
    || (history.error !== dismissedHistoryError ? history.error?.message : '')
  const lock = useRef(false)
  const mounted = useRef(true)
  const requestKeys = useRef(new Map<string, string>())
  const selectedId = useRef<string | null>(null)
  const explicitRead = useRef<QueryKey | null>(null)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      const queryKey = explicitRead.current
      explicitRead.current = null
      if (queryKey) {
        const filters = { queryKey, exact: true }
        void queryClient.cancelQueries(filters)
        queryClient.removeQueries(filters)
      }
    }
  }, [queryClient])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  function accept(record: Activity, wrote = false) {
    if (!mounted.current || !queryClient.getQueryState(historyKey)) return
    failedDetailReads.current.delete(record.id)
    selectedId.current = record.id; setSelected(record)
    const entry = toStudentHistoryRecord(record)
    if (!entry) return
    // Merge a record accepted while the history loads instead of dropping either result.
    activeRead.current?.delete(entry.id)
    activeRead.current?.set(entry.id, entry)
    queryClient.setQueryData<StudentHistoryRecord[]>(historyKey, (current = emptyRecords) => [entry, ...current.filter((a) => a.id !== entry.id)])
    if (wrote) void queryClient.invalidateQueries({ queryKey: historyKey, exact: true, refetchType: 'none' })
  }
  // A failed response keeps the same key for the same payload, including creates.
  async function write<T>(operation: string, body: unknown, work: (key: string) => Promise<T>) {
    const signature = JSON.stringify([operation, body])
    const key = requestKeys.current.get(signature) ?? crypto.randomUUID()
    requestKeys.current.set(signature, key)
    const result = await work(key)
    requestKeys.current.delete(signature)
    return result
  }
  function clearError() { setError(''); setPollingError(''); setDismissedHistoryError(history.error) }
  async function action(work: () => Promise<void>) {
    if (lock.current) return
    lock.current = true; setBusy(true); clearError()
    try { await work() } catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : null) }
    finally { lock.current = false; if (mounted.current) setBusy(false) }
  }
  // The account can cancel private reads before this workspace commits its unmount.
  async function readActivity(id: string) {
    if (!mounted.current || !queryClient.getQueryState(historyKey)) return
    const queryKey = [...historyKey.slice(0, -1), 'explicit-detail', id] as const
    explicitRead.current = queryKey
    let activity: Activity | undefined
    try {
      await queryClient.fetchQuery({
        queryKey,
        queryFn: async ({ signal }) => {
          activity = await getTeachingActivity(id, signal)
          return null // The full detail stays in this action, not the query cache.
        },
        retry: false,
        staleTime: 0,
        gcTime: 0,
        networkMode: 'always',
      })
      return activity
    } catch (cause) {
      if (!isCancelledError(cause)) throw cause
    } finally {
      if (explicitRead.current === queryKey) {
        explicitRead.current = null
        queryClient.removeQueries({ queryKey, exact: true })
      }
    }
  }
  function openActivity(id: string) {
    if (!leave()) return
    void action(async () => {
      const activity = await readActivity(id)
      if (!activity) return
      accept(activity)
      setDirty(false)
    })
  }
  async function refreshRecords() {
    if (selected) {
      const activity = await readActivity(selected.id)
      if (!activity) return
      accept(activity)
    }
    failedDetailReads.current.clear()
    if (mounted.current && queryClient.getQueryState(historyKey)) void history.refetch()
  }
  const syncProgress = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (busy) return
    const failures = failedDetailReads.current
    const leases = new Map<StudentHistoryRecord, AbortController>()
    const currentRows = () => queryClient.getQueryData<StudentHistoryRecord[]>(historyKey) ?? emptyRecords
    const pendingRows = () => currentRows().filter((row) => row.state === 'running' || (row.kind === 'assignment_review' && row.state !== 'published'))
    const canPoll = (row: StudentHistoryRecord) => (failures.get(row.id) ?? 0) < 2
    let stopped = false
    let polling = false
    let timer: number | undefined
    const isCurrent = () => !stopped && mounted.current && !lock.current

    function reconcile(recordsChanged = false) {
      if (!isCurrent()) return
      const pending = pendingRows()
      for (const [row, lease] of leases) {
        if (!pending.includes(row)) {
          leases.delete(row)
          lease.abort()
        }
      }
      for (const id of failures.keys()) {
        if (!pending.some((row) => row.id === id)) failures.delete(id)
      }
      if (!failures.size) setPollingError('')
      if (polling) return // Publishing a sibling must not start or cancel another round.
      if (!pending.some(canPoll) || recordsChanged) {
        window.clearTimeout(timer)
        timer = undefined
      }
      if (timer === undefined && pending.some(canPoll)) timer = window.setTimeout(() => { void poll() }, 2500)
    }

    async function pollRecord(row: StudentHistoryRecord) {
      const lease = new AbortController()
      leases.set(row, lease)
      const ownsRow = () => isCurrent() && leases.get(row) === lease && currentRows().includes(row)
      try {
        const activity = await getTeachingActivity(row.id, lease.signal)
        if (!ownsRow() || activity.id !== row.id) return
        failures.delete(row.id)
        if (!failures.size) setPollingError('')
        const summary = toStudentHistoryRecord(activity)
        if (summary) queryClient.setQueryData<StudentHistoryRecord[]>(historyKey, (current) => current?.map((entry) => entry === row ? summary : entry))
        if (selectedId.current === row.id) setSelected(activity)
      } catch (cause) {
        if (!ownsRow()) return
        failures.set(row.id, (failures.get(row.id) ?? 0) + 1)
        setPollingError(cause instanceof Error ? cause.message : null)
      } finally {
        leases.delete(row)
      }
    }

    async function poll() {
      timer = undefined
      if (!isCurrent()) return
      polling = true
      // Preserve round cadence and no overlap; only scheduling waits for the slowest row.
      await Promise.all(pendingRows().filter(canPoll).map(pollRecord))
      polling = false
      reconcile()
    }

    syncProgress.current = () => reconcile(true)
    reconcile()
    return () => {
      stopped = true
      syncProgress.current = null
      window.clearTimeout(timer)
      for (const lease of leases.values()) lease.abort()
      leases.clear()
    }
  }, [busy, historyKey, queryClient])
  useEffect(() => { syncProgress.current?.() }, [records])
  function leave() { return !dirty || window.confirm(copy.workspace.confirmDiscard) }
  function fresh(nextKind: typeof kind, source: Activity | null = null) {
    if (!leave()) return
    setKind(nextKind); setSelected(null); selectedId.current = null; setSourceId(source?.id ?? null); setShare(false); clearError(); setDirty(false)
    setInput({ objectives: '', difficulties: '', title: source?.input.title ?? '', requirements: source?.input.requirements ?? '', submission_text: '', material_ids: [], course_document_ids: [] })
  }
  function change(patch: Partial<Input>) { setInput((current) => ({ ...current, ...patch })); setDirty(true) }
  async function start(run: boolean) {
    const body = { kind, input, shared_with_teacher: kind === 'assignment_review' && share, source_activity_id: sourceId }
    const record = await write(`create:${course.id}`, body, (key) => createTeachingActivity(course.id, body, key))
    accept(record, true); setDirty(false)
    if (run) accept(await write(`run:${record.id}`, { version: record.version }, (key) => runTeachingActivity(record.id, { version: record.version }, key)), true)
  }
  async function saveInput(record: Activity, next: Input, run: boolean) {
    const body = { version: record.version, input: next }
    const saved = await write(`update:${record.id}`, body, (key) => updateTeachingActivity(record.id, body, key))
    accept(saved, true); setDirty(false)
    if (run) accept(await write(`run:${saved.id}`, { version: saved.version }, (key) => runTeachingActivity(saved.id, { version: saved.version }, key)), true)
  }
  const valid = kind === 'learning_check' ? Boolean(input.objectives?.trim()) : Boolean(input.title?.trim() && input.requirements?.trim() && (input.submission_text?.trim() || input.material_ids?.length) && share)
  return <section className="student-learning" aria-label={copy.workspace.name}>
    <header className="classroom-heading"><div><span className="classroom-eyebrow">{copy.workspace.eyebrow}</span><h3>{copy.workspace.title}</h3><p>{copy.workspace.intro}</p></div><span className="classroom-privacy"><LockSimpleIcon size={16} />{copy.workspace.privateByDefault}</span></header>
    <div className="classroom-overview" aria-label={copy.workspace.overview}>
      <div><BookOpenIcon size={20} /><span>{copy.workspace.learningRecords}<strong>{records.filter((r) => r.kind === 'learning_check').length}<small>{copy.workspace.learningCountUnit}</small></strong></span></div>
      <div><ClipboardTextIcon size={20} /><span>{copy.workspace.submittedAssignments}<strong>{records.filter(isSubmittedAssignment).length}<small>{copy.workspace.assignmentCountUnit}</small></strong></span></div>
      <div><CheckCircleIcon size={20} /><span>{copy.workspace.publishedFeedback}<strong>{records.filter((r) => r.kind === 'assignment_review' && r.state === 'published').length}<small>{copy.workspace.assignmentCountUnit}</small></strong></span></div>
      <div><FilesIcon size={20} /><span>{copy.workspace.courseMaterialCount}<strong>{course.documents.filter((d) => d.status === 'ready').length}<small>{copy.workspace.assignmentCountUnit}</small></strong></span></div>
    </div>
    <div className="classroom-launchers">
      <button type="button" aria-label={copy.workspace.learningAssistant} disabled={busy || uploading} onClick={() => fresh('learning_check')}><img className="classroom-launcher-art" src={lessonArtwork} alt="" /><span className="classroom-launcher-icon"><BookOpenIcon size={24} /></span><span><strong>{copy.workspace.learningAssistant}</strong><small>{copy.workspace.learningAssistantDetail}</small></span><ArrowUpRightIcon size={20} /></button>
      <button type="button" aria-label={copy.workspace.submitAssignment} disabled={busy || uploading} onClick={() => fresh('assignment_review')}><img className="classroom-launcher-art" src={assignmentArtwork} alt="" /><span className="classroom-launcher-icon"><ClipboardTextIcon size={24} /></span><span><strong>{copy.workspace.submitAssignment}</strong><small>{copy.workspace.submitAssignmentDetail}</small></span><ArrowUpRightIcon size={20} /></button>
    </div>
    <div className="classroom-layout"><div className="classroom-main">
    {(selected?.kind ?? kind) === 'learning_check' && <ol className="classroom-learning-stages" aria-label={copy.workspace.stageList}>{copy.workspace.stages.map((label, index) => { const stage = selected?.result?.stage; const current = stage === 'feedback' || stage === 'complete' ? 3 : stage === 'practice' ? 2 : stage === 'diagnostic' ? 1 : 0; return <li key={index} aria-current={index === current ? 'step' : undefined} data-complete={index < current}><span>{index < current ? <CheckCircleIcon size={17} /> : index + 1}</span>{label}</li> })}</ol>}
    {visibleError ? <p role="alert" className="qx-message is-error">{visibleError} <button type="button" className="qx-button" disabled={busy} onClick={() => void action(refreshRecords)}>{copy.history.refresh}</button></p> : null}
    {loading ? <BrandLoading compact message={copy.workspace.readingHistory} /> : busy ? <BrandLoading compact message={copy.workspace.working} /> : null}
    {selected ? <StudentActivityDetail key={selected.id} activity={selected} records={records} busy={busy} onDirty={setDirty}
      onSave={(next, run) => void action(() => saveInput(selected, next, run))}
      onRun={() => void action(async () => accept(await write(`run:${selected.id}`, { version: selected.version }, (key) => runTeachingActivity(selected.id, { version: selected.version }, key)), true))}
      onShare={(value) => void action(async () => { const body = { version: selected.version, shared_with_teacher: value }; accept(await write(`update:${selected.id}`, body, (key) => updateTeachingActivity(selected.id, body, key)), true) })}
      onRevision={() => fresh('assignment_review', selected)} onOpen={openActivity} /> :
      <form className={learningControls.form} onSubmit={(event) => { event.preventDefault(); if (valid && !uploading) void action(() => start(kind === 'learning_check')) }}>
        <h3>{kind === 'learning_check' ? copy.form.startLearning : sourceId ? copy.form.submitRevision : copy.form.newAssignment}</h3>
        {sourceId ? <p className={learningControls.hint}>{copy.form.revisionExplanation}</p> : null}
        {kind === 'learning_check' ? <><label>{copy.form.objectives}<textarea className={learningControls.field} maxLength={10000} required value={input.objectives ?? ''} onChange={(e) => change({ objectives: e.target.value })} disabled={busy} /></label><label>{copy.form.difficulties}<textarea className={learningControls.field} maxLength={10000} value={input.difficulties ?? ''} onChange={(e) => change({ difficulties: e.target.value })} disabled={busy} /></label></> : <><label>{copy.form.title}<input className={learningControls.field} required maxLength={200} value={input.title ?? ''} onChange={(e) => change({ title: e.target.value })} disabled={busy} /></label><label>{copy.form.requirements}<textarea className={learningControls.field} required maxLength={20000} value={input.requirements ?? ''} onChange={(e) => change({ requirements: e.target.value })} disabled={busy} /></label><label>{copy.form.response}<textarea className={learningControls.field} rows={6} maxLength={50000} value={input.submission_text ?? ''} onChange={(e) => change({ submission_text: e.target.value })} disabled={busy} /></label></>}
        <StudentMaterials selectedIds={input.material_ids ?? []} onChange={(ids) => change({ material_ids: ids })} disabled={busy} onBusyChange={setUploading} />
        {kind === 'learning_check' && course.documents.length ? <fieldset disabled={busy}><legend>{copy.form.courseMaterials}</legend>{course.documents.map((doc) => <label className="student-materials__item" key={doc.id}><input className={learningControls.field} type="checkbox" disabled={doc.status !== 'ready'} checked={input.course_document_ids?.includes(doc.id) ?? false} onChange={(e) => change({ course_document_ids: e.target.checked ? [...(input.course_document_ids ?? []), doc.id] : input.course_document_ids?.filter((id) => id !== doc.id) })} />{doc.filename}{doc.status !== 'ready' ? copy.form.courseMaterialUnavailable : ''}</label>)}</fieldset> : null}
        {kind === 'assignment_review' ? <label className="student-materials__item"><input className={learningControls.field} type="checkbox" checked={share} disabled={busy} onChange={(e) => setShare(e.target.checked)} />{copy.form.assignmentConsent}</label> : <p className={learningControls.hint}>{copy.form.learningPrivacy}</p>}
        <div className={learningControls.actions}><button className="research-hub__new" type="submit" disabled={busy || uploading || !valid}>{busy ? copy.form.saving : kind === 'learning_check' ? copy.form.generate : copy.form.submitToTeacher}</button>{kind === 'learning_check' ? <button type="button" className="qx-button" disabled={busy || uploading || !valid} onClick={() => void action(() => start(false))}>{copy.form.saveDraft}</button> : null}</div>
      </form>}
    </div><aside className="classroom-rail"><section className="classroom-history" aria-label={copy.history.name}><div className="classroom-section-title"><span><ClockIcon size={18} />{copy.history.name}</span><small>{records.length > 0 || (history.isSuccess && !loading) ? copy.history.count(records.length) : '—'}</small></div>
      {history.isSuccess && !loading && !records.length && <p className={learningControls.hint}>{copy.history.empty}</p>}
      {history.isError && !loading && !records.length && <p className={learningControls.hint}>{copy.history.unavailable}</p>}
      <ul className="student-learning__records">{records.map((record) => <li key={record.id}><button type="button" className={learningControls.textButton} disabled={busy || uploading} aria-current={selected?.id === record.id ? 'true' : undefined} onClick={() => openActivity(record.id)}><span className="classroom-record-title">{record.kind === 'assignment_review' ? <ClipboardTextIcon size={17} /> : <BookOpenIcon size={17} />}<strong>{record.title || record.objectives || copy.history.unnamed}</strong></span><span className="classroom-record-meta"><span>{record.kind === 'assignment_review' ? copy.history.assignment : copy.history.learning}</span><span className="classroom-state" data-state={record.state}>{studentHistoryStateLabel(record, copy.history)}</span></span></button></li>)}</ul></section><section className="classroom-insights"><div className="classroom-section-title"><span><LockSimpleIcon size={18} />{copy.workspace.archive}</span></div><h3>{copy.workspace.archiveTitle}</h3><p>{copy.workspace.archivePrivacy}</p><div className="classroom-brief-footer"><span>{copy.workspace.archiveVersions}</span></div></section></aside></div>
  </section>
}

import { learningControls } from '../../../ui/learningControls'
import { BrandLoading } from '../../../ui/BrandLoading'
import lessonArtwork from '../../../assets/classroom/humanist-seminar.webp'
import assignmentArtwork from '../../../assets/classroom/civic-observation.webp'
import { ArrowUpRightIcon, BookOpenIcon, FilesIcon, SlidersHorizontalIcon, ClipboardTextIcon, ChartBarIcon, ClockIcon, CheckCircleIcon } from '@phosphor-icons/react'
import { isCancelledError, type QueryKey } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAppLocale } from '../../../i18n/appLocale'
import { usePrivateQueryKey } from '../../../query/privateQueryKey'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { SharedCourse } from '../../shared-knowledge'
import { addResearchLibraryMaterial, getAgentAttachmentMaterial, listAgentMaterials, prepareAgentMaterialContext, RESEARCH_MATERIAL_ACCEPT, type ResearchMaterial } from '../../research-materials'
import { stopAgentRun } from '../../research-agent'
import { createTeachingActivity, getLearningSummary, getTeachingActivity, getTeachingSettings, getTeachingSource,
  listTeachingActivities, publishTeachingActivity, runTeachingActivity, updateTeachingActivity, updateTeachingSettings,
  type TeachingActivity, type TeachingInput, type TeachingSettings, type TeachingSource, type TeachingScore, type LearningSummary, type RubricDimension } from '../teachingApi'
import { LessonEditor } from './LessonEditor'
import { downloadTeachingDocument } from './teachingExport'
import { TeacherSources } from './TeacherSources'
import { teacherAssignmentCopy } from './teacherAssignmentCopy'
import { teacherPreparationCopy } from './teacherPreparationCopy'
import { teacherSettingsCopy, type TeacherSettingsRubricCopy } from './teacherSettingsCopy'
import { teacherSharedLearningCopy } from './teacherSharedLearningCopy'
import { readWhileWorkspaceOpen, useTeacherWorkspaceSession, waitForAttachmentStatus, type TeacherWorkspaceLease } from './useTeacherWorkspaceSession'
import './teacher-teaching.css'
import '../classroom-workspace.css'

const defaultRubric: RubricDimension[] = [
  { id: 'argument', title: '论点与概念', max_score: 30 },
  { id: 'evidence', title: '材料与论证', max_score: 40 },
  { id: 'structure', title: '结构与表达', max_score: 30 },
]
const message = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试。'

type TeacherActionError = string | { origin: 'course-settings'; detail: string }
type PanelProps = { course: SharedCourse; onDirtyChange?: (dirty: boolean) => void }
type ActivityCursor = Pick<TeachingActivity, 'id' | 'state' | 'version'>
type RecordEntry = 'history' | 'revision' | 'evidence'
type RecordLease = { id: string } & TeacherWorkspaceLease
type SourceIntent = { entry: RecordEntry } | { segmentId: string; showSourceTab: boolean }
type ActivitySource = { id: string; segmentId: string | null } & (
  { state: 'idle' | 'loading' | 'error' } | { state: 'ready'; content: TeachingSource }
)
type OverviewRead<T> =
  | { state: 'loading'; data?: T }
  | { state: 'ready'; data: T }
  | { state: 'error'; overviewMessage?: string }
const overviewQueryOptions = { retry: false, networkMode: 'always', staleTime: 0, gcTime: 0 } as const
type SettingsRead =
  | { state: 'loading' }
  | { state: 'ready'; data: TeachingSettings }
  | { state: 'error'; detail: string }
type MaterialRead = { state: 'idle' | 'loading' | 'ready' } | { state: 'error'; message: string }

export function TeacherTeachingPanel(props: PanelProps) {
  const scope = usePrivateQueryKey('teaching', 'teacher', props.course.id, 'workspace')
  const [, userId, sessionId] = scope
  if (props.course.access !== 'owner') return null
  return <TeacherWorkspace key={JSON.stringify(scope)} {...props} canPoll={Boolean(userId && sessionId)} scope={scope} />
}

function TeacherWorkspace({ course, onDirtyChange, canPoll, scope }: PanelProps & { canPoll: boolean; scope: QueryKey }) {
  const { locale } = useAppLocale()
  const assignment = teacherAssignmentCopy[locale]
  const prep = teacherPreparationCopy[locale]
  const { overview, brief, insights, history } = prep
  const shared = teacherSharedLearningCopy[locale]
  const sharedLibrary = shared.library
  const courseSettings = teacherSettingsCopy[locale]
  const [settingsRead, setSettingsRead] = useState<SettingsRead>({ state: 'loading' })
  const settings = settingsRead.state === 'ready' ? settingsRead.data : null
  const [settingsDraft, setSettingsDraft] = useState<TeachingSettings | null>(null)
  const editableSettings = settingsDraft ?? settings
  const [activitiesRead, setActivitiesRead] = useState<OverviewRead<TeachingActivity[]>>({ state: 'loading' })
  const [summaryRead, setSummaryRead] = useState<OverviewRead<LearningSummary>>({ state: 'loading' })
  const items = activitiesRead.state === 'error' ? [] : activitiesRead.data ?? []
  const hasItemCounts = activitiesRead.state === 'ready' || items.length > 0
  const summary = summaryRead.state === 'error' ? undefined : summaryRead.data
  const [active, showActive] = useState<TeachingActivity | null>(null)
  const [pollRevision, resumePolling] = useState(0)
  const [kind, setKind] = useState<'lesson_plan' | 'assignment_review'>('lesson_plan')
  const [form, setForm] = useState(false)
  const [input, setInput] = useState<TeachingInput>({})
  const [sourceId, setSourceId] = useState<string | null>(null)
  const [materials, setMaterials] = useState<ResearchMaterial[]>([])
  const [materialRead, setMaterialRead] = useState<MaterialRead>({ state: 'idle' })
  const [materialRetry, retryMaterials] = useState(0)
  const materialsLoaded = useRef(false)
  const [source, setSource] = useState<ActivitySource | null>(null)
  const currentSource = source?.id === active?.id ? source : null
  const [scores, setScores] = useState<TeachingScore[]>([])
  const [feedback, setFeedback] = useState('')
  const [loading, setLoading] = useState(true)
  const [actionBusy, setActionBusy] = useState(false)
  const [citationBusy, setCitationBusy] = useState(false)
  const busy = actionBusy || citationBusy
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<TeacherActionError>('')
  const [notice, setNotice] = useState('')
  const [tab, setTab] = useState<'source' | 'feedback'>('feedback')
  const [dirty, setDirty] = useState(false)
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false) }, [dirty, onDirtyChange])
  const [showSettings, setShowSettings] = useState(false)
  const [workspaceView, setWorkspaceView] = useState<'overview' | 'lessons' | 'assignments' | 'shared'>('overview')
  const [recordQuery, setRecordQuery] = useState('')
  const requestKey = useRef(crypto.randomUUID())
  const { queryClient, key: overviewKey, entryKey: overviewEntryKey, signal: workspaceSignal, lease: startRead } =
    useTeacherWorkspaceSession(scope)
  const [settingsKey] = useState(() => [...overviewKey, 'settings'])
  const overviewReadVersion = useRef(0)
  const invalidateOverviewRead = useCallback(() => { ++overviewReadVersion.current }, [])
  // Request ownership here is synchronous: React may batch a new selection and an old poll result.
  const record = useRef<{ active: ActivityCursor | null; opening: RecordLease | null; poll: RecordLease | null; sourceRead: RecordLease | null }>({
    active: null, opening: null, poll: null, sourceRead: null,
  })
  const cancelSourceRead = useCallback(() => {
    const work = record.current
    const previous = work.sourceRead
    work.sourceRead = null
    previous?.cancel()
    if (previous) {
      setSource((value) => value?.id === previous.id && value.state === 'loading'
        ? { ...value, state: 'idle' } : value)
    }
  }, [])
  const setActive = useCallback((next: TeachingActivity | null) => {
    const work = record.current
    if (next?.id !== work.active?.id) {
      cancelSourceRead()
      setCitationBusy(false)
      setSource(null)
    }
    if (!next && work.opening) {
      work.opening.cancel()
      work.opening = null
      setActionBusy(false)
    }
    if (work.poll && (next?.id !== work.poll.id || next.state !== 'running')) work.poll.cancel()
    if (next && work.active?.id === next.id) {
      work.active.state = next.state
      work.active.version = next.version
    } else {
      work.active = next ? { id: next.id, state: next.state, version: next.version } : null
    }
    showActive(next)
  }, [cancelSourceRead])
  const canManage = course.access === 'owner'
  const readSettings = useCallback(async (entrySignal?: AbortSignal) => {
    const workspace = workspaceSignal()
    if (!workspace) return
    const isCurrent = () => !workspace.aborted && !entrySignal?.aborted
    setSettingsRead({ state: 'loading' })
    const consume = async (signal: AbortSignal) => {
      const data = await getTeachingSettings(course.id, signal)
      if (!signal.aborted && isCurrent()) setSettingsRead({ state: 'ready', data })
      return null
    }
    try {
      if (entrySignal) await consume(entrySignal)
      else await queryClient.fetchQuery({
        ...overviewQueryOptions, queryKey: settingsKey, queryFn: ({ signal }) => readWhileWorkspaceOpen(workspace, signal, consume),
      })
    } catch (reason) {
      if (isCurrent() && !isCancelledError(reason)) setSettingsRead({ state: 'error', detail: message(reason) })
    }
  }, [course.id, queryClient, settingsKey, workspaceSignal])
  const reload = useCallback(async (showAsOverviewError = false, entrySignal?: AbortSignal) => {
    const workspace = workspaceSignal()
    if (!workspace) return
    const version = ++overviewReadVersion.current
    const isCurrent = () => !workspace.aborted && !entrySignal?.aborted && overviewReadVersion.current === version
    // Each section owns its result, while the same scope/version fences a superseded refresh.
    setActivitiesRead((read) => ({ state: 'loading', data: read.state === 'error' ? undefined : read.data }))
    setSummaryRead((read) => ({ state: 'loading', data: read.state === 'error' ? undefined : read.data }))
    function read<T>(slot: 'activities' | 'summary', request: (signal: AbortSignal) => Promise<T>, update: (next: OverviewRead<T>) => void) {
      const consume = async (signal: AbortSignal) => {
        const data = await request(signal)
        if (!signal.aborted && isCurrent()) update({ state: 'ready', data })
        return null // Keep the overview response in the workspace, not in the query cache.
      }
      // A refresh failure must not release ownership of its still-pending sibling.
      const read = entrySignal ? consume(entrySignal) : queryClient.fetchQuery({
        ...overviewQueryOptions, queryKey: [...overviewKey, version, slot],
        queryFn: ({ signal }) => readWhileWorkspaceOpen(workspace, signal, consume),
      })
      return read.catch((reason: unknown) => {
        if (!isCurrent() || isCancelledError(reason)) return
        // A write or poll still owns its original detailed alert. This zone only marks the failed read.
        update({ state: 'error', overviewMessage: showAsOverviewError ? message(reason) : undefined })
        if (!showAsOverviewError) throw reason
      })
    }
    await Promise.all([
      read('activities', (signal) => listTeachingActivities(course.id, signal), setActivitiesRead),
      read('summary', (signal) => getLearningSummary(course.id, signal), setSummaryRead),
    ])
  }, [course.id, overviewKey, queryClient, workspaceSignal])
  useEffect(() => {
    const workspace = workspaceSignal()
    if (!canManage || !workspace) return
    setLoading(true); setError(''); setActive(null); setForm(false); setDirty(false)
    const isCurrent = () => !workspace.aborted
    void queryClient.fetchQuery({
      ...overviewQueryOptions,
      queryKey: overviewEntryKey,
      // Keep the entry as the scope's liveness check until cleanup, without caching any course data.
      gcTime: Infinity,
      queryFn: ({ signal }) => readWhileWorkspaceOpen(workspace, signal, async (entrySignal) => {
        await Promise.allSettled([readSettings(entrySignal), reload(true, entrySignal)])
        return null
      }),
    }).catch((reason: unknown) => {
      if (isCurrent() && !isCancelledError(reason)) setError(message(reason))
    })
      .finally(() => { if (isCurrent()) setLoading(false) })
  }, [canManage, overviewEntryKey, queryClient, readSettings, reload, setActive, workspaceSignal])
  useEffect(() => {
    if (!form || !canPoll || materialsLoaded.current) return
    const read = startRead()
    if (!read) return
    const { signal } = read
    setMaterialRead({ state: 'loading' })
    void listAgentMaterials(signal).then((next) => {
      if (signal.aborted) return
      materialsLoaded.current = true
      // An upload can finish while the first list is still in flight. Keep its ready row first.
      setMaterials((old) => {
        if (!old.length) return next
        const uploaded = new Set(old.map((material) => material.materialId))
        return [...old, ...next.filter((material) => !uploaded.has(material.materialId))]
      })
      setMaterialRead({ state: 'ready' })
    }).catch((reason) => {
      if (!signal.aborted) setMaterialRead({ state: 'error', message: message(reason) })
    }).finally(read.release)
    return read.cancel
  }, [form, canPoll, materialRetry, startRead])
  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', prevent)
    return () => window.removeEventListener('beforeunload', prevent)
  }, [dirty])
  const activeId = active?.id
  const activeState = active?.state
  const activeResult = active?.result
  useEffect(() => {
    if (!canPoll || !activeId || activeState !== 'running') return
    const work = record.current
    const activity = work.active
    if (activity?.id !== activeId || (work.opening && work.opening.id !== activeId)) return
    const workspace = workspaceSignal()
    const read = startRead()
    if (!workspace || !read) return
    const { signal } = read
    let timer: ReturnType<typeof setTimeout>
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    const lease: RecordLease = { id: activeId, ...read }
    work.poll = lease

    const stillSelected = () => !workspace.aborted && work.active === activity
      && (!work.opening || work.opening.id === activity.id)
    const schedule = () => { timer = setTimeout(() => { void poll() }, 2000) }
    async function poll() {
      if (signal.aborted || !stillSelected()) return
      try {
        const next = await getTeachingActivity(lease.id, signal)
        if (signal.aborted || !stillSelected()) return
        if (next.version >= activity.version) {
          setActive(next)
          if (next.state !== 'running') {
            // A terminal record stops polling, while its workspace lists refresh once.
            void reload().catch((reason) => { if (stillSelected()) setError(message(reason)) })
            return
          }
        }
      } catch (reason) {
        if (signal.aborted || !stillSelected()) return
        setError(message(reason))
      }
      // Slow or failed reads do not overlap the next check.
      schedule()
    }

    schedule()
    return () => {
      lease.cancel()
      if (work.poll === lease) work.poll = null
    }
  }, [activeId, activeState, canPoll, pollRevision, reload, setActive, startRead, workspaceSignal])
  // Hydrate the selected record before its controls can receive input.
  useLayoutEffect(() => {
    const result = activeResult
    setScores(result?.teacher_scores?.length ? result.teacher_scores : (result?.suggested_scores ?? []).map((s) => ({ ...s })))
    setFeedback(result?.teacher_feedback || result?.feedback || result?.markdown || '')
  }, [activeId, activeResult])
  if (!canManage) return null
  const courseRubric = settings?.rubric.length ? settings.rubric : defaultRubric
  // Only a new assignment with no explicit criteria inherits the confirmed course read.
  const inheritsRubric = kind === 'assignment_review' && sourceId === null && input.rubric === undefined
  const waitingForRubric = inheritsRubric && settingsRead.state !== 'ready'
  const rubric = input.rubric ?? (inheritsRubric ? courseRubric : defaultRubric)
  function leave() { return !dirty || window.confirm(prep.leave) }
  function newForm(nextKind: 'lesson_plan' | 'assignment_review', activity?: TeachingActivity, improvement = '', improvementIds: string[] = []) {
    if (!leave()) return
    setWorkspaceView(nextKind === 'lesson_plan' ? 'lessons' : 'assignments'); setShowSettings(false);
    setKind(nextKind); setForm(true); setActive(null); setDirty(false); setError(''); setNotice('')
    setSourceId(activity?.id ?? null)
    requestKey.current = crypto.randomUUID()
    setInput(activity ? { ...activity.input } : { title: '', objectives: settings?.objectives ?? '', duration_minutes: 45,
      student_background: '', requirements: '', material_ids: [], course_document_ids: [], rubric: nextKind === 'lesson_plan' ? courseRubric : undefined,
      improvement_context: improvement, source_activity_ids: improvementIds })
  }
  function change<K extends keyof TeachingInput>(name: K, value: TeachingInput[K]) {
    setInput((old) => ({ ...old, [name]: value })); setDirty(true)
  }
  async function action(operation: (signal: AbortSignal) => Promise<void>, origin?: 'course-settings') {
    const signal = workspaceSignal()
    if (!signal) return
    setActionBusy(true); setError(''); setNotice('')
    try { await operation(signal) } catch (reason) {
      if (!signal.aborted) {
        const detail = message(reason)
        setError(origin ? { origin, detail } : detail)
      }
    } finally {
      if (!signal.aborted) setActionBusy(false)
    }
  }
  async function readActivitySource(id: string, intent: SourceIntent) {
    const work = record.current
    const activity = work.active
    // A visible older record may remain in place while a different one opens.
    if (!activity || activity.id !== id || (work.opening && work.opening.id !== id)) return
    const lease = startRead()
    if (!lease) return
    cancelSourceRead()
    const read: RecordLease = { id, ...lease }
    const { signal } = read
    work.sourceRead = read
    const isCitation = 'segmentId' in intent
    const stillSelected = () => !signal.aborted && work.sourceRead === read && work.active === activity
    const sourceSelection = (previous: ActivitySource | null) => isCitation ? intent.segmentId
      : intent.entry !== 'history' && previous?.id === id ? previous.segmentId : null
    setSource((previous) => ({ id, state: 'loading', segmentId: sourceSelection(previous) }))
    if (isCitation) { setCitationBusy(true); setError(''); setNotice('') }
    try {
      const content = await getTeachingSource(id, signal)
      if (!stillSelected()) return
      setSource((previous) => ({ id, state: 'ready', content, segmentId: sourceSelection(previous) }))
      if (isCitation && intent.showSourceTab) setTab('source')
      if (!isCitation && intent.entry === 'evidence') setForm(false)
    } catch (reason) {
      if (stillSelected()) {
        setSource((previous) => ({ id, state: 'error', segmentId: sourceSelection(previous) }))
        setError(message(reason))
      }
    } finally {
      if (stillSelected()) {
        work.sourceRead = null
        if (isCitation) setCitationBusy(false)
      }
      read.release()
    }
  }
  async function openRecord(id: string, entry: RecordEntry) {
    if (entry === 'history' && !leave()) return
    const work = record.current
    if (work.opening?.id === id) return
    const lease = startRead()
    if (!lease) return
    cancelSourceRead()
    setCitationBusy(false)
    work.opening?.cancel()
    const opening: RecordLease = { id, ...lease }
    const { signal } = opening
    work.opening = opening
    if (work.poll?.id !== id) work.poll?.cancel()
    const stillOpening = () => !signal.aborted && work.opening === opening
    setActionBusy(true); setError(''); setNotice('')
    try {
      const next = await getTeachingActivity(id, signal)
      if (!stillOpening()) return
      // A manual re-open of the same record must not undo a newer status already shown.
      if (work.active?.id === id && next.version < work.active.version) return
      setActive(next)
      if (entry === 'history') {
        setShowSettings(false); setForm(false); setDirty(false); setInput(next.input)
      }
      await readActivitySource(next.id, { entry })
    } catch (reason) {
      if (stillOpening()) setError(message(reason))
    } finally {
      if (stillOpening()) {
        work.opening = null
        setActionBusy(false)
        // A failed switch leaves the previous record visible, so resume its status checks.
        if (work.active?.state === 'running' && (work.poll?.id !== work.active.id || work.poll.signal.aborted)) {
          resumePolling((revision) => revision + 1)
        }
      }
      opening.release()
    }
  }
  async function saveDraft(run: boolean) {
    if (waitingForRubric) return
    await action(async (signal) => {
      const draftInput = inheritsRubric ? { ...input, rubric } : input
      const next = await createTeachingActivity(course.id, { kind, input: draftInput, source_activity_id: sourceId, shared_with_teacher: false }, requestKey.current)
      if (signal.aborted) return
      // The draft is already persisted even if generation is still pending or fails.
      invalidateOverviewRead()
      setActive(next); setForm(false); setDirty(false); setNotice(kind === 'lesson_plan' ? prep.form.draftSaved : '草稿已保存')
      if (run) {
        try {
          const started = await runTeachingActivity(next.id, { version: next.version })
          if (signal.aborted) return
          setActive(started)
        } catch (reason) {
          if (!signal.aborted) void reload(true)
          throw reason
        }
      }
      await reload()
    })
  }
  async function runActive() {
    if (!active) return
    await action(async (signal) => {
      const started = await runTeachingActivity(active.id, { version: active.version })
      if (signal.aborted) return
      setActive(started); await reload()
    })
  }
  async function saveReview(reviewed: boolean) {
    if (!active) return
    await action(async (signal) => {
      const updated = await updateTeachingActivity(active.id, { version: active.version, teacher_scores: scores, teacher_feedback: feedback, reviewed })
      if (signal.aborted) return
      setActive(updated)
      setDirty(false); setNotice(reviewed ? assignment.reviewed : assignment.saved); await reload()
    })
  }
  async function saveLesson(activity: TeachingActivity, markdown: string, revision?: { instruction: string; selected: string }) {
    const signal = workspaceSignal()
    if (!signal) return
    try {
      const updated = await updateTeachingActivity(activity.id, {
        version: activity.version, document_markdown: markdown,
        ...(revision && { revision_instruction: revision.instruction, selected_text: revision.selected }),
      })
      if (signal.aborted) return
      const next = revision ? await runTeachingActivity(updated.id, { version: updated.version }) : updated
      if (signal.aborted) return
      setActive(next); setDirty(false)
      if (!revision) await reload()
    } catch (reason) {
      if (!signal.aborted) throw reason // Preserve the editor's own error feedback.
    }
  }
  async function upload(file: File) {
    const signal = workspaceSignal()
    if (!signal) return
    setUploading(true); setError('')
    try {
      const context = await prepareAgentMaterialContext(null, crypto.randomUUID())
      if (signal.aborted) return
      let material = await addResearchLibraryMaterial(context.task_id, file, signal)
      for (let attempt = 0; !signal.aborted && material.status !== 'ready' && material.status !== 'failed' && attempt < 90; attempt++) {
        await waitForAttachmentStatus(signal)
        if (signal.aborted) return
        material = await getAgentAttachmentMaterial(material.taskId, material.materialId, signal)
      }
      if (signal.aborted) return
      if (material.status !== 'ready') throw new Error(material.status === 'failed' ? '资料解析失败，请到个人资料重试。' : '资料仍在解析，稍后从个人材料选择。')
      setMaterials((old) => [material, ...old.filter((m) => m.materialId !== material.materialId)])
      setInput((old) => ({ ...old, material_ids: [...(old.material_ids ?? []), material.materialId] })); setDirty(true)
    } catch (reason) {
      if (!signal.aborted) setError(message(reason))
    } finally {
      if (!signal.aborted) setUploading(false)
    }
  }
  const review = active?.kind === 'assignment_review'
  const recordCopy = active?.kind === 'learning_check' ? shared.detail : prep.lesson
  const lessonForm = kind === 'lesson_plan' ? prep.form : null
  const lessonLibrary = workspaceView === 'lessons'
  const assignmentQueue = workspaceView === 'assignments'
  // Settings can open over any tab. Its failure belongs to the save, not to the tab beneath it.
  const actionError = typeof error === 'string'
    ? (error && (review || assignmentQueue) ? assignment.problem(error) : error)
    : courseSettings.saveProblem(error.detail)
  const activityState = (item: TeachingActivity) => (item.kind === 'learning_check' ? shared.states : assignment.states)[item.state]
  const libraryItems = items.filter((item) => (workspaceView === 'lessons' ? item.kind === 'lesson_plan' : workspaceView === 'assignments' ? item.kind === 'assignment_review' : item.kind === 'learning_check') && (!recordQuery || (item.input.title || item.input.objectives || '').includes(recordQuery)))
  return <section className="teacher-teaching" aria-label={prep.workspace}>
    <header className="classroom-heading"><div><span className="classroom-eyebrow">{overview.eyebrow}</span><h3>{overview.heading}</h3><p>{overview.description}</p></div><button type="button" className="qx-button" onClick={() => { if (leave()) { setShowSettings(!showSettings); setSettingsDraft(null); setActive(null); setForm(false); setDirty(false) } }}><SlidersHorizontalIcon size={17} />{courseSettings.title}</button></header>
    {loading ? <BrandLoading compact message={overview.loading} /> : busy ? <BrandLoading compact message={overview.busy} /> : null}
    <div className="classroom-overview" aria-label={overview.counts.name}>
      <div><BookOpenIcon size={20} /><span>{overview.counts.lessons}<strong>{hasItemCounts ? <>{items.filter((item) => item.kind === 'lesson_plan').length}{overview.counts.unit && <small>{overview.counts.unit}</small>}</> : '—'}</strong></span></div>
      <div><ClipboardTextIcon size={20} /><span>{overview.counts.pending}<strong>{hasItemCounts ? <>{items.filter((item) => item.kind === 'assignment_review' && item.state !== 'published').length}{overview.counts.unit && <small>{overview.counts.unit}</small>}</> : '—'}</strong></span></div>
      <div><CheckCircleIcon size={20} /><span>{overview.counts.feedback}<strong>{hasItemCounts ? <>{items.filter((item) => item.kind === 'assignment_review' && item.state === 'published').length}{overview.counts.unit && <small>{overview.counts.unit}</small>}</> : '—'}</strong></span></div>
      <div><FilesIcon size={20} /><span>{overview.counts.materials}<strong>{course.documents.filter((doc) => doc.status === 'ready').length}{overview.counts.unit && <small>{overview.counts.unit}</small>}</strong></span></div>
    </div>
    <div className="classroom-launchers">
      <button type="button" aria-label={prep.launcherName} onClick={() => newForm('lesson_plan')}><img className="classroom-launcher-art" src={lessonArtwork} alt="" /><span className="classroom-launcher-icon"><BookOpenIcon size={24} /></span><span><strong>{prep.launcherTitle}</strong><small>{prep.launcherDetail}</small></span><ArrowUpRightIcon size={20} /></button>
      <button type="button" aria-label={overview.assignmentLauncher.name} onClick={() => newForm('assignment_review')}><img className="classroom-launcher-art" src={assignmentArtwork} alt="" /><span className="classroom-launcher-icon"><ClipboardTextIcon size={24} /></span><span><strong>{overview.assignmentLauncher.title}</strong><small>{overview.assignmentLauncher.detail}</small></span><ArrowUpRightIcon size={20} /></button>
    </div>
    <nav className={`classroom-workspace-tabs ${learningControls.tabs}`} aria-label={prep.navigation}>{([['overview', overview.tab], ['lessons', prep.library.title], ['assignments', assignment.tab], ['shared', shared.tab]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={workspaceView === value} onClick={() => { if (leave()) { setWorkspaceView(value); setActive(null); setForm(false); setShowSettings(false); setDirty(false); setRecordQuery('') } }}>{label}</button>)}</nav>
    <div className="classroom-layout"><div className="classroom-main">
    {workspaceView !== 'overview' && !form && !active && !showSettings && <section className="classroom-library"><header><div><span className="classroom-eyebrow">{lessonLibrary ? prep.library.eyebrow : assignmentQueue ? assignment.queue : sharedLibrary.eyebrow}</span><h3>{lessonLibrary ? prep.library.title : assignmentQueue ? assignment.tab : sharedLibrary.title}</h3></div><label>{lessonLibrary ? prep.library.search : assignmentQueue ? assignment.search : sharedLibrary.search}<input className={learningControls.field} type="search" value={recordQuery} onChange={(event) => setRecordQuery(event.target.value)} placeholder={lessonLibrary ? prep.library.searchHint : assignmentQueue ? assignment.searchHint : sharedLibrary.searchHint} /></label></header><div className="classroom-table-scroll"><table aria-label={lessonLibrary ? prep.library.table : assignmentQueue ? assignment.table : sharedLibrary.table}><thead><tr>{(lessonLibrary ? prep.library.headings : assignmentQueue ? assignment.headings : sharedLibrary.headings).map((heading, index) => <th key={index}>{heading}</th>)}</tr></thead><tbody>{libraryItems.map((item) => <tr key={item.id}><td><strong>{item.input.title || item.input.objectives || (lessonLibrary ? prep.library.unnamed : assignmentQueue ? assignment.untitled : sharedLibrary.unnamed)}</strong><small>{item.kind === 'lesson_plan' ? prep.library.metadata(item.input.duration_minutes ?? '—', item.version) : item.kind === 'assignment_review' ? item.shared_with_teacher ? assignment.studentSubmission : assignment.teacherUpload : sharedLibrary.sharedByStudent}</small></td><td><span className="classroom-state" data-state={item.state}>{activityState(item)}</span></td><td><time>{new Date(item.updated_at).toLocaleDateString()}</time></td><td><button className={learningControls.textButton} onClick={() => void openRecord(item.id, 'history')}>{item.kind === 'lesson_plan' ? prep.library.open : item.kind === 'assignment_review' ? assignment.open : sharedLibrary.open}<ArrowUpRightIcon size={14} /></button></td></tr>)}</tbody></table></div>
      {activitiesRead.state === 'loading' && <p className="classroom-library-empty">{lessonLibrary ? prep.library.reading : assignmentQueue ? '正在读取教学记录…' : sharedLibrary.reading}</p>}
      {activitiesRead.state === 'error' && <p className="classroom-library-empty">{lessonLibrary ? prep.library.unavailable : assignmentQueue ? '教学记录未能读取。' : sharedLibrary.unavailable}</p>}
      {activitiesRead.state === 'ready' && !libraryItems.length && <p className="classroom-library-empty">{recordQuery ? (lessonLibrary ? prep.library.noMatch : assignmentQueue ? assignment.noMatch : sharedLibrary.noMatch) : lessonLibrary ? prep.library.empty : assignmentQueue ? assignment.empty : sharedLibrary.empty}</p>}</section>}

    {settingsRead.state === 'error' && !(form && waitingForRubric) && <p role="alert">{courseSettings.readProblem(settingsRead.detail)}</p>}
    {activitiesRead.state === 'error' && activitiesRead.overviewMessage && <p role="alert">{activitiesRead.overviewMessage}</p>}
    {summaryRead.state === 'error' && summaryRead.overviewMessage && <p role="alert">{summaryRead.overviewMessage}</p>}
    {actionError && <p role="alert">{actionError}</p>}{notice && <p role="status">{notice}</p>}
    {showSettings && editableSettings && <form className={learningControls.form} onSubmit={(e) => { e.preventDefault(); void action(async (signal) => {
      const data = await updateTeachingSettings(course.id, {
        version: editableSettings.version, objectives: editableSettings.objectives,
        rubric: editableSettings.rubric.length ? editableSettings.rubric : defaultRubric,
      })
      if (signal.aborted) return
      setSettingsRead({ state: 'ready', data }); setSettingsDraft(null); setDirty(false); setNotice(courseSettings.saved)
    }, 'course-settings') }}>
      <h3>{courseSettings.title}</h3>
      <label>{courseSettings.defaultObjectives}<textarea className={learningControls.field} value={editableSettings.objectives} onChange={(e) => { setSettingsDraft({ ...editableSettings, objectives: e.target.value }); setDirty(true) }} /></label>
      <RubricFields labels={courseSettings.rubric} rubric={editableSettings.rubric.length ? editableSettings.rubric : defaultRubric} onChange={(next) => { setSettingsDraft({ ...editableSettings, rubric: next }); setDirty(true) }} />
      <button className="qx-button" disabled={busy}>{courseSettings.save}</button>
    </form>}
    {workspaceView === 'overview' && !form && !active && !showSettings && <section className="classroom-brief"><div className="classroom-section-title"><span><BookOpenIcon size={18} />{brief.title}</span><small>{brief.subtitle}</small></div><h4>{settings?.objectives ? brief.courseObjectives : brief.nextLesson}</h4><p>{settings?.objectives || brief.nextLessonHint}</p><ol className="classroom-process">{[brief.objectives, brief.sources, brief.document].map(([name, detail], index) => <li key={index}><span>{index + 1}</span><div><strong>{name}</strong><small>{detail}</small></div></li>)}</ol><div className="classroom-brief-footer"><span><FilesIcon size={16} />{brief.materials(course.documents.length)}</span><span>{brief.settings(settings?.version ?? 0)}</span></div></section>}
    {form && <form className={learningControls.form} onSubmit={(e) => { e.preventDefault(); void saveDraft(true) }}>
      <h3>{lessonForm ? (sourceId ? lessonForm.revision : lessonForm.title) : sourceId ? '创建修订' : '作业批改'}</h3>
      <label>{lessonForm?.topic ?? '主题'}<input className={learningControls.field} value={input.title ?? ''} onChange={(e) => change('title', e.target.value)} /></label>
      {lessonForm ? <>
        <label>{lessonForm.objectives}<textarea className={learningControls.field} required value={input.objectives ?? ''} onChange={(e) => change('objectives', e.target.value)} /></label>
        <label>{lessonForm.duration}<input className={learningControls.field} type="number" min={1} max={600} value={input.duration_minutes ?? 45} onChange={(e) => change('duration_minutes', Number(e.target.value))} /></label>
        <label>{lessonForm.studentBackground}<textarea className={learningControls.field} value={input.student_background ?? ''} onChange={(e) => change('student_background', e.target.value)} /></label>
        {input.improvement_context && <label>{lessonForm.improvementBasis}<textarea className={learningControls.field} value={input.improvement_context} onChange={(e) => change('improvement_context', e.target.value)} /></label>}
      </> : <>
        <label>作业要求<textarea className={learningControls.field} required value={input.requirements ?? ''} onChange={(e) => change('requirements', e.target.value)} /></label>
        <label>作业正文（也可上传文件）<textarea className={learningControls.field} value={input.submission_text ?? ''} onChange={(e) => change('submission_text', e.target.value)} /></label>
        {waitingForRubric ? <fieldset>
          <legend>{courseSettings.rubric.legend}</legend>
          {settingsRead.state === 'error'
            ? <p role="alert">{assignment.courseRubric.failed(settingsRead.detail)}</p>
            : <p role="status" className={learningControls.hint}>{assignment.courseRubric.reading}</p>}
          <div className={learningControls.actions}>
            {settingsRead.state === 'error' && <button type="button" className="qx-button" onClick={() => void readSettings()}>{assignment.courseRubric.retry}</button>}
            <button type="button" className="qx-button" onClick={() => change('rubric', defaultRubric)}>{assignment.courseRubric.custom}</button>
          </div>
        </fieldset> : <RubricFields rubric={rubric} onChange={(next) => change('rubric', next)} />}
        <p className={learningControls.hint}>教师上传的作业仅自己可见，可导出反馈交付；学生提交按其账号关联。</p>
      </>}
      <fieldset><legend>{lessonForm?.courseMaterials ?? '本次课程资料'}</legend>
        {course.documents.length ? course.documents.map((doc) => <label key={doc.id} className="teaching-check"><input className={learningControls.field} type="checkbox" disabled={doc.status !== 'ready'} checked={input.course_document_ids?.includes(doc.id) ?? false} onChange={(e) => change('course_document_ids', e.target.checked ? [...(input.course_document_ids ?? []), doc.id] : input.course_document_ids?.filter((id) => id !== doc.id))} />{doc.filename}{doc.status !== 'ready' && (lessonForm?.courseMaterialUnavailable ?? '（未解析完成）')}</label>) : <p>{lessonForm?.noCourseMaterials ?? '未结合课程资料，将生成通用内容。'}</p>}
      </fieldset>
      <fieldset><legend>{lessonForm?.personalMaterials ?? '本次个人材料'}</legend>
        <label>{lessonForm?.uploadMaterial ?? '上传讲义或作业'}<input className={learningControls.field} type="file" accept={RESEARCH_MATERIAL_ACCEPT} disabled={uploading} onChange={(e) => { const file = e.target.files?.[0]; if (file) void upload(file); e.target.value = '' }} /></label>
        {uploading && <BrandLoading compact message={lessonForm?.uploading ?? '正在上传和解析资料…'} />}
        {materialRead.state === 'loading' && <BrandLoading compact message={lessonForm?.readingMaterials ?? '正在读取个人材料…'} />}
        {materialRead.state === 'error' && <>
          <p role="alert">{lessonForm ? lessonForm.materialsProblem(materialRead.message) : materialRead.message}</p>
          <button type="button" className="qx-button" onClick={() => retryMaterials((attempt) => attempt + 1)}>{lessonForm?.retryMaterials ?? '重试读取个人材料'}</button>
        </>}
        {materials.map((material) => <label key={material.materialId} className="teaching-check"><input className={learningControls.field} type="checkbox" disabled={material.status !== 'ready'} checked={input.material_ids?.includes(material.materialId) ?? false} onChange={(e) => change('material_ids', e.target.checked ? [...(input.material_ids ?? []), material.materialId] : input.material_ids?.filter((id) => id !== material.materialId))} />{material.filename}{material.status !== 'ready' && (lessonForm?.personalMaterialUnavailable ?? '（尚不可用）')}</label>)}
      </fieldset>
      <div className={learningControls.actions}><button type="button" className="qx-button" disabled={busy || uploading || waitingForRubric} onClick={() => void saveDraft(false)}>{lessonForm?.saveDraft ?? '保存草稿'}</button><button className="research-hub__new" disabled={busy || uploading || waitingForRubric}>{lessonForm?.saveAndGenerate ?? '保存并生成'}</button></div>
    </form>}
    {active && <section className="classroom-activity" aria-label={review ? assignment.activity : recordCopy.activityName}>
      <h3>{active.input.title || (review ? assignment.assignment : recordCopy.defaultTitle)} · {activityState(active)}</h3>
      {active.source_activity_id && <p>{review ? assignment.revision : recordCopy.revision} <button className={learningControls.textButton} onClick={() => void openRecord(active.source_activity_id!, 'revision')}>{review ? assignment.previous : recordCopy.previous}</button></p>}
      {active.state === 'running' && <div><BrandLoading compact message={review ? assignment.running : recordCopy.running} />{active.agent_run_id && <button type="button" className={learningControls.textButton} onClick={() => void action(async (signal) => { await stopAgentRun(active.agent_run_id!); if (!signal.aborted) setNotice(review ? assignment.stopped : recordCopy.stopped) })}>{review ? assignment.stop : recordCopy.stop}</button>}</div>}
      {active.state === 'failed' && <p role="alert">{active.error_message}</p>}
      {review && ['draft', 'failed'].includes(active.state) && <form className={learningControls.form} onSubmit={(e) => { e.preventDefault(); void action(async (signal) => {
        const next = await updateTeachingActivity(active.id, { version: active.version, input: { ...active.input, requirements: input.requirements ?? active.input.requirements, rubric: input.rubric ?? active.input.rubric } })
        if (signal.aborted) return
        setActive(next); setInput(next.input); setDirty(false); setNotice(assignment.savedCriteria); await reload()
      }) }}>
        <label>{assignment.requirements}<textarea className={learningControls.field} value={input.requirements ?? active.input.requirements ?? ''} onChange={(e) => change('requirements', e.target.value)} /></label>
        <RubricFields rubric={input.rubric ?? active.input.rubric ?? defaultRubric} onChange={(next) => change('rubric', next)} />
        <button className="qx-button" disabled={busy || !dirty}>{assignment.saveCriteria}</button>
      </form>}
      {['draft', 'failed'].includes(active.state) && active.kind !== 'learning_check' && <div className={learningControls.actions}><button className="research-hub__new" disabled={busy || dirty} onClick={() => void runActive()}>{(review ? (active.state === 'failed' ? assignment.retry : assignment.start) : (active.state === 'failed' ? prep.lesson.retry : prep.lesson.start))}</button>{!review && <button className="qx-button" onClick={() => newForm(active.kind as 'lesson_plan' | 'assignment_review', active)}>{prep.lesson.reviseInputs}</button>}</div>}
      {active.kind === 'lesson_plan' && active.result?.markdown && active.state !== 'running' && <LessonEditor activity={active} busy={busy} onDirty={setDirty}
        onSave={(markdown) => saveLesson(active, markdown)}
        onRevise={(markdown, instruction, selected) => saveLesson(active, markdown, { instruction, selected })} />}
      {active.kind === 'lesson_plan' && !!active.result?.citations?.length && <section aria-label={prep.lesson.source}>
        <h4>{prep.lesson.evidence}</h4>{active.result.citations.map((cite, i) => <button key={i} className={learningControls.textButton} onClick={() => void readActivitySource(active.id, { segmentId: cite.segment_id, showSourceTab: false })}>{cite.title} · {cite.quote}</button>)}
        {currentSource?.segmentId && <TeacherSources source={currentSource.state === 'ready' ? currentSource.content : null}
          loading={currentSource.state === 'loading'} unavailable={currentSource.state === 'error'} selected={currentSource.segmentId} copy={prep.lesson.sourceReader} />}
      </section>}
      {review && active.result && <>
        <div className="teaching-mobile-tabs" role="tablist" aria-label={assignment.readingTabs}><button role="tab" aria-selected={tab === 'source'} onClick={() => setTab('source')}>{assignment.original}</button><button role="tab" aria-selected={tab === 'feedback'} onClick={() => setTab('feedback')}>{assignment.review}</button></div>
        <div className="teaching-review" data-tab={tab}>
          <div className="teaching-review__source"><TeacherSources source={currentSource?.state === 'ready' ? currentSource.content : null}
            loading={currentSource?.state === 'loading'} unavailable={currentSource?.state === 'error'} selected={currentSource?.segmentId ?? null} /></div>
          <div className="teaching-review__feedback">
            {(active.result.suggested_scores ?? []).map((suggestion, index) => {
              const dimension = active.input.rubric?.find((d) => d.id === suggestion.dimension_id)
              return <article key={suggestion.dimension_id}>
                <h4>{dimension?.title} · {assignment.suggestedScore} {suggestion.score ?? assignment.judgeScore} / {dimension?.max_score}</h4>
                <p>{suggestion.rationale}</p>
                {suggestion.citations?.map((cite, i) => <button key={i} type="button" className={learningControls.textButton} onClick={() => void readActivitySource(active.id, { segmentId: cite.segment_id, showSourceTab: true })}>{assignment.citation(cite.quote)}</button>)}
                <label>{assignment.confirmedScore}<input className={learningControls.field} aria-label={assignment.scoreName(dimension?.title)} type="number" min={0} max={dimension?.max_score} disabled={active.state === 'published'} value={scores[index]?.score ?? ''} onChange={(e) => { setScores((old) => old.map((s, j) => j === index ? { ...s, score: e.target.value === '' ? null : Number(e.target.value) } : s)); setDirty(true) }} /></label>
                <label>{assignment.assessment}<textarea className={learningControls.field} disabled={active.state === 'published'} value={scores[index]?.rationale ?? ''} onChange={(e) => { setScores((old) => old.map((s, j) => j === index ? { ...s, rationale: e.target.value } : s)); setDirty(true) }} /></label>
              </article>
            })}
            <label>{assignment.feedback}<textarea className={learningControls.field} disabled={active.state === 'published'} value={feedback} onChange={(e) => { setFeedback(e.target.value); setDirty(true) }} /></label>
            {active.state !== 'published' && <div className={learningControls.actions}><button className="qx-button" disabled={busy} onClick={() => void saveReview(false)}>{assignment.save}</button><button className="qx-button" disabled={busy} onClick={() => void saveReview(true)}>{assignment.markReviewed}</button><button className="research-hub__new" disabled={busy || dirty || active.state !== 'reviewed'} onClick={() => void action(async (signal) => { const next = await publishTeachingActivity(active.id, { version: active.version }); if (!signal.aborted) { setActive(next); await reload() } })}>{assignment.publish}</button></div>}
            <button className="qx-button" disabled={busy || dirty} onClick={() => void action(() => downloadTeachingDocument(active.input.title || '作业反馈', `${active.result?.teacher_feedback ?? ''}\n\n${(active.result?.teacher_scores ?? []).map((s) => `${active.input.rubric?.find((d) => d.id === s.dimension_id)?.title}：${s.score ?? '待判断'}\n${s.rationale}`).join('\n\n')}`))}>{assignment.exportWord}</button>
          </div>
        </div>
      </>}
      {active.kind === 'learning_check' && active.result && <article><p>{shared.detail.sharingBoundary}</p><p>{shared.detail.objectivePrefix}{active.input.objectives}</p>{active.input.diagnostic_answers?.map((answer) => <p key={answer.question_id}>{answer.answer}</p>)}<ReactMarkdown remarkPlugins={[remarkGfm]}>{active.result.feedback || active.result.markdown}</ReactMarkdown>{active.result.difficulties?.map((d, i) => <p key={i}>{d.description}{shared.detail.evidencePrefix}{d.evidence}</p>)}</article>}
    </section>}
    </div><aside className="classroom-rail"><section className="classroom-insights" aria-label={insights.name}><div className="classroom-section-title"><span><ChartBarIcon size={18} />{insights.title}</span><small>{insights.subtitle}</small></div><h3>{insights.heading}</h3>
      {summary && (summaryRead.state === 'ready' || summary.sample_count > 0 || summary.issues.length > 0) &&
        <p>{insights.sample(summary.sample_count)}</p>}
      {summaryRead.state === 'loading' && <p className={learningControls.hint}>{insights.loading}</p>}
      {summaryRead.state === 'error' && <p className={learningControls.hint}>{insights.failed}</p>}
      {summaryRead.state === 'ready' && !summaryRead.data.issues.length && <p className={learningControls.hint}>{insights.empty}</p>}
      {summary?.issues.map((issue, i) => <article key={i}><p>{issue.description}</p><p>{issue.evidence.join('；')}</p>
        {issue.activity_ids.map((id) => <button key={id} className={learningControls.textButton} onClick={() => void openRecord(id, 'evidence')}>{insights.openEvidence}</button>)}
        <button className="qx-button" onClick={() => newForm('lesson_plan', undefined, `${issue.description}\n依据：${issue.evidence.join('；')}\n活动：${issue.activity_ids.join(',')}`, issue.activity_ids)}>{insights.planFromEvidence}</button>
      </article>)}
    </section>
    <section className="classroom-history" aria-label={history.name}><div className="classroom-section-title"><span><ClockIcon size={18} />{history.title}</span><small>{hasItemCounts ? history.count(items.length) : '—'}</small></div>
      {activitiesRead.state === 'loading' && <p className={learningControls.hint}>{history.loading}</p>}
      {activitiesRead.state === 'error' && <p className={learningControls.hint}>{history.failed}</p>}
      {activitiesRead.state === 'ready' && !items.length && <p className={learningControls.hint}>{history.empty}</p>}
      <div className="teacher-teaching__history">{items.map((item) => <button key={item.id} type="button" className={learningControls.textButton} onClick={() => void openRecord(item.id, 'history')} aria-current={active?.id === item.id ? 'true' : undefined}><span className="classroom-record-title">{item.kind === 'lesson_plan' ? <BookOpenIcon size={17} /> : <ClipboardTextIcon size={17} />}<strong>{item.input.title || (item.kind === 'lesson_plan' ? prep.lesson.defaultTitle : item.kind === 'assignment_review' ? assignment.assignment : history.unnamedLearningCheck)}</strong></span><span className="classroom-record-meta"><span className="classroom-state" data-state={item.state}>{assignment.states[item.state]}</span><time>{new Date(item.updated_at).toLocaleDateString()}</time></span></button>)}</div>
    </section></aside></div>
  </section>
}

function RubricFields({ rubric, onChange, labels }: {
  rubric: RubricDimension[]; onChange: (rubric: RubricDimension[]) => void; labels?: TeacherSettingsRubricCopy
}) {
  return <fieldset><legend>{labels?.legend ?? '评价标准（3—5项）'}</legend>{rubric.map((dimension, i) => <div className="teaching-rubric" key={dimension.id}>
    <label>{labels?.dimension(i + 1) ?? `维度 ${i + 1}`}<input className={learningControls.field} required value={dimension.title} onChange={(e) => onChange(rubric.map((d, j) => j === i ? { ...d, title: e.target.value } : d))} /></label>
    <label>{labels?.maxScore ?? '满分'}<input className={learningControls.field} type="number" min={1} max={1000} value={dimension.max_score} onChange={(e) => onChange(rubric.map((d, j) => j === i ? { ...d, max_score: Number(e.target.value) } : d))} /></label>
    {rubric.length > 3 && <button type="button" className={learningControls.textButton} onClick={() => onChange(rubric.filter((_, j) => j !== i))}>{labels?.remove ?? '移除'}</button>}
  </div>)}{rubric.length < 5 && <button type="button" className={learningControls.textButton} onClick={() => onChange([...rubric, { id: crypto.randomUUID(), title: '', max_score: 10 }])}>{labels?.add ?? '添加维度'}</button>}</fieldset>
}

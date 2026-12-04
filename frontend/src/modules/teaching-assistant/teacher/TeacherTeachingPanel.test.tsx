import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AppLocaleContext, type AppLocale } from '../../../i18n/appLocale'
import { PrivateQuerySessionContext } from '../../../query/privateQueryKey'
import type { SharedCourse } from '../../shared-knowledge'
import { TeacherTeachingPanel } from './TeacherTeachingPanel'
import * as api from '../teachingApi'

vi.mock('../teachingApi', () => ({
  getTeachingSettings: vi.fn(), listTeachingActivities: vi.fn(), getLearningSummary: vi.fn(),
  createTeachingActivity: vi.fn(), updateTeachingSettings: vi.fn(), getTeachingActivity: vi.fn(),
  updateTeachingActivity: vi.fn(), getTeachingSource: vi.fn(), runTeachingActivity: vi.fn(), publishTeachingActivity: vi.fn(),
}))
vi.mock('../../research-materials', async (original) => ({
  ...await original<object>(), listAgentMaterials: vi.fn().mockResolvedValue([]),
}))
afterEach(() => { cleanup(); vi.useRealTimers() })
const rubric = [{ id: 'a', title: '论点', max_score: 30 }, { id: 'b', title: '证据', max_score: 40 }, { id: 'c', title: '结构', max_score: 30 }]
const course = { id: 'course', name: '课堂研究', description: '', access: 'owner' as const, sharingEnabled: true, shareToken: null, readyDocumentCount: 0, documents: [] }
const session = { sessionId: 'teacher-session-a', user: { userId: 'teacher' } }
let queryClient: QueryClient

function teacherPanel(
  selectedCourse: SharedCourse = course,
  identity: typeof session | null = session,
  locale: AppLocale = 'zh-CN',
) {
  return (
    <QueryClientProvider client={queryClient}><AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
      <PrivateQuerySessionContext.Provider value={identity}>
        <TeacherTeachingPanel course={selectedCourse} />
      </PrivateQuerySessionContext.Provider>
    </AppLocaleContext.Provider></QueryClientProvider>
  )
}
beforeEach(() => {
  queryClient = new QueryClient()
  vi.clearAllMocks()
  vi.mocked(api.getTeachingSettings).mockResolvedValue({ course_id: 'course', version: 0, objectives: '', rubric })
  vi.mocked(api.listTeachingActivities).mockResolvedValue([])
  vi.mocked(api.getLearningSummary).mockResolvedValue({ sample_count: 0, issues: [], updated_at: null })
})

test('saves a lesson draft with the selected duration and objectives', async () => {
  render(teacherPanel())
  fireEvent.click(await screen.findByRole('button', { name: '新建备课' }))
  fireEvent.change(screen.getByLabelText('教学目标'), { target: { value: '比较沉默的两种解释' } })
  fireEvent.change(screen.getByLabelText('课时（分钟）'), { target: { value: '90' } })
  vi.mocked(api.createTeachingActivity).mockResolvedValue({ id: 'lesson', kind: 'lesson_plan', state: 'draft', version: 1, input: { objectives: '比较沉默的两种解释', duration_minutes: 90 }, shared_with_teacher: false, course_id: 'course', owner_user_id: 'teacher', created_at: '', updated_at: '' })
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }))
  await waitFor(() => expect(api.createTeachingActivity).toHaveBeenCalledWith('course', expect.objectContaining({ kind: 'lesson_plan', input: expect.objectContaining({ objectives: '比较沉默的两种解释', duration_minutes: 90 }) }), expect.any(String)))
  expect(await screen.findByText('草稿已保存')).toBeInTheDocument()
})

test('does not expose teacher controls to course readers', () => {
  render(teacherPanel({ ...course, access: 'reader' }))
  expect(screen.queryByRole('button', { name: '新建备课' })).not.toBeInTheDocument()
  expect(api.getTeachingSettings).not.toHaveBeenCalled()
})

test('course records are organized into lesson and assignment workspaces', async () => {
  const record = { course_id: 'course', owner_user_id: 'teacher', version: 1, shared_with_teacher: false, created_at: '2026-09-12T00:00:00Z', updated_at: '2026-09-12T00:00:00Z', state: 'draft' as const }
  vi.mocked(api.listTeachingActivities).mockResolvedValue([
    { ...record, id: 'lesson', kind: 'lesson_plan', input: { title: '社会观察教案' } },
    { ...record, id: 'assignment', kind: 'assignment_review', input: { title: '调查设计作业' } },
  ])
  render(teacherPanel())
  fireEvent.click(await screen.findByRole('button', { name: '教案文稿' }))
  const table = await screen.findByRole('table', { name: '教学记录列表' })
  expect(table).toHaveTextContent('社会观察教案')
  expect(table).not.toHaveTextContent('调查设计作业')
  fireEvent.click(screen.getByRole('button', { name: '作业管理' }))
  expect(screen.getByRole('table', { name: '教学记录列表' })).toHaveTextContent('调查设计作业')
  expect(screen.getByRole('table', { name: '教学记录列表' })).not.toHaveTextContent('社会观察教案')
})

const activity = (id: string, title: string, state: api.TeachingActivity['state'] = 'running'): api.TeachingActivity => ({
  id, kind: 'lesson_plan', state, version: 1, input: { title }, shared_with_teacher: false,
  course_id: course.id, owner_user_id: session.user.userId, created_at: '', updated_at: '',
})
const running = activity('running', '运行中的教案')
const ready = { ...running, version: 2, state: 'ready' as const }
const other = activity('other', '另一份教案', 'draft')

function pendingActivity() {
  let resolve!: (data: api.TeachingActivity) => void
  let reject!: (error: Error) => void
  const promise = new Promise<api.TeachingActivity>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

async function showRunning(records = [running]) {
  vi.mocked(api.listTeachingActivities).mockResolvedValue(records)
  vi.mocked(api.getTeachingSource).mockResolvedValue({ items: [] })
  const panel = render(teacherPanel())
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: /运行中的教案/ }))
  await act(async () => {})
  expect(screen.getByRole('heading', { name: '运行中的教案 · 执行中' })).toBeVisible()
  return panel
}

test('holds one poll during a slow response and aborts it when the teacher leaves', async () => {
  vi.useFakeTimers()
  const pending = pendingActivity()
  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running).mockReturnValueOnce(pending.promise)
  const panel = await showRunning()
  await advance(6500)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(2)
  const signal = vi.mocked(api.getTeachingActivity).mock.calls[1][1]
  expect(signal?.aborted).toBe(false)
  panel.unmount()
  expect(signal?.aborted).toBe(true)
  await act(async () => { pending.resolve(ready) })
  await advance(6500)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(2)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(1)
})

test('locale alone does not restart polling, but scope changes discard the old activity', async () => {
  vi.useFakeTimers()
  const old = pendingActivity()
  const newRead = pendingActivity()
  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running).mockReturnValueOnce(old.promise)
  const panel = await showRunning()
  await advance(2000)
  const signal = vi.mocked(api.getTeachingActivity).mock.calls[1][1]
  panel.rerender(teacherPanel(course, session, 'en-US'))
  await advance(4500)
  expect(signal?.aborted).toBe(false)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(2)

  // Even the same user must not resume a previous sign-in's selected activity.
  const newSession = { ...session, sessionId: 'teacher-session-b' }
  panel.rerender(teacherPanel(course, newSession, 'en-US'))
  expect(signal?.aborted).toBe(true)
  await act(async () => { old.resolve(ready) })
  await advance(4500)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(2)
  expect(screen.queryByLabelText('当前教学活动')).not.toBeInTheDocument()

  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running).mockReturnValueOnce(newRead.promise)
  fireEvent.click(screen.getByRole('button', { name: /运行中的教案/ }))
  await act(async () => {})
  await advance(2000)
  const secondSignal = vi.mocked(api.getTeachingActivity).mock.calls[3][1]
  panel.rerender(teacherPanel(course, null, 'en-US'))
  expect(secondSignal?.aborted).toBe(true)
  await act(async () => { newRead.resolve(ready) })
  await advance(4500)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(4)
  expect(screen.queryByLabelText('当前教学活动')).not.toBeInTheDocument()
})

test('keeps standalone owner forms usable without starting unauthorized activity polling', async () => {
  vi.useFakeTimers()
  vi.mocked(api.listTeachingActivities).mockResolvedValue([running])
  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running)
  vi.mocked(api.getTeachingSource).mockResolvedValue({ items: [] })
  render(teacherPanel(course, null))
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: /运行中的教案/ }))
  await act(async () => {})
  expect(screen.getByRole('heading', { name: '运行中的教案 · 执行中' })).toBeVisible()
  await advance(6500)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(1)
})

test('switching activities aborts the previous poll even if the transport completes late', async () => {
  vi.useFakeTimers()
  const pending = pendingActivity()
  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(other)
  await showRunning([running, other])
  await advance(2000)
  const signal = vi.mocked(api.getTeachingActivity).mock.calls[1][1]
  fireEvent.click(screen.getByRole('button', { name: /另一份教案/ }))
  await act(async () => {})
  expect(signal?.aborted).toBe(true)
  await act(async () => { pending.resolve(ready) })
  await advance(5500)
  expect(screen.getByRole('heading', { name: '另一份教案 · 草稿' })).toBeVisible()
  expect(screen.queryByRole('heading', { name: '运行中的教案 · 待复核' })).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(1)
})

test('a transient read keeps the old interval and a terminal response refreshes once', async () => {
  vi.useFakeTimers()
  const pending = pendingActivity()
  vi.mocked(api.getTeachingActivity)
    .mockResolvedValueOnce(running)
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error('短暂不可用'))
    .mockResolvedValueOnce(ready)
  await showRunning()
  await advance(5000)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(2)
  await act(async () => { pending.resolve(running) })
  await advance(1999)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(2)
  await advance(1)
  expect(screen.getByRole('alert')).toHaveTextContent('短暂不可用')
  await advance(2000)
  expect(screen.getByRole('heading', { name: '运行中的教案 · 待复核' })).toBeVisible()
  await advance(6000)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(4)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(2)
  expect(api.getLearningSummary).toHaveBeenCalledTimes(2)
})

test('a different record wins even when it and the obsolete status return in one React commit', async () => {
  vi.useFakeTimers()
  const obsolete = pendingActivity()
  const openNext = pendingActivity()
  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running).mockReturnValueOnce(obsolete.promise).mockReturnValueOnce(openNext.promise)
  await showRunning([running, other])
  await advance(2000)
  const oldSignal = vi.mocked(api.getTeachingActivity).mock.calls[1][1]
  fireEvent.click(screen.getByRole('button', { name: /另一份教案/ }))
  await act(async () => {
    openNext.resolve(other)
    obsolete.resolve(ready)
  })
  expect(screen.getByRole('heading', { name: '另一份教案 · 草稿' })).toBeVisible()
  expect(oldSignal?.aborted).toBe(true)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(1)
  await advance(6000)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(3)
})

test('a failed switch keeps the original record and resumes its polling once', async () => {
  vi.useFakeTimers()
  const obsolete = pendingActivity()
  const failedOpen = pendingActivity()
  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running).mockReturnValueOnce(obsolete.promise)
    .mockReturnValueOnce(failedOpen.promise).mockResolvedValueOnce(ready)
  await showRunning([running, other])
  await advance(2000)
  const oldSignal = vi.mocked(api.getTeachingActivity).mock.calls[1][1]
  fireEvent.click(screen.getByRole('button', { name: /另一份教案/ }))
  expect(oldSignal?.aborted).toBe(true)
  await advance(4500)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(3)
  await act(async () => {
    failedOpen.reject(new Error('无法打开该教案'))
    obsolete.reject(new Error('不显示已取消的检查'))
  })
  expect(screen.getByRole('heading', { name: '运行中的教案 · 执行中' })).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent('无法打开该教案')
  expect(screen.getByRole('alert')).not.toHaveTextContent('不显示已取消的检查')
  await advance(1999)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(3)
  await advance(1)
  expect(api.getTeachingActivity).toHaveBeenLastCalledWith(running.id, expect.any(AbortSignal))
  expect(screen.getByRole('heading', { name: '运行中的教案 · 待复核' })).toBeVisible()
  await advance(6000)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(4)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(2)
  expect(api.getLearningSummary).toHaveBeenCalledTimes(2)
})

test('opening the same running record again neither cancels its status nor replaces a newer terminal version', async () => {
  vi.useFakeTimers()
  const currentPoll = pendingActivity()
  const repeatedOpen = pendingActivity()
  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running).mockReturnValueOnce(currentPoll.promise)
    .mockReturnValueOnce(repeatedOpen.promise)
  await showRunning()
  await advance(2000)
  const statusSignal = vi.mocked(api.getTeachingActivity).mock.calls[1][1]
  fireEvent.click(screen.getByRole('button', { name: /运行中的教案/ }))
  fireEvent.click(screen.getByRole('button', { name: /运行中的教案/ }))
  expect(statusSignal?.aborted).toBe(false)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(3)
  await act(async () => {
    currentPoll.resolve(ready)
    repeatedOpen.resolve(running)
  })
  expect(screen.getByRole('heading', { name: '运行中的教案 · 待复核' })).toBeVisible()
  await advance(6200)
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(3)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(2)
  expect(api.getLearningSummary).toHaveBeenCalledTimes(2)
})

test('leaving the classroom view during a switch aborts both and late results do not reopen a record', async () => {
  vi.useFakeTimers()
  const obsolete = pendingActivity()
  const openNext = pendingActivity()
  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running).mockReturnValueOnce(obsolete.promise).mockReturnValueOnce(openNext.promise)
  await showRunning([running, other])
  await advance(2000)
  fireEvent.click(screen.getByRole('button', { name: /另一份教案/ }))
  const [, statusSignal] = vi.mocked(api.getTeachingActivity).mock.calls[1]
  const [, selectionSignal] = vi.mocked(api.getTeachingActivity).mock.calls[2]
  expect(statusSignal?.aborted).toBe(true)
  expect(selectionSignal?.aborted).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '教学总览' }))
  expect(selectionSignal?.aborted).toBe(true)
  await act(async () => {
    obsolete.resolve(ready)
    openNext.resolve(other)
  })
  await advance(6200)
  expect(screen.queryByLabelText('当前教学活动')).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(3)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(1)
})

test('rapid changes keep the latest explicit selection, not an earlier failure', async () => {
  vi.useFakeTimers()
  const slowMiddle = pendingActivity()
  const newest = pendingActivity()
  const third = activity('third', '第三份教案', 'draft')
  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running).mockReturnValueOnce(slowMiddle.promise).mockReturnValueOnce(newest.promise)
  await showRunning([running, other, third])
  fireEvent.click(screen.getByRole('button', { name: /另一份教案/ }))
  const firstSignal = vi.mocked(api.getTeachingActivity).mock.calls[1][1]
  fireEvent.click(screen.getByRole('button', { name: /第三份教案/ }))
  expect(firstSignal?.aborted).toBe(true)
  await act(async () => {
    newest.resolve(third)
    slowMiddle.reject(new Error('旧选项不应报错'))
  })
  expect(screen.getByRole('heading', { name: '第三份教案 · 草稿' })).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(3)
})

test('revision and evidence commands still load the chosen activity and its source', async () => {
  vi.useFakeTimers()
  const revised = { ...other, source_activity_id: 'first-version' }
  const original = activity('first-version', '第一版教案', 'draft')
  const assignment = { ...activity('evidence-work', '证据作业', 'reviewed'), kind: 'assignment_review' as const }
  vi.mocked(api.getLearningSummary).mockResolvedValue({
    sample_count: 1,
    issues: [{ description: '样例问题', evidence: ['已发布样例'], activity_ids: [assignment.id] }],
  })
  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running).mockResolvedValueOnce(revised)
    .mockResolvedValueOnce(original).mockResolvedValueOnce(assignment)
  await showRunning([running, revised])
  fireEvent.click(screen.getByRole('button', { name: /另一份教案/ }))
  await act(async () => {})
  expect(screen.getByRole('heading', { name: '另一份教案 · 草稿' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '查看上一版' }))
  await act(async () => {})
  expect(screen.getByRole('heading', { name: '第一版教案 · 草稿' })).toBeVisible()
  expect(api.getTeachingSource).toHaveBeenLastCalledWith(original.id, expect.any(AbortSignal))
  fireEvent.click(screen.getByRole('button', { name: '打开依据作业' }))
  await act(async () => {})
  expect(screen.getByRole('heading', { name: '证据作业 · 已复核' })).toBeVisible()
  expect(api.getTeachingSource).toHaveBeenLastCalledWith(assignment.id, expect.any(AbortSignal))
})


function sourceBody(label: string): api.TeachingSource {
  return { items: [{ title: label + '原文', segments: [
    { segment_id: 'first', text: label + '第一段正文' },
    { segment_id: 'second', text: label + '第二段正文' },
  ] }] }
}

function citedActivity(id: string, title: string, kind: 'assignment_review' | 'lesson_plan' = 'assignment_review'): api.TeachingActivity {
  const citations = [
    { title: id + '资料', quote: id + '第一段引文', segment_id: 'first' },
    { title: id + '资料', quote: id + '第二段引文', segment_id: 'second' },
  ]
  return {
    ...activity(id, title, 'ready'), kind, input: { title, rubric },
    result: kind === 'lesson_plan'
      ? { citations }
      : { suggested_scores: [{ dimension_id: 'a', score: 25, rationale: '示例反馈', citations }] },
  }
}

function pendingSource() {
  let resolve!: (data: api.TeachingSource) => void
  let reject!: (error: Error) => void
  const promise = new Promise<api.TeachingSource>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

async function showCitedRecords(first: api.TeachingActivity, second?: api.TeachingActivity) {
  vi.mocked(api.listTeachingActivities).mockResolvedValue(second ? [first, second] : [first])
  vi.mocked(api.getTeachingActivity).mockImplementation(async (id) => second && id === second.id ? second : first)
  const panel = render(teacherPanel())
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(first.input.title!) }))
  await screen.findByRole('heading', { name: first.input.title + ' · 待复核' })
  await waitFor(() => expect(screen.queryByText('正在处理教学记录…')).not.toBeInTheDocument())
  return panel
}

test('a late assignment citation cannot replace the selected assignment’s original or mobile tab', async () => {
  const first = citedActivity('甲', '原作业记录')
  const second = citedActivity('乙', '所选作业记录')
  const obsolete = pendingSource()
  vi.mocked(api.getTeachingSource).mockResolvedValueOnce(sourceBody('甲初始')).mockReturnValueOnce(obsolete.promise)
    .mockResolvedValueOnce(sourceBody('乙当前'))
  await showCitedRecords(first, second)
  const button = screen.getByRole('button', { name: /甲第一段引文.*查看原文/ })
  button.focus()
  fireEvent.click(button)
  const oldSignal = vi.mocked(api.getTeachingSource).mock.calls[1][1]
  fireEvent.click(screen.getByRole('button', { name: /所选作业记录/ }))
  expect(await screen.findByText('乙当前第一段正文')).toBeVisible()
  await act(async () => { obsolete.resolve(sourceBody('甲迟到')) })

  expect(screen.getByRole('heading', { name: '所选作业记录 · 待复核' })).toBeVisible()
  expect(screen.getByText('乙当前第一段正文')).toBeVisible()
  expect(screen.queryByText('甲迟到第一段正文')).not.toBeInTheDocument()
  expect(screen.getByRole('tab', { name: '反馈复核' })).toHaveAttribute('aria-selected', 'true')
  expect(oldSignal?.aborted).toBe(true)
  expect(api.getTeachingSource).toHaveBeenCalledTimes(3)
})

test('a switched record never shows the old original, alert or busy completion while its source is pending', async () => {
  const first = citedActivity('甲', '原作业记录')
  const second = citedActivity('乙', '所选作业记录')
  const obsolete = pendingSource()
  const current = pendingSource()
  vi.mocked(api.getTeachingSource).mockResolvedValueOnce(sourceBody('甲初始')).mockReturnValueOnce(obsolete.promise)
    .mockReturnValueOnce(current.promise)
  await showCitedRecords(first, second)
  fireEvent.click(screen.getByRole('button', { name: /甲第一段引文.*查看原文/ }))
  const oldSignal = vi.mocked(api.getTeachingSource).mock.calls[1][1]
  fireEvent.click(screen.getByRole('button', { name: /所选作业记录/ }))
  expect(await screen.findByRole('heading', { name: '所选作业记录 · 待复核' })).toBeVisible()
  expect(screen.queryByText('甲初始第一段正文')).not.toBeInTheDocument()
  await act(async () => { obsolete.reject(new Error('不再属于所选记录的错误')) })
  expect(screen.queryByText('不再属于所选记录的错误')).not.toBeInTheDocument()
  expect(screen.getByText('正在处理教学记录…')).toBeVisible()
  expect(screen.getByRole('button', { name: '保存反馈' })).toBeDisabled()
  expect(oldSignal?.aborted).toBe(true)

  await act(async () => { current.reject(new Error('当前作业的原文暂时不可读')) })
  expect(screen.getByRole('alert')).toHaveTextContent('当前作业的原文暂时不可读')
  expect(screen.queryByText('甲初始第一段正文')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '保存反馈' })).toBeEnabled()
  expect(api.getTeachingSource).toHaveBeenCalledTimes(3)
})

test('a newer lesson citation owns the destination and keeps the focused citation', async () => {
  const lesson = citedActivity('教案', '已完成的教案记录', 'lesson_plan')
  const obsolete = pendingSource()
  const current = pendingSource()
  vi.mocked(api.getTeachingSource).mockResolvedValueOnce(sourceBody('初始')).mockReturnValueOnce(obsolete.promise)
    .mockReturnValueOnce(current.promise)
  await showCitedRecords(lesson)
  fireEvent.click(screen.getByRole('button', { name: /第一段引文/ }))
  const oldSignal = vi.mocked(api.getTeachingSource).mock.calls[1][1]
  const latestButton = screen.getByRole('button', { name: /第二段引文/ })
  latestButton.focus()
  fireEvent.click(latestButton)
  await act(async () => { current.resolve(sourceBody('新')) })
  expect(screen.getByText('新第二段正文').closest('[data-segment-id]')).toHaveAttribute('aria-current', 'location')
  await act(async () => { obsolete.resolve(sourceBody('旧')) })
  expect(screen.getByText('新第二段正文').closest('[data-segment-id]')).toHaveAttribute('aria-current', 'location')
  expect(screen.queryByText('旧第一段正文')).not.toBeInTheDocument()
  expect(latestButton).toHaveFocus()
  expect(oldSignal?.aborted).toBe(true)
  expect(api.getTeachingSource).toHaveBeenCalledTimes(3)
})

test('manual citation supersedes unfinished source hydration for the same selected record', async () => {
  const first = citedActivity('乙', '所选作业记录')
  const initial = pendingSource()
  const manual = pendingSource()
  vi.mocked(api.listTeachingActivities).mockResolvedValue([first])
  vi.mocked(api.getTeachingActivity).mockResolvedValue(first)
  vi.mocked(api.getTeachingSource).mockReturnValueOnce(initial.promise).mockReturnValueOnce(manual.promise)
  render(teacherPanel())
  fireEvent.click(await screen.findByRole('button', { name: /所选作业记录/ }))
  const citation = await screen.findByRole('button', { name: /乙第二段引文.*查看原文/ })
  const firstSignal = vi.mocked(api.getTeachingSource).mock.calls[0][1]
  fireEvent.click(citation)
  expect(firstSignal?.aborted).toBe(true)
  await act(async () => { manual.resolve(sourceBody('手点原文')) })
  expect(screen.getByText('手点原文第二段正文').closest('[data-segment-id]')).toHaveAttribute('aria-current', 'location')
  await act(async () => { initial.resolve(sourceBody('默认旧原文')) })
  expect(screen.queryByText('默认旧原文第一段正文')).not.toBeInTheDocument()
  expect(screen.getByText('手点原文第二段正文').closest('[data-segment-id]')).toHaveAttribute('aria-current', 'location')
  expect(screen.getByRole('tab', { name: '作业原文' })).toHaveAttribute('aria-selected', 'true')
  expect(api.getTeachingSource).toHaveBeenCalledTimes(2)
})

test('same-user new session retires the source request without showing a late error', async () => {
  const record = citedActivity('甲', '原作业记录')
  const obsolete = pendingSource()
  vi.mocked(api.getTeachingSource).mockResolvedValueOnce(sourceBody('甲初始')).mockReturnValueOnce(obsolete.promise)
  const panel = await showCitedRecords(record)
  fireEvent.click(screen.getByRole('button', { name: /甲第一段引文.*查看原文/ }))
  const oldSignal = vi.mocked(api.getTeachingSource).mock.calls[1][1]
  panel.rerender(teacherPanel(course, { ...session, sessionId: 'teacher-session-b' }))
  expect(oldSignal?.aborted).toBe(true)
  await act(async () => { obsolete.reject(new Error('旧会话失败不应显示')) })
  expect(screen.queryByLabelText('当前教学活动')).not.toBeInTheDocument()
  expect(screen.queryByText('旧会话失败不应显示')).not.toBeInTheDocument()
})

test('an ordinary assignment citation still opens the original tab and anchors the clicked source', async () => {
  const record = citedActivity('甲', '原作业记录')
  vi.mocked(api.getTeachingSource).mockResolvedValueOnce(sourceBody('甲初始')).mockResolvedValueOnce(sourceBody('甲当前'))
  await showCitedRecords(record)
  const button = screen.getByRole('button', { name: /甲第二段引文.*查看原文/ })
  button.focus()
  fireEvent.click(button)
  expect((await screen.findByText('甲当前第二段正文')).closest('[data-segment-id]')).toHaveAttribute('aria-current', 'location')
  expect(screen.getByRole('tab', { name: '作业原文' })).toHaveAttribute('aria-selected', 'true')
  expect(button).toHaveFocus()
  expect(api.getTeachingSource).toHaveBeenCalledTimes(2)
})

test('the English assignment queue and review translate controls without changing feedback or requests', async () => {
  const record = citedActivity('assignment', '保留课程作业的标题')
  vi.mocked(api.listTeachingActivities).mockResolvedValue([record])
  vi.mocked(api.getTeachingActivity).mockResolvedValue(record)
  vi.mocked(api.getTeachingSource).mockResolvedValue(sourceBody('证据'))
  vi.mocked(api.updateTeachingActivity)
    .mockRejectedValueOnce(new Error('原样显示的后端冲突说明'))
    .mockResolvedValueOnce({ ...record, version: 2, state: 'reviewed' })
  vi.mocked(api.publishTeachingActivity).mockResolvedValue({ ...record, version: 3, state: 'published' })
  render(teacherPanel(course, session, 'en-US'))
  fireEvent.click(await screen.findByRole('button', { name: 'Assignments' }))
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search assignments' }), { target: { value: 'no matching title' } })
  expect(screen.getByText('No matching assignments.')).toBeVisible()
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search assignments' }), { target: { value: '保留' } })
  fireEvent.click(screen.getByRole('button', { name: 'Open assignment' }))
  expect(await screen.findByRole('heading', { name: '保留课程作业的标题 · Ready for review' })).toBeVisible()
  expect(screen.getByText('示例反馈', { selector: 'p' })).toBeVisible()
  expect(screen.getByRole('button', { name: /assignment第一段引文.*Open original/ })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Publish feedback' })).toBeDisabled()

  fireEvent.change(screen.getByLabelText(/^Feedback for the student/), { target: { value: '保留老师手写反馈' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save feedback' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('There was a problem with this assignment: 原样显示的后端冲突说明')
  expect(screen.getByLabelText(/^Feedback for the student/)).toHaveValue('保留老师手写反馈')
  expect(screen.queryByText('Feedback saved.')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Publish feedback' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }))
  expect(await screen.findByText('Review complete. You can publish feedback now.')).toBeVisible()
  const requestBody = {
    version: 1, teacher_scores: record.result?.suggested_scores,
    teacher_feedback: '保留老师手写反馈',
  }
  expect(api.updateTeachingActivity).toHaveBeenNthCalledWith(1, record.id, { ...requestBody, reviewed: false })
  expect(api.updateTeachingActivity).toHaveBeenNthCalledWith(2, record.id, { ...requestBody, reviewed: true })
  fireEvent.click(screen.getByRole('button', { name: 'Publish feedback' }))
  expect(await screen.findByRole('heading', { name: '保留课程作业的标题 · Published' })).toBeVisible()
  expect(api.publishTeachingActivity).toHaveBeenCalledWith(record.id, { version: 2 })
  expect(screen.getByLabelText(/^Feedback for the student/)).toBeDisabled()
})


test.each(['', '服务器上已保存的旧反馈'])('initializes review fields before the first edit, with saved feedback %j', async (priorFeedback) => {
  const first = citedActivity('first-review', '第一份作业')
  const second = citedActivity('second-review', '下一份作业')
  first.result = { ...first.result, teacher_feedback: priorFeedback }
  second.result = { ...second.result, teacher_feedback: '这份作业自己的反馈' }
  const selecting = pendingActivity()
  const source = pendingSource()
  const feedback = '保留老师刚开始输入的反馈'
  const saved = { ...first, version: 2, result: { ...first.result, teacher_feedback: feedback } }
  const title = first.input.title!
  vi.mocked(api.listTeachingActivities).mockResolvedValue([first, second])
  vi.mocked(api.getTeachingActivity).mockReturnValueOnce(selecting.promise).mockResolvedValueOnce(second)
  vi.mocked(api.getTeachingSource).mockReturnValueOnce(source.promise).mockResolvedValueOnce({ items: [] })
  vi.mocked(api.updateTeachingActivity).mockRejectedValueOnce(new Error('复核版本已变化')).mockResolvedValueOnce(saved)
  render(teacherPanel(course, session, 'en-US'))
  fireEvent.click(await screen.findByRole('button', { name: 'Assignments' }))
  const openFirst = screen.getAllByRole('button', { name: 'Open assignment' })[0]
  const label = /^Feedback for the student/
  let observer!: MutationObserver
  const firstEdit = new Promise<{ score: string; initialFeedback: string }>((resolve) => {
    observer = new MutationObserver(() => {
      const field = screen.queryByLabelText<HTMLTextAreaElement>(label)
      if (!field) return
      observer.disconnect()
      const score = screen.getByRole<HTMLInputElement>('spinbutton').value
      const initialFeedback = field.value
      fireEvent.change(field, { target: { value: feedback } })
      resolve({ score, initialFeedback })
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  try {
    fireEvent.click(openFirst)
    selecting.resolve(first)
    expect(await firstEdit).toEqual({ score: '25', initialFeedback: priorFeedback })
    expect(screen.getByRole('heading', { name: title + ' · Ready for review' })).toBeVisible()
    expect(screen.getByLabelText(label)).toHaveValue(feedback)
    const save = screen.getByRole('button', { name: 'Save feedback' })
    expect(save).toBeDisabled()
    await act(async () => { source.resolve({ items: [] }) })
    expect(save).toBeEnabled()
    fireEvent.click(save)
    expect(await screen.findByRole('alert')).toHaveTextContent('复核版本已变化')
    expect(screen.getByLabelText(label)).toHaveValue(feedback)
    fireEvent.click(save)
    expect(await screen.findByText('Feedback saved.')).toBeVisible()
    expect(screen.getByLabelText(label)).toHaveValue(feedback)
    const payload = { version: 1, teacher_scores: first.result?.suggested_scores, teacher_feedback: feedback, reviewed: false }
    expect(api.updateTeachingActivity).toHaveBeenNthCalledWith(1, first.id, payload)
    expect(api.updateTeachingActivity).toHaveBeenNthCalledWith(2, first.id, payload)

    fireEvent.click(screen.getByRole('button', { name: 'Assignments' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Open assignment' })[1])
    expect(await screen.findByRole('heading', { name: '下一份作业 · Ready for review' })).toBeVisible()
    expect(screen.getByLabelText(label)).toHaveValue('这份作业自己的反馈')
    expect(api.updateTeachingActivity).toHaveBeenCalledTimes(2)
  } finally { observer.disconnect() }
})

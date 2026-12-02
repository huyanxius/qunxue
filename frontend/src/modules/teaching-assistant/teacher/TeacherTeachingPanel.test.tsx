import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

function teacherPanel(
  selectedCourse: SharedCourse = course,
  identity: typeof session | null = session,
  locale: AppLocale = 'zh-CN',
) {
  return (
    <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
      <PrivateQuerySessionContext.Provider value={identity}>
        <TeacherTeachingPanel course={selectedCourse} />
      </PrivateQuerySessionContext.Provider>
    </AppLocaleContext.Provider>
  )
}
beforeEach(() => {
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

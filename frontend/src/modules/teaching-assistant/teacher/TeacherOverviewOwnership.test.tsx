import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { privateQueryPrefix, PrivateQuerySessionContext } from '../../../query/privateQueryKey'
import { addResearchLibraryMaterial, listAgentMaterials, prepareAgentMaterialContext, type ResearchMaterial } from '../../research-materials'
import type { SharedCourse } from '../../shared-knowledge'
import * as api from '../teachingApi'
import { TeacherTeachingPanel } from './TeacherTeachingPanel'

vi.mock('../teachingApi', () => ({
  createTeachingActivity: vi.fn(), getLearningSummary: vi.fn(), getTeachingActivity: vi.fn(),
  getTeachingSettings: vi.fn(), getTeachingSource: vi.fn(), listTeachingActivities: vi.fn(),
  publishTeachingActivity: vi.fn(), runTeachingActivity: vi.fn(), updateTeachingActivity: vi.fn(),
  updateTeachingSettings: vi.fn(),
}))
vi.mock('../../research-materials', async (original) => ({
  ...await original<object>(), addResearchLibraryMaterial: vi.fn(), listAgentMaterials: vi.fn(),
  prepareAgentMaterialContext: vi.fn(),
}))

const course = { id: 'course-a', name: '访谈课堂', description: '', access: 'owner' as const, sharingEnabled: false,
  shareToken: null, readyDocumentCount: 0, documents: [] }
const session = { sessionId: 'session-a', user: { userId: 'teacher-a' } }
const lesson = (id: string, title: string): api.TeachingActivity => ({
  id, course_id: course.id, owner_user_id: session.user.userId, kind: 'lesson_plan', state: 'draft', version: 1,
  input: { title }, shared_with_teacher: false, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
})
const old = lesson('lesson-old', '已有访谈问题')
const saved = lesson('lesson-new', '保存后的访谈问题')
const summary = (sample_count: number): api.LearningSummary => ({ sample_count, issues: [], updated_at: null })
const material = (materialId: string, filename: string): ResearchMaterial => ({
  materialId, filename, taskId: 'task', mediaType: 'text/plain', sizeBytes: 12, version: 1, parseVersion: 1,
  status: 'ready', segmentCount: 1, updatedAt: '2026-12-01T00:00:00Z', errorCode: null,
})
const firstMaterial = material('first', '可选讲义.txt')
const failure = '个人材料暂时无法读取'
let queryClient: QueryClient

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function panel(selected: SharedCourse = course, identity: typeof session | null = session) {
  return <QueryClientProvider client={queryClient}><PrivateQuerySessionContext.Provider value={identity}>
    <TeacherTeachingPanel course={selected} />
  </PrivateQuerySessionContext.Provider></QueryClientProvider>
}
function openForm() { fireEvent.click(screen.getByRole('button', { name: '新建备课' })) }
function closeForm() { fireEvent.click(screen.getByRole('button', { name: '教学总览' })) }
function history() { return within(screen.getByRole('region', { name: '教学活动历史' })) }
function materialChoices() { return within(screen.getByRole('group', { name: '本次个人材料' })) }
function lastMaterialSignal() { return vi.mocked(listAgentMaterials).mock.lastCall?.[0] }

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 3, retryDelay: 0, staleTime: 30_000 } },
  })
  vi.resetAllMocks()
  vi.mocked(api.getTeachingSettings).mockResolvedValue({ course_id: course.id, version: 2, objectives: '原课程教学目标', rubric: [] })
  vi.mocked(api.listTeachingActivities).mockResolvedValue([old])
  vi.mocked(api.getLearningSummary).mockResolvedValue(summary(3))
  vi.mocked(listAgentMaterials).mockResolvedValue([firstMaterial])
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

test('reads teaching data on entry, but private materials only on first use in this course and session', async () => {
  render(panel())
  expect(await history().findByRole('button', { name: /已有访谈问题/ })).toBeVisible()
  expect(await screen.findByText('原课程教学目标')).toBeVisible()
  expect(screen.getByText(/当前样本 3 份/)).toBeVisible()
  expect(api.getTeachingSettings).toHaveBeenCalledTimes(1)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(1)
  expect(api.getLearningSummary).toHaveBeenCalledTimes(1)
  expect(listAgentMaterials).not.toHaveBeenCalled()

  openForm()
  expect(await materialChoices().findByRole('checkbox', { name: '可选讲义.txt' })).toBeVisible()
  expect(lastMaterialSignal()).toBeInstanceOf(AbortSignal)
  closeForm()
  fireEvent.click(screen.getByRole('button', { name: '批改作业' }))
  expect(await materialChoices().findByRole('checkbox', { name: '可选讲义.txt' })).toBeVisible()
  expect(listAgentMaterials).toHaveBeenCalledTimes(1)
  expect(api.getTeachingSettings).toHaveBeenCalledTimes(1)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(1)
  expect(api.getLearningSummary).toHaveBeenCalledTimes(1)
})


test.each([
  ['switching course', { ...course, id: 'course-b' }, session, true],
  ['signing into a new session', course, { ...session, sessionId: 'session-b' }, true],
  ['changing account', course, { sessionId: 'session-b', user: { userId: 'teacher-b' } }, true],
  ['losing owner access', { ...course, access: 'reader' }, session, false],
] as const)('%s cancels all three abandoned overview requests without showing their late data', async (_, nextCourse, nextSession, stillOwner) => {
  const oldSettings = deferred<api.TeachingSettings>()
  const oldItems = deferred<api.TeachingActivity[]>()
  const oldSummary = deferred<api.LearningSummary>()
  const late = lesson('late-overview', '上一课堂迟到的教案')
  const historyMarker = lesson('current-overview', '新教学工作区教案')
  vi.mocked(api.getTeachingSettings).mockReturnValueOnce(oldSettings.promise)
    .mockResolvedValue({ course_id: nextCourse.id, version: 2, objectives: '新教学工作区目标', rubric: [] })
  vi.mocked(api.listTeachingActivities).mockReturnValueOnce(oldItems.promise).mockResolvedValue([historyMarker])
  vi.mocked(api.getLearningSummary).mockReturnValueOnce(oldSummary.promise).mockResolvedValue(summary(7))

  const mounted = render(panel())
  const overviewSignals = () => [api.getTeachingSettings, api.listTeachingActivities, api.getLearningSummary]
    .map((request) => vi.mocked(request).mock.lastCall?.[1])
  const oldSignals = overviewSignals()
  const activeSignal = oldSignals[0]
  expect(activeSignal).toBeInstanceOf(AbortSignal)
  expect(activeSignal?.aborted).toBe(false)
  expect(oldSignals).toEqual([activeSignal, activeSignal, activeSignal])

  mounted.rerender(panel(nextCourse, nextSession))
  expect(activeSignal?.aborted).toBe(true)
  if (stillOwner) {
    expect(await history().findByRole('button', { name: /新教学工作区教案/ })).toBeVisible()
    const currentSignals = overviewSignals()
    expect(currentSignals[0]).toBeInstanceOf(AbortSignal)
    expect(currentSignals[0]).not.toBe(activeSignal)
    expect(currentSignals[0]?.aborted).toBe(false)
    expect(currentSignals).toEqual([currentSignals[0], currentSignals[0], currentSignals[0]])
    expect(screen.getByText(/当前样本 7 份/)).toBeVisible()
  } else {
    expect(screen.queryByRole('region', { name: '教师教学工作区' })).not.toBeInTheDocument()
    expect(api.getTeachingSettings).toHaveBeenCalledOnce()
    expect(api.listTeachingActivities).toHaveBeenCalledOnce()
    expect(api.getLearningSummary).toHaveBeenCalledOnce()
  }
  // A transport may resolve even if cancellation was requested; keep the stale-state fence.
  await act(async () => {
    oldSettings.resolve({ course_id: course.id, version: 1, objectives: '上一课堂迟到的目标', rubric: [] })
    oldItems.resolve([late])
    oldSummary.resolve(summary(4))
  })
  expect(screen.queryByText('上一课堂迟到的目标')).not.toBeInTheDocument()
  expect(screen.queryByText('上一课堂迟到的教案')).not.toBeInTheDocument()
  expect(screen.queryByText(/当前样本 4 份/)).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('a personal failure is local to the open form, and retry keeps the typed draft and teaching data', async () => {
  vi.mocked(listAgentMaterials).mockRejectedValueOnce(new Error(failure))
  render(panel())
  await history().findByRole('button', { name: /已有访谈问题/ })
  openForm()
  fireEvent.change(screen.getByRole('textbox', { name: '主题' }), { target: { value: '不要动这份草稿' } })
  expect(await materialChoices().findByRole('alert')).toHaveTextContent(failure)
  expect(history().getByRole('button', { name: /已有访谈问题/ })).toBeVisible()
  expect(screen.getByText(/当前样本 3 份/)).toBeVisible()
  fireEvent.click(materialChoices().getByRole('button', { name: '重试读取个人材料' }))
  expect(await materialChoices().findByRole('checkbox', { name: '可选讲义.txt' })).toBeVisible()
  expect(materialChoices().queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: '主题' })).toHaveValue('不要动这份草稿')
  expect(listAgentMaterials).toHaveBeenCalledTimes(2)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(1)
  expect(api.createTeachingActivity).not.toHaveBeenCalled()
})

test('a teaching read failure stays visible and does not turn into a private picker error', async () => {
  vi.mocked(api.listTeachingActivities).mockRejectedValueOnce(new Error('课程活动暂时无法读取'))
  render(panel())
  expect(await screen.findByRole('alert')).toHaveTextContent('课程活动暂时无法读取')
  expect(await screen.findByText('原课程教学目标')).toBeVisible()
  openForm()
  expect(await materialChoices().findByRole('checkbox', { name: '可选讲义.txt' })).toBeVisible()
  expect(materialChoices().queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('alert')).toHaveTextContent('课程活动暂时无法读取')
})

test('closing a form aborts the private read, and a late response cannot fill the next form', async () => {
  const pending = deferred<ResearchMaterial[]>()
  vi.mocked(listAgentMaterials).mockReturnValueOnce(pending.promise)
  render(panel())
  await history().findByRole('button', { name: /已有访谈问题/ })
  openForm()
  const abandoned = lastMaterialSignal()
  expect(abandoned?.aborted).toBe(false)
  closeForm()
  expect(abandoned?.aborted).toBe(true)
  await act(async () => { pending.resolve([material('late', '已关闭表单的资料.txt')]) })
  openForm()
  expect(await materialChoices().findByRole('checkbox', { name: '可选讲义.txt' })).toBeVisible()
  expect(materialChoices().queryByRole('checkbox', { name: '已关闭表单的资料.txt' })).not.toBeInTheDocument()
  expect(listAgentMaterials).toHaveBeenCalledTimes(2)
})

test.each([
  ['切课', { ...course, id: 'course-b' }, session],
  ['同用户的新登录', course, { ...session, sessionId: 'session-b' }],
  ['切账户', course, { sessionId: 'session-b', user: { userId: 'teacher-b' } }],
  ['退出', course, null],
] as const)('%s aborts the obsolete private read without opening or populating a new form', async (_, changedCourse, changedSession) => {
  const pending = deferred<ResearchMaterial[]>()
  vi.mocked(listAgentMaterials).mockReturnValueOnce(pending.promise)
  const rendered = render(panel())
  await history().findByRole('button', { name: /已有访谈问题/ })
  openForm()
  const abandoned = lastMaterialSignal()
  expect(abandoned?.aborted).toBe(false)
  rendered.rerender(panel(changedCourse, changedSession))
  expect(abandoned?.aborted).toBe(true)
  await act(async () => { pending.resolve([material('late', '旧会话的资料.txt')]) })
  expect(screen.queryByRole('group', { name: '本次个人材料' })).not.toBeInTheDocument()
  expect(listAgentMaterials).toHaveBeenCalledTimes(1)
  openForm()
  if (changedSession) {
    expect(await materialChoices().findByRole('checkbox', { name: '可选讲义.txt' })).toBeVisible()
    expect(listAgentMaterials).toHaveBeenCalledTimes(2)
  } else {
    expect(listAgentMaterials).toHaveBeenCalledTimes(1)
  }
  expect(materialChoices().queryByRole('checkbox', { name: '旧会话的资料.txt' })).not.toBeInTheDocument()
  expect(api.createTeachingActivity).not.toHaveBeenCalled()
})

test('an upload finishing before the first private list stays selected and is not duplicated', async () => {
  const pending = deferred<ResearchMaterial[]>()
  vi.mocked(listAgentMaterials).mockReturnValueOnce(pending.promise)
  vi.mocked(prepareAgentMaterialContext).mockResolvedValue({ task_id: 'task', conversation_id: 'conversation' })
  const uploaded = material('upload', '上传完成.txt')
  vi.mocked(addResearchLibraryMaterial).mockResolvedValue(uploaded)
  render(panel())
  await history().findByRole('button', { name: /已有访谈问题/ })
  openForm()
  fireEvent.change(materialChoices().getByLabelText('上传讲义或作业'), { target: { files: [new File(['资料'], '上传完成.txt')] } })
  expect(await materialChoices().findByRole('checkbox', { name: '上传完成.txt' })).toBeChecked()
  await act(async () => { pending.resolve([{ ...uploaded, status: 'processing' }, firstMaterial]) })
  expect(materialChoices().getByRole('checkbox', { name: '上传完成.txt' })).toBeChecked()
  expect(materialChoices().getAllByRole('checkbox')).toHaveLength(2)
  expect(materialChoices().getByRole('checkbox', { name: '上传完成.txt' })).toBeEnabled()
})

test.each([false, true])('an older initial read cannot replace teaching state after a saved draft (generate: %s)', async (generate) => {
  const pendingItems = deferred<api.TeachingActivity[]>()
  const pendingSummary = deferred<api.LearningSummary>()
  const pendingRun = deferred<api.TeachingActivity>()
  vi.mocked(api.listTeachingActivities).mockReturnValueOnce(pendingItems.promise).mockResolvedValue([saved, old])
  vi.mocked(api.getLearningSummary).mockReturnValueOnce(pendingSummary.promise).mockResolvedValue(summary(4))
  vi.mocked(api.createTeachingActivity).mockResolvedValue(saved)
  vi.mocked(api.runTeachingActivity).mockReturnValue(pendingRun.promise)
  render(panel())
  openForm()
  fireEvent.change(screen.getByRole('textbox', { name: '主题' }), { target: { value: saved.input.title } })
  fireEvent.change(screen.getByRole('textbox', { name: '教学目标' }), { target: { value: '合成的新目标' } })
  fireEvent.click(screen.getByRole('button', { name: generate ? '保存并生成' : '保存草稿' }))
  expect(await screen.findByRole('heading', { name: '保存后的访谈问题 · 草稿' })).toBeVisible()
  if (generate) {
    // The write was accepted but the original read returns before the next refresh even starts.
    expect(api.listTeachingActivities).toHaveBeenCalledTimes(1)
  } else {
    await history().findByRole('button', { name: /保存后的访谈问题/ })
    expect(screen.getByText(/当前样本 4 份/)).toBeVisible()
  }
  await act(async () => { pendingItems.resolve([old]); pendingSummary.resolve(summary(3)) })
  if (generate) {
    expect(history().queryByRole('button', { name: /已有访谈问题/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/当前样本 3 份/)).not.toBeInTheDocument()
    await act(async () => { pendingRun.resolve({ ...saved, state: 'running', version: 2 }) })
  }
  expect(await history().findByRole('button', { name: /保存后的访谈问题/ })).toBeVisible()
  expect(history().getByRole('button', { name: /已有访谈问题/ })).toBeVisible()
  expect(screen.getByText(/当前样本 4 份/)).toBeVisible()
  expect(api.createTeachingActivity).toHaveBeenCalledTimes(1)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(2)
})

test('a declined close keeps the unsaved form and its pending material read', async () => {
  const pending = deferred<ResearchMaterial[]>()
  vi.mocked(listAgentMaterials).mockReturnValueOnce(pending.promise)
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  render(panel())
  await history().findByRole('button', { name: /已有访谈问题/ })
  openForm()
  fireEvent.change(screen.getByRole('textbox', { name: '主题' }), { target: { value: '仍在编辑的课程草稿' } })
  const reading = lastMaterialSignal()
  closeForm()
  expect(confirm).toHaveBeenCalledOnce()
  expect(reading?.aborted).toBe(false)
  await act(async () => { pending.resolve([firstMaterial]) })
  expect(materialChoices().getByRole('checkbox', { name: '可选讲义.txt' })).toBeVisible()
  expect(screen.getByRole('textbox', { name: '主题' })).toHaveValue('仍在编辑的课程草稿')
})

test('a failed generation keeps the confirmed draft in history, with the original error and no repeated write', async () => {
  const pendingItems = deferred<api.TeachingActivity[]>()
  vi.mocked(api.listTeachingActivities).mockReturnValueOnce(pendingItems.promise).mockResolvedValue([saved, old])
  vi.mocked(api.getLearningSummary).mockResolvedValueOnce(summary(3)).mockResolvedValue(summary(4))
  vi.mocked(api.createTeachingActivity).mockResolvedValue(saved)
  vi.mocked(api.runTeachingActivity).mockRejectedValue(new Error('生成服务暂不可用'))
  render(panel())
  openForm()
  fireEvent.change(screen.getByRole('textbox', { name: '教学目标' }), { target: { value: '合成的新目标' } })
  fireEvent.click(screen.getByRole('button', { name: '保存并生成' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('生成服务暂不可用')
  await history().findByRole('button', { name: /保存后的访谈问题/ })
  await act(async () => { pendingItems.resolve([old]) })
  expect(history().getByRole('button', { name: /保存后的访谈问题/ })).toBeVisible()
  expect(screen.getByText(/当前样本 4 份/)).toBeVisible()
  expect(api.createTeachingActivity).toHaveBeenCalledTimes(1)
  expect(api.runTeachingActivity).toHaveBeenCalledTimes(1)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(2)
})

test('a save acknowledged after the session changed does not generate or show a draft in the new session', async () => {
  const pending = deferred<api.TeachingActivity>()
  vi.mocked(api.createTeachingActivity).mockReturnValueOnce(pending.promise)
  const rendered = render(panel())
  await history().findByRole('button', { name: /已有访谈问题/ })
  openForm()
  fireEvent.change(screen.getByRole('textbox', { name: '教学目标' }), { target: { value: '先前会话的目标' } })
  fireEvent.click(screen.getByRole('button', { name: '保存并生成' }))
  expect(api.createTeachingActivity).toHaveBeenCalledTimes(1)
  rendered.rerender(panel(course, { sessionId: 'session-b', user: { userId: 'teacher-b' } }))
  await act(async () => { pending.resolve(saved) })
  expect(api.runTeachingActivity).not.toHaveBeenCalled()
  expect(history().queryByRole('button', { name: /保存后的访谈问题/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('region', { name: '当前教学活动' })).not.toBeInTheDocument()
})

test('a terminal record refresh cancels both reads when leaving the teaching workspace', async () => {
  const running = { ...old, state: 'running' as const }
  const refreshedItems = deferred<api.TeachingActivity[]>()
  const refreshedSummary = deferred<api.LearningSummary>()
  vi.mocked(api.listTeachingActivities).mockResolvedValueOnce([running]).mockReturnValueOnce(refreshedItems.promise)
  vi.mocked(api.getLearningSummary).mockResolvedValueOnce(summary(3)).mockReturnValueOnce(refreshedSummary.promise)
  vi.mocked(api.getTeachingActivity).mockResolvedValueOnce(running).mockResolvedValueOnce({ ...running, state: 'ready', version: 2 })
  vi.mocked(api.getTeachingSource).mockResolvedValue({ items: [] })
  const top = render(panel())
  fireEvent.click(await history().findByRole('button', { name: /已有访谈问题/ }))
  await waitFor(() => expect(api.getLearningSummary).toHaveBeenCalledTimes(2), { timeout: 3400 })
  const reads = [vi.mocked(api.listTeachingActivities).mock.lastCall?.[1], vi.mocked(api.getLearningSummary).mock.lastCall?.[1]]
  expect(reads.map((signal) => signal?.aborted)).toEqual([false, false])
  expect(api.getTeachingActivity).toHaveBeenCalledTimes(2)
  top.unmount()
  expect(reads.map((signal) => signal?.aborted)).toEqual([true, true])
  await act(async () => { refreshedItems.reject(new Error('上一课堂迟到的错误')); refreshedSummary.resolve(summary(5)) })
  expect(api.getTeachingSettings).toHaveBeenCalledTimes(1)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(2)
  expect(api.getLearningSummary).toHaveBeenCalledTimes(2)
  expect(api.createTeachingActivity).not.toHaveBeenCalled()
})

test.each(['pending', 'after-list-503'] as const)('a saved draft overview cancels every unfinished read at session cache retirement (%s)', async (phase) => {
  const refreshedItems = deferred<api.TeachingActivity[]>()
  const refreshedSummary = deferred<api.LearningSummary>()
  vi.mocked(api.listTeachingActivities).mockResolvedValueOnce([old]).mockReturnValueOnce(refreshedItems.promise)
  vi.mocked(api.getLearningSummary).mockResolvedValueOnce(summary(3)).mockReturnValueOnce(refreshedSummary.promise)
  vi.mocked(api.createTeachingActivity).mockResolvedValueOnce(saved)
  const top = render(panel())
  await history().findByRole('button', { name: /已有访谈问题/ })
  openForm()
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }))
  expect(await screen.findByRole('heading', { name: '保存后的访谈问题 · 草稿' })).toBeVisible()
  await waitFor(() => expect(api.getLearningSummary).toHaveBeenCalledTimes(2))
  const list = vi.mocked(api.listTeachingActivities).mock.lastCall?.[1]
  const learning = vi.mocked(api.getLearningSummary).mock.lastCall?.[1]
  if (phase === 'after-list-503') {
    await act(async () => refreshedItems.reject(new Error('活动列表暂时无法读取')))
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent('活动列表暂时无法读取')
  }
  // Retire the private cache exactly as AccountProvider does, before the same-user DOM remounts.
  void queryClient.cancelQueries({ queryKey: privateQueryPrefix })
  queryClient.removeQueries({ queryKey: privateQueryPrefix })
  expect(screen.getByRole('heading', { name: '保存后的访谈问题 · 草稿' })).toBeVisible()
  expect(learning?.aborted).toBe(true)
  if (phase === 'pending') {
    expect(list?.aborted).toBe(true)
    await act(async () => refreshedItems.reject(new Error('旧会话迟到的列表错误')))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  }
  await act(async () => refreshedSummary.resolve(summary(99)))
  expect(screen.queryByText(/当前样本 99 份/)).not.toBeInTheDocument()
  expect(api.createTeachingActivity).toHaveBeenCalledTimes(1)
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(2)
  expect(api.getLearningSummary).toHaveBeenCalledTimes(2)
  top.rerender(panel(course, { ...session, sessionId: 'session-b' }))
  expect(await history().findByRole('button', { name: /已有访谈问题/ })).toBeVisible()
  expect(screen.queryByRole('heading', { name: '保存后的访谈问题 · 草稿' })).not.toBeInTheDocument()
})

test('a confirmed write does not restart overview reads after the private cache is retired', async () => {
  const writing = deferred<api.TeachingActivity>()
  vi.mocked(api.createTeachingActivity).mockReturnValueOnce(writing.promise)
  render(panel())
  await history().findByRole('button', { name: /已有访谈问题/ })
  openForm()
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }))
  expect(api.createTeachingActivity).toHaveBeenCalledTimes(1)
  void queryClient.cancelQueries({ queryKey: privateQueryPrefix })
  queryClient.removeQueries({ queryKey: privateQueryPrefix })
  await act(async () => writing.resolve(saved))
  expect(api.listTeachingActivities).toHaveBeenCalledTimes(1)
  expect(api.getLearningSummary).toHaveBeenCalledTimes(1)
})

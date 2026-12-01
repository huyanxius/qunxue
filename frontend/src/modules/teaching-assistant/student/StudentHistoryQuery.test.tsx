import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PrivateQuerySessionContext } from '../../../query/privateQueryKey'
import type { SharedCourse } from '../../shared-knowledge'
import { StudentLearningPanel } from './StudentLearningPanel'

const { notifySessionRejected } = vi.hoisted(() => ({ notifySessionRejected: vi.fn() }))
vi.mock('../../../api/sessionEvents', () => ({ notifySessionRejected }))
vi.mock('../../research-materials', async (original) => ({ ...await original<typeof import('../../research-materials')>(), listAgentMaterials: vi.fn().mockResolvedValue([]) }))

const course: SharedCourse = { id: 'course-a', name: '社会观察', access: 'reader', description: '', sharingEnabled: true, shareToken: null, readyDocumentCount: 0, documents: [] }
const session = { sessionId: 'session-a', user: { userId: 'student-a' } }
const historyKey = ['private', 'student-a', 'session-a', 'teaching', 'student', 'course-a', 'activity-history']
const json = (body: unknown, status = 200) => Response.json(body, { status })
const historyArea = () => within(screen.getByRole('region', { name: '我的记录' }))
function activity(id: string, patch: Record<string, unknown> = {}) {
  return { id, course_id: 'course-a', owner_user_id: 'student-a', kind: 'learning_check', state: 'draft', version: 1, input: { title: id, submission_text: '不进入列表缓存的私密内容' }, result: null, shared_with_teacher: false, error_message: null, task_id: 'private-task', created_at: '', updated_at: '', ...patch }
}
function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}
function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: 3, retryDelay: 0, staleTime: 30_000 } } })
  const wrapped = (who: typeof session | null = session, selectedCourse = course) => (
    <QueryClientProvider client={client}><PrivateQuerySessionContext.Provider value={who}>
      <StudentLearningPanel course={selectedCourse} />
    </PrivateQuerySessionContext.Provider></QueryClientProvider>
  )
  const panel = render(wrapped())
  return { client, switchScope: (who?: typeof session | null, selectedCourse?: SharedCourse) => panel.rerender(wrapped(who, selectedCourse)) }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); notifySessionRejected.mockClear() })

it('maps the generated GET through its scoped adapter and caches only student history fields', async () => {
  const states = ['draft', 'running', 'ready', 'reviewed', 'published', 'failed']
  const labels = ['已保存', '生成中', '可继续', '已复核', '已发布', '生成失败']
  const rows = states.map((state, i) => activity(`记录 ${i}`, {
    kind: i > 2 ? 'assignment_review' : 'learning_check', state,
    ...(i === 0 ? { source_activity_id: null } : {}),
    ...(i === 4 ? { source_activity_id: '记录 3', shared_with_teacher: true } : {}),
  }))
  const http = vi.fn(async () => json({ items: [...rows, activity('教师不显示', { kind: 'lesson_plan' }), activity('fallback', { input: { objectives: '标题缺失时显示目标' } })] }))
  vi.stubGlobal('fetch', http)
  const { client } = renderPanel()
  expect(screen.getByText('正在读取学习记录…')).toBeVisible()
  expect(await historyArea().findByText('标题缺失时显示目标')).toBeVisible()
  labels.forEach((label, i) => expect(historyArea().getByRole('button', { name: new RegExp(`记录 ${i}`) })).toHaveTextContent(label))
  expect(historyArea().queryByText('教师不显示')).not.toBeInTheDocument()
  expect(http).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET', credentials: 'include', url: expect.stringContaining('/api/shared-knowledge-bases/course-a/teaching-activities') }))
  const stored = client.getQueryData<Record<string, unknown>[]>(historyKey)!
  expect(stored).toHaveLength(7)
  expect(stored[0]).toEqual({ id: '记录 0', kind: 'learning_check', state: 'draft', title: '记录 0', objectives: '', sharedWithTeacher: false, sourceActivityId: null })
  expect(stored[1].sourceActivityId).toBeNull()
  expect(stored[4]).toMatchObject({ kind: 'assignment_review', state: 'published', sharedWithTeacher: true, sourceActivityId: '记录 3' })
  expect(JSON.stringify(stored)).not.toMatch(/私密内容|private-task|owner_user_id|course_id|submission_text|result/)
})

it('shows the server error once without automatic retry, and preserves manual refresh and empty state', async () => {
  const http = vi.fn().mockResolvedValueOnce(json({ error: { message: '课程访问已关闭' } }, 403)).mockResolvedValueOnce(json({ items: [] }))
  vi.stubGlobal('fetch', http)
  renderPanel()
  expect(await screen.findByRole('alert')).toHaveTextContent('课程访问已关闭')
  expect(http).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: '刷新记录' }))
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  expect(historyArea().getByText('还没有学习或作业记录。')).toBeVisible()
  expect(http).toHaveBeenCalledTimes(2)
})

it.each([
  ['switches course and aborts a delayed 200', session, { ...course, id: 'course-b' }, 200],
  ['switches account in the same course and aborts a delayed 200', { sessionId: 'session-b', user: { userId: 'student-b' } }, course, 200],
  ['rotates session for the same account and suppresses a delayed 401', { ...session, sessionId: 'session-b' }, course, 401],
] as const)('%s', async (_title, nextSession, nextCourse, status) => {
  const deferred = deferredResponse()
  const http = vi.fn<(request: Request) => Promise<Response>>()
    .mockReturnValueOnce(deferred.promise)
    .mockResolvedValueOnce(json({ items: [activity('当前作用域记录', { course_id: nextCourse.id, owner_user_id: nextSession.user.userId })] }))
  vi.stubGlobal('fetch', http)
  const { client, switchScope } = renderPanel()
  await waitFor(() => expect(http).toHaveBeenCalledTimes(1))
  const request = http.mock.calls[0][0]
  expect(request.signal.aborted).toBe(false)
  const unrelated = [...historyKey.slice(0, 4), 'teacher', ...historyKey.slice(5)]
  client.setQueryData(unrelated, '教师记录缓存不得进入学生面板')
  fireEvent.change(screen.getByLabelText('学习目标'), { target: { value: '上一作用域未提交的私密草稿' } })
  switchScope(nextSession, nextCourse)
  expect(await historyArea().findByText('当前作用域记录')).toBeVisible()
  expect(screen.getByLabelText('学习目标')).toHaveValue('')
  expect(request.signal.aborted).toBe(true)
  expect(http.mock.calls[1][0].url).toMatch(new RegExp(`/api/shared-knowledge-bases/${nextCourse.id}/teaching-activities$`))
  await act(async () => deferred.resolve(status === 200 ? json({ items: [activity('旧作用域的私有记录')] }) : json({ error: { message: '旧会话已经失效' } }, 401)))
  expect(historyArea().queryByText('旧作用域的私有记录')).not.toBeInTheDocument()
  expect(historyArea().queryByText('教师记录缓存不得进入学生面板')).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(notifySessionRejected).not.toHaveBeenCalled()
  await waitFor(() => expect(client.getQueryState(historyKey)).toBeUndefined())
  expect(client.getQueryData(unrelated)).toBe('教师记录缓存不得进入学生面板')
})

it('does not send an anonymous or unavailable history request and retains live 401 handling', async () => {
  const deferred = deferredResponse()
  const http = vi.fn<(request: Request) => Promise<Response>>().mockReturnValueOnce(deferred.promise)
    .mockResolvedValueOnce(json({ error: { message: '当前会话已经失效' } }, 401))
  vi.stubGlobal('fetch', http)
  const { switchScope } = renderPanel()
  await waitFor(() => expect(http).toHaveBeenCalledTimes(1))
  switchScope(session, { ...course, access: 'unavailable' })
  expect(screen.getByText(/仍可访问的课程/)).toBeVisible()
  expect(http.mock.calls[0][0].signal.aborted).toBe(true)
  switchScope(null)
  expect(screen.queryByRole('region', { name: '学生学习与作业' })).not.toBeInTheDocument()
  expect(http).toHaveBeenCalledTimes(1)
  switchScope({ ...session, sessionId: 'real-expiry' })
  expect(await screen.findByRole('alert')).toHaveTextContent('当前会话已经失效')
  expect(notifySessionRejected).toHaveBeenCalledTimes(1)
  await act(async () => deferred.resolve(json({ items: [] })))
})

it('keeps a saved draft and other records when the initial GET completes after the save', async () => {
  const deferred = deferredResponse()
  const http = vi.fn(async (request: Request) => request.method === 'POST'
    ? json(activity('same-id', { input: { title: '刚保存的成品' } }), 201)
    : deferred.promise)
  vi.stubGlobal('fetch', http)
  const { client } = renderPanel()
  await waitFor(() => expect(http).toHaveBeenCalledTimes(1))
  fireEvent.change(screen.getByLabelText('学习目标'), { target: { value: '课堂反馈' } })
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }))
  expect(await historyArea().findByText('刚保存的成品')).toBeVisible()
  expect(client.getQueryState(historyKey)?.isInvalidated).toBe(true)
  expect(http.mock.calls[1][0].headers.get('Idempotency-Key')).toBeTruthy()
  await act(async () => deferred.resolve(json({ items: [activity('same-id', { input: { title: '过期版本' } }), activity('此前存在的另一项')] })))
  expect(await historyArea().findByText('此前存在的另一项')).toBeVisible()
  expect(historyArea().getByText('刚保存的成品')).toBeVisible()
  expect(historyArea().queryByText('过期版本')).not.toBeInTheDocument()
  expect(http.mock.calls.map(([request]) => request.method)).toEqual(['GET', 'POST'])
})

it('does not start an abandoned course GET after a delayed detail refresh', async () => {
  const deferred = deferredResponse()
  const row = activity('old-record', { input: { title: '上一门课的记录' } })
  let detailReads = 0
  const http = vi.fn(async (request: Request) => {
    const pathname = new URL(request.url).pathname
    if (pathname.endsWith('/course-a/teaching-activities')) return json({ items: [row] })
    if (pathname.endsWith('/course-b/teaching-activities')) return json({ items: [] })
    if (request.method === 'PATCH') return json({ error: { message: '分享操作未完成' } }, 403)
    return ++detailReads === 1 ? json(row) : deferred.promise
  })
  vi.stubGlobal('fetch', http)
  const { switchScope } = renderPanel()
  fireEvent.click(await historyArea().findByRole('button', { name: /上一门课的记录/ }))
  fireEvent.click(await screen.findByLabelText(/仅分享本次学习记录/))
  expect(await screen.findByRole('alert')).toHaveTextContent('分享操作未完成')
  fireEvent.click(screen.getByRole('button', { name: '刷新记录' }))
  await waitFor(() => expect(detailReads).toBe(2))
  switchScope(session, { ...course, id: 'course-b' })
  expect(await historyArea().findByText('还没有学习或作业记录。')).toBeVisible()
  await act(async () => deferred.resolve(json(row)))
  expect(http.mock.calls.filter(([request]) => request.url.endsWith('/course-a/teaching-activities'))).toHaveLength(1)
  expect(historyArea().queryByText('上一门课的记录')).not.toBeInTheDocument()
})

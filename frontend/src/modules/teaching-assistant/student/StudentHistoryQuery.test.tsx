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

it('does not show an empty history while its first result is pending', async () => {
  const response = deferredResponse()
  const http = vi.fn().mockReturnValueOnce(response.promise)
  vi.stubGlobal('fetch', http)
  renderPanel()
  await waitFor(() => expect(http).toHaveBeenCalledTimes(1))
  expect(screen.getByText('正在读取学习记录…')).toBeVisible()
  expect(historyArea().getByText('—')).toBeVisible()
  expect(historyArea().queryByText('0 条')).not.toBeInTheDocument()
  expect(historyArea().queryByText('还没有学习或作业记录。')).not.toBeInTheDocument()
  expect(historyArea().queryByText('学习记录未能读取。')).not.toBeInTheDocument()

  await act(async () => response.resolve(json({ items: [] })))
  expect(await historyArea().findByText('还没有学习或作业记录。')).toBeVisible()
  expect(historyArea().getByText('0 条')).toBeVisible()
  expect(http).toHaveBeenCalledTimes(1)
})

it.each([
  [403, '课程访问已关闭'],
  [503, '学习记录暂时无法读取'],
] as const)('distinguishes failed (%s) from confirmed empty history without retrying automatically', async (status, message) => {
  const http = vi.fn().mockResolvedValueOnce(json({ error: { message } }, status))
    .mockResolvedValueOnce(json({ items: [] }))
  vi.stubGlobal('fetch', http)
  renderPanel()
  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  expect(historyArea().getByText('学习记录未能读取。')).toBeVisible()
  expect(historyArea().getByText('—')).toBeVisible()
  expect(historyArea().queryByText('0 条')).not.toBeInTheDocument()
  expect(historyArea().queryByText('还没有学习或作业记录。')).not.toBeInTheDocument()
  expect(http).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: '刷新记录' }))
  expect(await historyArea().findByText('还没有学习或作业记录。')).toBeVisible()
  expect(historyArea().getByText('0 条')).toBeVisible()
  expect(historyArea().queryByText('学习记录未能读取。')).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(http).toHaveBeenCalledTimes(2)
})

it('retains already read history after a 503 and replaces it on manual refresh', async () => {
  const http = vi.fn().mockResolvedValueOnce(json({ items: [activity('已读记录')] }))
    .mockResolvedValueOnce(json({ error: { message: '学习记录暂时无法读取' } }, 503))
    .mockResolvedValueOnce(json({ items: [activity('重试后记录')] }))
  vi.stubGlobal('fetch', http)
  const { client } = renderPanel()
  expect(await historyArea().findByRole('button', { name: /已读记录/ })).toBeVisible()

  await act(async () => { await client.refetchQueries({ queryKey: historyKey, exact: true }) })
  expect(await screen.findByRole('alert')).toHaveTextContent('学习记录暂时无法读取')
  expect(historyArea().getByRole('button', { name: /已读记录/ })).toBeVisible()
  expect(historyArea().getByText('1 条')).toBeVisible()
  expect(historyArea().queryByText('还没有学习或作业记录。')).not.toBeInTheDocument()
  expect(http).toHaveBeenCalledTimes(2)

  fireEvent.click(screen.getByRole('button', { name: '刷新记录' }))
  expect(await historyArea().findByRole('button', { name: /重试后记录/ })).toBeVisible()
  expect(historyArea().queryByRole('button', { name: /已读记录/ })).not.toBeInTheDocument()
  expect(http).toHaveBeenCalledTimes(3)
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
  const refresh = http.mock.calls.at(-1)![0]
  expect(refresh.signal.aborted).toBe(false)
  switchScope(session, { ...course, id: 'course-b' })
  expect(refresh.signal.aborted).toBe(true)
  expect(await historyArea().findByText('还没有学习或作业记录。')).toBeVisible()
  await act(async () => deferred.resolve(json(row)))
  expect(http.mock.calls.filter(([request]) => request.url.endsWith('/course-a/teaching-activities'))).toHaveLength(1)
  expect(historyArea().queryByText('上一门课的记录')).not.toBeInTheDocument()
})

it.each(['右侧历史', '上一版'] as const)('cancels a delayed legitimate detail read from %s when leaving its course', async (entry) => {
  const deferred = deferredResponse()
  const prior = activity('previous-assignment', { kind: 'assignment_review', state: 'published', input: { title: '旧课与先前记录' } })
  const active = activity('revised-assignment', { kind: 'assignment_review', state: 'published', source_activity_id: prior.id, input: { title: '打开当前修改记录' } })
  const other = activity('new-course', { course_id: 'course-b', input: { title: '新课记录' } })
  const priorPath = '/api/teaching-activities/' + prior.id
  const http = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (path.endsWith('/course-a/teaching-activities')) return json({ items: [prior, active] })
    if (path.endsWith('/course-b/teaching-activities')) return json({ items: [other] })
    if (path === '/api/teaching-activities/' + active.id) return json(active)
    if (path === priorPath) return deferred.promise
    throw Error('unexpected detail request: ' + path)
  })
  vi.stubGlobal('fetch', http)
  const { switchScope } = renderPanel()
  if (entry === '上一版') {
    await openStudentRecord(active.input.title)
    fireEvent.click(screen.getByRole('button', { name: '查看上一版及反馈' }))
  } else {
    fireEvent.click(await historyArea().findByRole('button', { name: new RegExp(prior.input.title) }))
  }
  await waitFor(() => expect(http.mock.calls.some(([req]) => new URL(req.url).pathname === priorPath)).toBe(true))
  const stale = http.mock.calls.find(([req]) => new URL(req.url).pathname === priorPath)![0]
  expect(stale.signal.aborted).toBe(false)
  switchScope(session, { ...course, id: 'course-b' })
  expect(stale.signal.aborted).toBe(true)
  expect(await historyArea().findByText(other.input.title)).toBeVisible()
  await act(async () => deferred.resolve(json(prior)))
  expect(historyArea().queryByText(prior.input.title)).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(http.mock.calls.filter(([req]) => new URL(req.url).pathname === priorPath)).toHaveLength(1)
})

it('refreshes the owned current detail and its history exactly once when the user retries', async () => {
  const id = 'refresh-current'
  const row = activity(id, { input: { title: '当前待刷新详情', objectives: '旧目标' } })
  const updated = { ...row, version: 2, input: { ...row.input, objectives: '已刷新为当前目标' } }
  let detailReads = 0
  const http = vi.fn(async (request: Request) => {
    const url = new URL(request.url).pathname
    if (url.endsWith('/teaching-activities')) return json({ items: [row] })
    if (request.method === 'PATCH') return json({ error: { message: '分享未完成' } }, 403)
    if (url === '/api/teaching-activities/' + id) return json(++detailReads === 1 ? row : updated)
    throw Error('unexpected detail refresh: ' + url)
  })
  vi.stubGlobal('fetch', http)
  renderPanel()
  await openStudentRecord(row.input.title)
  fireEvent.click(screen.getByLabelText(/仅分享本次学习记录/))
  expect(await screen.findByRole('alert')).toHaveTextContent('分享未完成')
  fireEvent.click(screen.getByRole('button', { name: '刷新记录' }))
  await waitFor(() => expect(screen.getByLabelText('学习目标')).toHaveValue('已刷新为当前目标'))
  await waitFor(() => expect(http.mock.calls.filter(([req]) => req.url.endsWith('/teaching-activities'))).toHaveLength(2))
  expect(detailReads).toBe(2)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('keeps current detail expiry visible and reports it to the established session handler', async () => {
  const row = activity('current-active-record')
  const http = vi.fn(async (request: Request) => {
    if (new URL(request.url).pathname.endsWith('/teaching-activities')) return json({ items: [row] })
    return json({ error: { message: '当前会话已经失效' } }, 401)
  })
  vi.stubGlobal('fetch', http)
  renderPanel()
  fireEvent.click(await historyArea().findByRole('button', { name: /current-active-record/ }))
  expect(await screen.findByRole('alert')).toHaveTextContent('当前会话已经失效')
  expect(notifySessionRejected).toHaveBeenCalledOnce()
  expect(http.mock.calls.map(([request]) => request.method)).toEqual(['GET', 'GET'])
})

it('does not fetch a different detail when the user keeps an unsaved draft', async () => {
  const a = activity('keep-draft', { input: { title: '保留本地草稿', objectives: '原教学目标' } })
  const b = activity('其他学习记录')
  const http = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (path.endsWith('/teaching-activities')) return json({ items: [a, b] })
    if (path.endsWith('/keep-draft')) return json(a)
    return json(b)
  })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  try {
    vi.stubGlobal('fetch', http)
    renderPanel()
    await openStudentRecord(a.input.title)
    fireEvent.change(screen.getByLabelText('学习目标'), { target: { value: '请保留我未保存的修改' } })
    fireEvent.click(historyArea().getByRole('button', { name: /其他学习记录/ }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(screen.getByLabelText('学习目标')).toHaveValue('请保留我未保存的修改')
    expect(http).toHaveBeenCalledTimes(2)
  } finally { confirm.mockRestore() }
})

const sourcePath = (id: string) => '/api/teaching-activities/' + id + '/source'
const sourceBody = (text: string) => ({
  items: [{ title: '提交正文', material_id: null, document_id: null, segments: [{ segment_id: 'submission-text', text }] }],
})

function studentSourceFixture() {
  const a = activity('record-a', { kind: 'assignment_review', state: 'published', input: { title: '旧作业' } })
  const b = activity('record-b', { kind: 'assignment_review', state: 'published', input: { title: '同一门课的另一份作业' } })
  const c = activity('record-c', { course_id: 'course-b', kind: 'assignment_review', state: 'published', input: { title: '第二门课的作业' } })
  const rows = [a, b, c]
  return { a, b, c, replyTo(request: Request) {
    const path = new URL(request.url).pathname
    if (path === '/api/shared-knowledge-bases/course-a/teaching-activities') return json({ items: [a, b] })
    if (path === '/api/shared-knowledge-bases/course-b/teaching-activities') return json({ items: [c] })
    const detail = rows.find((row) => path === '/api/teaching-activities/' + row.id)
    if (detail) return json(detail)
    if (path === sourcePath(b.id) || path === sourcePath(c.id)) return json(sourceBody('当前作业原文'))
    throw Error('unexpected student request: ' + path)
  } }
}

async function openStudentRecord(name: string) {
  fireEvent.click(await historyArea().findByRole('button', { name: new RegExp(name) }))
  expect(await screen.findByRole('heading', { name })).toBeVisible()
}

it.each([
  ['record', 200],
  ['record', 401],
  ['course', 401],
  ['session', 401],
  ['new form', 401],
] as const)('cancels the old source GET on %s and ignores a delayed %s', async (move, status) => {
  const fixture = studentSourceFixture()
  const delayed = deferredResponse()
  const http = vi.fn(async (request: Request) => new URL(request.url).pathname === sourcePath(fixture.a.id)
    ? delayed.promise : fixture.replyTo(request))
  vi.stubGlobal('fetch', http)
  const { switchScope } = renderPanel()
  await openStudentRecord(fixture.a.input.title)
  fireEvent.click(screen.getByRole('button', { name: '阅读本次材料' }))
  expect(await screen.findByText('正在读取原文…')).toBeVisible()
  const findReads = () => http.mock.calls.map(([request]) => request)
    .filter((request) => new URL(request.url).pathname.endsWith('/source'))
  await waitFor(() => expect(findReads()).toHaveLength(1))
  const old = findReads()[0]
  expect(old).toMatchObject({ method: 'GET', credentials: 'include' })
  expect(old.signal.aborted).toBe(false)
  if (move === 'course') switchScope(session, { ...course, id: 'course-b' })
  if (move === 'session') switchScope({ ...session, sessionId: 'new-session' })
  if (move === 'new form') {
    fireEvent.click(screen.getByRole('button', { name: '学习助手' }))
    fireEvent.change(screen.getByLabelText('学习目标'), { target: { value: '保留新输入' } })
  } else {
    await openStudentRecord((move === 'course' ? fixture.c : fixture.b).input.title)
    fireEvent.click(screen.getByRole('button', { name: '阅读本次材料' }))
    const reader = await screen.findByRole('region', { name: '文档阅读器' })
    expect(await within(reader).findByText('当前作业原文')).toBeVisible()
  }
  // A custom fetch can still resolve after cancellation. Its stale error must
  // be ignored even by the shared transport before the component sees it.
  await act(async () => delayed.resolve(status === 401
    ? json({ error: { message: '旧请求的会话失效' } }, 401)
    : json(sourceBody('过期作业原文'))))
  expect(notifySessionRejected).not.toHaveBeenCalled()
  expect(old.signal.aborted).toBe(true)
  expect(screen.queryByText('过期作业原文')).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  if (move === 'new form') {
    expect(screen.getByLabelText('学习目标')).toHaveValue('保留新输入')
    expect(findReads()).toHaveLength(1)
  } else {
    const current = findReads()[1]
    expect(current.signal.aborted).toBe(false)
    expect(new URL(current.url).pathname).toBe(sourcePath(move === 'course' ? fixture.c.id : fixture.b.id))
    expect(findReads()).toHaveLength(2)
    expect(within(screen.getByRole('region', { name: '文档阅读器' })).getByText('当前作业原文')).toBeVisible()
  }
})

it.each([[401, 1], [403, 0]] as const)('preserves the current source %s and its existing session handling', async (status, rejected) => {
  const fixture = studentSourceFixture()
  const http = vi.fn(async (request: Request) => new URL(request.url).pathname === sourcePath(fixture.a.id)
    ? json({ error: { message: '当前原文不可读' } }, status) : fixture.replyTo(request))
  vi.stubGlobal('fetch', http)
  renderPanel()
  await openStudentRecord(fixture.a.input.title)
  fireEvent.click(screen.getByRole('button', { name: '阅读本次材料' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('当前原文不可读')
  expect(notifySessionRejected).toHaveBeenCalledTimes(rejected)
  const reads = http.mock.calls.map(([request]) => request)
    .filter((request) => new URL(request.url).pathname === sourcePath(fixture.a.id))
  expect(reads).toHaveLength(1)
  expect(reads[0]).toMatchObject({ method: 'GET', credentials: 'include' })
  expect(reads[0].signal.aborted).toBe(false)
})

const acceptedWork = activity('shared-draft', {
  kind: 'assignment_review',
  state: 'draft',
  shared_with_teacher: true,
  input: { title: '提交状态对照', requirements: '比较两个观点', submission_text: '合成作业正文' },
})

function historyBadge(name: string) {
  return historyArea().getByRole('button', { name: new RegExp(name) }).querySelector('.classroom-state')
}

it('labels a newly acknowledged assignment as submitted without changing its API state', async () => {
  const http = vi.fn(async (request: Request) =>
    request.method === 'POST' ? json(acceptedWork, 201) : json({ items: [] }))
  vi.stubGlobal('fetch', http)
  renderPanel()
  await waitFor(() => expect(http).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole('button', { name: '提交作业' }))
  const submit = screen.getByRole('button', { name: '提交给课程教师' })
  fireEvent.change(screen.getByLabelText('作业标题'), { target: { value: acceptedWork.input.title } })
  fireEvent.change(screen.getByLabelText('作业要求'), { target: { value: '比较两个观点' } })
  fireEvent.change(screen.getByLabelText('作业内容'), { target: { value: '合成作业正文' } })
  expect(submit).toBeDisabled()
  fireEvent.click(screen.getByLabelText(/同意将本次作业/))
  expect(submit).toBeEnabled()
  fireEvent.click(submit)
  expect(await screen.findByText('本次作业及所选材料已提交给课程教师。')).toBeVisible()
  expect(screen.getByText('已提交作业')).toHaveTextContent('1份')
  const writes = http.mock.calls.map(([request]) => request).filter((request) => request.method !== 'GET')
  expect(writes).toHaveLength(1)
  expect(writes[0].method).toBe('POST')
  expect(new URL(writes[0].url).pathname).toBe('/api/shared-knowledge-bases/course-a/teaching-activities')
  expect(writes[0].headers.get('Idempotency-Key')).toBeTruthy()
  expect(await writes[0].json()).toMatchObject({ kind: 'assignment_review', shared_with_teacher: true })
  const badge = historyBadge(acceptedWork.input.title)
  expect(badge).toHaveAttribute('data-state', 'draft')
  expect(badge).toHaveTextContent(/^已提交$/)
})

it('derives submitted only from a shared assignment draft after the generated history GET', async () => {
  const controls = [
    ['私有学习草稿', 'learning_check', 'draft', false, '已保存'],
    ['分享的学习记录', 'learning_check', 'draft', true, '已保存'],
    ['私有作业草稿', 'assignment_review', 'draft', false, '已保存'],
    ['等待批改的作业', 'assignment_review', 'ready', true, '可继续'],
    ['已完成复核的作业', 'assignment_review', 'reviewed', true, '已复核'],
    ['反馈已发布的作业', 'assignment_review', 'published', true, '已发布'],
    ['生成失败的作业', 'assignment_review', 'failed', true, '生成失败'],
  ] as const
  const rows = controls.map(([title, kind, state, shared_with_teacher], i) =>
    activity('control-' + i, { kind, state, shared_with_teacher, input: { title } }))
  const http = vi.fn(async () => json({ items: [acceptedWork, ...rows] }))
  vi.stubGlobal('fetch', http)
  const { client } = renderPanel()
  expect(await historyArea().findByRole('button', { name: /提交状态对照/ })).toBeVisible()
  for (const [title, , state, , label] of controls) {
    expect(historyBadge(title)).toHaveAttribute('data-state', state)
    expect(historyBadge(title)).toHaveTextContent(new RegExp('^' + label + '$'))
  }
  expect(client.getQueryData(historyKey)).toContainEqual({
    id: acceptedWork.id, kind: 'assignment_review', state: 'draft', title: acceptedWork.input.title,
    objectives: '', sharedWithTeacher: true, sourceActivityId: null,
  })
  expect(historyBadge(acceptedWork.input.title)).toHaveAttribute('data-state', 'draft')
  expect(historyBadge(acceptedWork.input.title)).toHaveTextContent(/^已提交$/)
})

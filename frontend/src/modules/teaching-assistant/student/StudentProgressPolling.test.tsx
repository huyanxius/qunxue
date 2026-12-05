import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { PrivateQuerySessionContext } from '../../../query/privateQueryKey'
import type { SharedCourse } from '../../shared-knowledge'
import { StudentLearningPanel } from './StudentLearningPanel'

vi.mock('../../research-materials', async (original) => ({
  ...await original<typeof import('../../research-materials')>(),
  listAgentMaterials: vi.fn().mockResolvedValue([]),
}))

const course: SharedCourse = {
  id: 'fixture-course', name: '课堂', access: 'reader', description: '',
  sharingEnabled: true, shareToken: null, readyDocumentCount: 0, documents: [],
}
const session = { sessionId: 'session-a', user: { userId: 'student-a' } }
const activity = {
  id: 'lesson-a', course_id: course.id, owner_user_id: session.user.userId, kind: 'learning_check',
  state: 'running', version: 3, input: { title: '学习记录 A', objectives: '课堂目标' }, result: null,
  shared_with_teacher: false, source_activity_id: null, error_message: null, task_id: null,
  created_at: '2026-12-02T12:00:00Z', updated_at: '2026-12-02T12:00:00Z',
}
const failed = () => Response.json({ error: { message: '短暂无法读取记录' } }, { status: 503 })
const completed = () => Response.json({ ...activity, state: 'ready', version: 4 })
const history = () => within(screen.getByRole('region', { name: '我的记录' }))

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

function mount(fetchDetail: (request: Request) => Promise<Response>, readList = () => [activity]) {
  vi.useFakeTimers()
  const http = vi.fn(async (request: Request) => request.url.endsWith('/teaching-activities')
    ? Response.json({ items: readList() })
    : fetchDetail(request))
  vi.stubGlobal('fetch', http)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const owner = (target: SharedCourse, current = session) => (
    <QueryClientProvider client={client}><PrivateQuerySessionContext.Provider value={current}>
      <StudentLearningPanel course={target} />
    </PrivateQuerySessionContext.Provider></QueryClientProvider>
  )
  const panel = render(owner(course))
  return {
    http,
    leave: () => panel.rerender(owner({ ...course, access: 'unavailable' })),
    switchOwner: () => panel.rerender(owner(course, { sessionId: 'session-b', user: { userId: 'student-b' } })),
  }
}

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

it('keeps the error notice and retries the student status once at the ordinary cadence', async () => {
  const detail = vi.fn<(request: Request) => Promise<Response>>()
    .mockImplementationOnce(async () => failed()).mockImplementationOnce(async () => completed())
  const { http } = mount(detail)
  await advance(1)
  expect(history().getByText('生成中')).toBeVisible()
  await advance(2500)
  expect(detail).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('alert')).toHaveTextContent('短暂无法读取记录')
  // The failed round must not retry immediately or leave a second timer.
  await advance(2000)
  expect(detail).toHaveBeenCalledTimes(1)
  await advance(500)
  expect(detail).toHaveBeenCalledTimes(2)
  expect(history().getByText('可继续')).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  await advance(10000)
  expect(detail).toHaveBeenCalledTimes(2)
  expect(http.mock.calls.every(([request]) => request.method === 'GET')).toBe(true)
})

it.each(['leave', 'switchOwner'] as const)('aborts a live poll on %s and ignores its delayed response', async (operation) => {
  let resolve!: (response: Response) => void
  const response = new Promise<Response>((done) => { resolve = done })
  const detail = vi.fn<(request: Request) => Promise<Response>>().mockReturnValue(response)
  let reads = 0
  const panel = mount(detail, () => ++reads === 1 ? [activity] : [])
  await advance(1)
  expect(history().getByText('生成中')).toBeVisible()
  await advance(2500)
  expect(detail).toHaveBeenCalledTimes(1)
  const request = detail.mock.calls[0][0]
  expect(request.signal.aborted).toBe(false)
  panel[operation]()
  expect(request.signal.aborted).toBe(true)
  await act(async () => resolve(completed()))
  expect(screen.queryByText('学习记录 A')).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('updates the successful sibling in the same round even when another record fails', async () => {
  const second = { ...activity, id: 'lesson-b', input: { title: '学习记录 B', objectives: '' } }
  const detail = vi.fn(async (request: Request) => request.url.endsWith('/lesson-a')
    ? failed()
    : Response.json({ ...second, state: 'ready', version: 4 }))
  mount(detail, () => [activity, second])
  await advance(1)
  expect(history().getAllByText('生成中')).toHaveLength(2)
  await advance(2500)
  await advance(1)
  expect(history().getByRole('button', { name: /学习记录 A/ })).toHaveTextContent('生成中')
  expect(history().getByRole('button', { name: /学习记录 B/ })).toHaveTextContent('可继续')
  expect(screen.getByRole('alert')).toHaveTextContent('短暂无法读取记录')
  await advance(2500)
  await advance(10_000)
  expect(detail.mock.calls.filter(([request]) => request.url.endsWith('/lesson-b'))).toHaveLength(1)
  expect(detail.mock.calls.filter(([request]) => request.url.endsWith('/lesson-a'))).toHaveLength(2)
})

it('leaves manual recovery available after both detail attempts fail', async () => {
  const detail = vi.fn<(request: Request) => Promise<Response>>().mockImplementation(async () => failed())
  let historyReads = 0
  const { http } = mount(detail, () => ++historyReads === 1
    ? [activity]
    : [{ ...activity, state: 'ready', version: 4 }])
  await advance(1)
  expect(history().getByText('生成中')).toBeVisible()
  await advance(2500)
  await advance(2500)
  expect(detail).toHaveBeenCalledTimes(2)
  await advance(10000)
  expect(detail).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('alert')).toHaveTextContent('短暂无法读取记录')
  fireEvent.click(screen.getByRole('button', { name: '刷新记录' }))
  await advance(1)
  expect(http.mock.calls.filter(([request]) => request.url.endsWith('/teaching-activities'))).toHaveLength(2)
  expect(history().getByText('可继续')).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('publishes a settled sibling without recycling an outstanding record lease or starting another round', async () => {
  const second = { ...activity, id: 'lesson-b', kind: 'assignment_review', input: { title: '学习记录 B', objectives: '' } }
  let finishA!: (response: Response) => void
  const held = new Promise<Response>((done) => { finishA = done })
  const detail = vi.fn<(request: Request) => Promise<Response>>(async (request) => request.url.endsWith('/lesson-a')
    ? held
    : Response.json({ ...second, state: 'published', version: 4 }))
  let listReads = 0
  const panel = mount(detail, () => ++listReads === 1 ? [activity, second] : [])
  const row = (title: string) => history().getByRole('button', { name: new RegExp(title) })
  await advance(1)
  expect(history().getAllByText('生成中')).toHaveLength(2)
  await advance(2500)
  await advance(1)
  expect(detail).toHaveBeenCalledTimes(2)
  const a = detail.mock.calls.find(([req]) => req.url.endsWith('/lesson-a'))?.[0]
  expect(a?.signal.aborted).toBe(false)
  expect(row('学习记录 A')).toHaveTextContent('生成中')
  expect(row('学习记录 B')).toHaveTextContent('已发布')
  await advance(10_000)
  expect(detail).toHaveBeenCalledTimes(2)
  expect(a?.signal.aborted).toBe(false)
  panel.switchOwner()
  expect(a?.signal.aborted).toBe(true)
  await act(async () => finishA(completed()))
  await advance(1)
  expect(history().queryByRole('button', { name: /学习记录 [AB]/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

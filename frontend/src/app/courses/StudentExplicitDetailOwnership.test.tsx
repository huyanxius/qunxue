import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { AppRoutes } from '../App'
import { AccountProvider, useAccount } from '../../modules/account'

vi.mock('./CourseShader', () => ({ CourseShader: () => null }))

const route = '/courses?view=student&kb_id=fixture-course&teaching=1#fixture'
const login = '/login?redirect=' + encodeURIComponent(route)
const course = {
  id: 'fixture-course', name: '合成课程', description: '', viewer_access: 'reader',
  sharing_enabled: true, documents: [], ready_document_count: 0,
}
const coursePath = `/api/shared-knowledge-bases/${course.id}`
const historyPath = `${coursePath}/teaching-activities`
const detailPath = '/api/teaching-activities/fixture-first'
const accountKey = ['account', 'session'] as const
const user = 'fixture-student'
const firstSession = 'fixture-session-1'
const secondSession = 'fixture-session-2'
const summaryKey = ['private', user, firstSession, 'teaching', 'student', course.id, 'activity-history'] as const
const currentHistory = '新会话自己的记录'
const oldHistory = '旧会话的记录'
const json = (body: unknown, status = 200) => Response.json(body, { status })
const expired = () => json({ error: { message: '合成会话已过期' } }, 401)
const row = (session: string, revision = 1) => ({
  id: session === firstSession ? 'fixture-first' : 'fixture-second', course_id: course.id,
  owner_user_id: user, kind: 'learning_check', state: 'ready', version: revision,
  shared_with_teacher: false, created_at: '', updated_at: '',
  input: { title: session === firstSession ? oldHistory : currentHistory },
  result: { stage: 'feedback', feedback: `合成学习反馈 第 ${revision} 版` },
})

function defer() {
  let release!: (response: Response) => void
  const promise = new Promise<Response>((resolve) => { release = resolve })
  return { promise, release }
}

function SessionProbe() {
  const { retrySession, sessionState } = useAccount()
  const location = useLocation()
  return <>
    <button type="button" onClick={retrySession}>验证合成会话</button>
    <output data-testid="student-owner">{sessionState.status === 'authenticated' ? sessionState.session.sessionId : sessionState.status}</output>
    <output data-testid="student-path">{location.pathname + location.search + location.hash}</output>
  </>
}

function mountCourse(override: (path: string, session: string) => Response | Promise<Response> | undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: 3, retryDelay: 0, staleTime: 30_000 } } })
  const trace: { path: string; request: Request; session: string }[] = []
  let session = ''
  let reads = 0
  vi.stubGlobal('fetch', (request: Request) => {
    const path = new URL(request.url).pathname
    trace.push({ path, request, session })
    if (path === '/api/session') {
      session = `fixture-session-${++reads}`
      return Promise.resolve(json({ session_id: session, version: 1, status: 'active', allowed_actions: ['logout'],
        user: { user_id: user, email: 'student@example.invalid', display_name: '合成学生' } }))
    }
    const overridden = override(path, session)
    return Promise.resolve(overridden ?? (
      path === '/api/course-profile' ? json({ role: 'student', guide_dismissed: true })
      : path === '/api/shared-knowledge-bases' ? json({ items: [course] })
      : path === coursePath ? json(course)
      : path === historyPath ? json({ items: [row(session)] })
      : json({ items: [] })
    ))
  })

  render(<QueryClientProvider client={client}><AccountProvider>
    <MemoryRouter initialEntries={[route]}><SessionProbe /><AppRoutes /></MemoryRouter>
  </AccountProvider></QueryClientProvider>)
  return {
    client, trace,
    owner: () => screen.getByTestId('student-owner').textContent,
    path: () => screen.getByTestId('student-path').textContent,
    detailReads: () => trace.filter(({ path }) => path === detailPath),
    historyReads: () => trace.filter(({ path }) => path === historyPath),
    switchSession: () => fireEvent.click(screen.getByRole('button', { name: '验证合成会话' })),
    expectRotatedHistory() {
      const sessions = trace.filter(({ path }) => path === historyPath).map(({ session }) => session)
      expect(sessions[0]).toBe(firstSession)
      // The existing course hierarchy may refetch once while remounting for session 2.
      expect(sessions.slice(1)).toContain(secondSession)
      expect(new Set(sessions.slice(1))).toEqual(new Set([secondSession]))
      expect(sessions.length).toBeLessThanOrEqual(3)
    },
    expectOnlyReads() { expect(trace.every(({ request }) => request.method === 'GET' && request.credentials === 'include')).toBe(true) },
  }
}

function releaseAtNewSessionCache(
  f: ReturnType<typeof mountCourse>, signal: AbortSignal, release: () => void,
) {
  const edge: { domOwner: string | null; aborted: boolean }[] = []
  const cancel = f.client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.query.queryHash !== JSON.stringify(accountKey) || edge.length) return
    const owner = f.client.getQueryData<{ sessionId: string }>(accountKey)
    if (owner?.sessionId === secondSession) {
      edge.push({ domOwner: f.owner(), aborted: signal.aborted })
      release()
    }
  })
  return { edge, cancel }
}

const history = () => within(screen.getByRole('region', { name: '我的记录' }))
async function openOldHistory() {
  // Wait for the real authenticated lazy panel, not a one-second cold import.
  const rail = await screen.findByRole('region', { name: '我的记录' }, { timeout: 4000 })
  fireEvent.click(await within(rail).findByRole('button', { name: new RegExp(oldHistory) }))
}
const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')
beforeAll(async () => {
  await import('./CoursesPageView')
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') },
  })
})
afterAll(() => {
  if (close) Object.defineProperty(HTMLDialogElement.prototype, 'close', close)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})
afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals() })

it('aborts an old explicit detail at the account cache change, before the old student view unmounts', async () => {
  const old = defer()
  const f = mountCourse((path, session) => path === detailPath && session === firstSession ? old.promise : undefined)
  await openOldHistory()
  await waitFor(() => expect(f.detailReads()).toHaveLength(1))
  const { request } = f.detailReads()[0]
  expect(request.signal.aborted).toBe(false)
  // Keep the promise pending even after abort to also verify the SDK's stale 401 gate.
  const control = releaseAtNewSessionCache(f, request.signal, () => old.release(expired()))
  try {
    f.switchSession()
    await waitFor(() => expect(control.edge).toEqual([{ domOwner: firstSession, aborted: true }]))
    expect(await screen.findByRole('button', { name: new RegExp(currentHistory) })).toBeVisible()
    expect(f.owner()).toBe(secondSession)
    expect(f.path()).toBe(route)
    expect(history().queryByRole('button', { name: new RegExp(oldHistory) })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(f.detailReads()).toHaveLength(1)
    f.expectRotatedHistory()
    f.expectOnlyReads()
  } finally { control.cancel() }
})

it('still ignores an old explicit detail 401 delivered after the new student view is visible', async () => {
  const old = defer()
  const f = mountCourse((path, session) => path === detailPath && session === firstSession ? old.promise : undefined)
  await openOldHistory()
  await waitFor(() => expect(f.detailReads()).toHaveLength(1))
  f.switchSession()
  expect(await screen.findByRole('button', { name: new RegExp(currentHistory) })).toBeVisible()
  expect(f.detailReads()[0].request.signal.aborted).toBe(true)
  await act(async () => { old.release(expired()) })
  expect(f.owner()).toBe(secondSession)
  expect(f.path()).toBe(route)
  expect(f.detailReads()).toHaveLength(1)
  f.expectRotatedHistory()
  f.expectOnlyReads()
})

it('continues to cancel the existing student history query at the same account cache edge', async () => {
  const old = defer()
  const f = mountCourse((path, session) => path === historyPath && session === firstSession ? old.promise : undefined)
  await waitFor(() => expect(f.historyReads()).toHaveLength(1))
  const { request } = f.historyReads()[0]
  expect(request.signal.aborted).toBe(false)
  const control = releaseAtNewSessionCache(f, request.signal, () => old.release(expired()))
  try {
    f.switchSession()
    await waitFor(() => expect(control.edge).toEqual([{ domOwner: firstSession, aborted: true }]))
    expect(await screen.findByRole('button', { name: new RegExp(currentHistory) })).toBeVisible()
    expect(f.owner()).toBe(secondSession)
    expect(f.path()).toBe(route)
    f.expectRotatedHistory()
    expect(f.detailReads()).toHaveLength(0)
    f.expectOnlyReads()
  } finally { control.cancel() }
})

it('lets a genuine current detail 401 retain the original login redirect', async () => {
  const f = mountCourse((path) => path === detailPath ? expired() : undefined)
  await openOldHistory()
  await waitFor(() => expect(f.path()).toBe(login))
  expect(f.owner()).toBe('expired')
  expect(f.detailReads()).toHaveLength(1)
  expect(f.historyReads()).toHaveLength(1)
  f.expectOnlyReads()
})

it('preserves the click lock, independent fresh reads and manual refresh without retaining any detail data', async () => {
  const first = defer()
  let revision = 0
  const f = mountCourse((path, session) => {
    if (path !== detailPath) return
    revision += 1
    if (revision === 1) return first.promise
    if (revision === 2) return json({ error: { message: '合成详情暂不可读' } }, 503)
    return json(row(session, revision))
  })
  const privateDetailData: unknown[] = []
  const cancel = f.client.getQueryCache().subscribe(({ query }) => {
    if (query.queryKey.includes('explicit-detail') && query.state.data != null) {
      privateDetailData.push(query.state.data)
    }
  })
  const historyButton = () => history().getByRole('button', { name: new RegExp(oldHistory) })
  try {
    await openOldHistory()
    await waitFor(() => expect(f.detailReads()).toHaveLength(1))
    expect(historyButton()).toBeDisabled()
    fireEvent.click(historyButton())
    expect(f.detailReads()).toHaveLength(1)
    await act(async () => { first.release(json(row(firstSession))) })
    expect(await screen.findByText('合成学习反馈 第 1 版')).toBeVisible()
    fireEvent.click(historyButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('合成详情暂不可读')
    expect(f.detailReads()).toHaveLength(2)
    expect(f.historyReads()).toHaveLength(1)
    expect(screen.getByText('合成学习反馈 第 1 版')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '刷新记录' }))
    expect(await screen.findByText('合成学习反馈 第 3 版')).toBeVisible()
    await waitFor(() => expect(f.historyReads()).toHaveLength(2))
    expect(f.detailReads()).toHaveLength(3)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(privateDetailData).toEqual([])
    expect(f.client.getQueryCache().getAll().filter(({ queryKey }) => queryKey.includes('explicit-detail'))).toEqual([])
    expect(JSON.stringify(f.client.getQueryData(summaryKey))).not.toContain('合成学习反馈')
    expect(f.path()).toBe(route)
    f.expectOnlyReads()
  } finally { cancel() }
})

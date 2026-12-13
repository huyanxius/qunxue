import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { AccountProvider, useAccount } from '../../modules/account'
import { AppRoutes } from '../App'

const label = '合成甲课'
const otherLabel = '合成乙课'
const teachingPath = (key: string, course = 'course-a') => `/api/shared-knowledge-bases/${course}/${key}`
const settingsPath = teachingPath('teaching-settings')
const activitiesPath = teachingPath('teaching-activities')
const sessionPath = '/api/session'
const json = (value: unknown, status = 200) => Response.json(value, { status })
const teachingFailure = (message: string, status = 503) => json({ error: { message } }, status)
const withdrawn = () => teachingFailure('合成会话已过期', 401)
const settings = (objectives: string) => json({ course_id: 'course-a', version: 1, objectives, rubric: [] })
const activities = (items: unknown[] = []) => json({ items })

function heldResponse() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}

function AccountsProbe() {
  const { retrySession, sessionState } = useAccount()
  const location = useLocation()
  return <>
    <button type="button" onClick={retrySession}>验证测试会话</button>
    <output data-testid="overview-session">{sessionState.status === 'authenticated'
      ? sessionState.session.sessionId : sessionState.status}</output>
    <output data-testid="overview-location">{location.pathname + location.search}</output>
  </>
}

type Scope = {
  access?: 'owner' | 'reader'
  signedOut?: boolean
  read: (path: string, session: string) => Response | Promise<Response>
}

function renderCourse({ access = 'owner', signedOut = false, read }: Scope) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: 1, staleTime: 30_000, refetchOnWindowFocus: false } },
  })
  let sessionNumber = 0
  let activeSession = ''
  const trace: { path: string; session: string; request: Request }[] = []
  const role = access === 'owner' ? 'teacher' : 'student'
  const url = `/courses?view=${role}&kb_id=course-a&section=overview`
  function course(id: string) {
    return { id, name: id === 'course-a' ? label : otherLabel, description: '', viewer_access: access,
      sharing_enabled: access === 'reader', documents: [], ready_document_count: 0 }
  }
  vi.stubGlobal('fetch', async (request: Request) => {
    const path = new URL(request.url).pathname
    trace.push({ path, session: activeSession, request })
    if (path === sessionPath) {
      if (signedOut) return withdrawn()
      activeSession = `overview-session-${++sessionNumber}`
      return json({ session_id: activeSession, status: 'active', version: 1, allowed_actions: ['logout'],
        user: { user_id: 'overview-user', email: 'overview@example.invalid', display_name: '合成师生' } })
    }
    if (path === '/api/course-profile') return json({ role, guide_dismissed: true })
    if (path === '/api/shared-knowledge-bases') return json({ items: [course('course-a'), course('course-b')] })
    if (path === '/api/shared-knowledge-bases/course-a') return json(course('course-a'))
    if (path === '/api/shared-knowledge-bases/course-b') return json(course('course-b'))
    if (path.endsWith('/learning-summary')) return json({ sample_count: 0, issues: [], updated_at: null })
    if (path.endsWith('/teaching-activities') || path.endsWith('/teaching-settings')) return read(path, activeSession)
    return json({ items: [] })
  })
  const view = render(<QueryClientProvider client={client}><AccountProvider>
    <MemoryRouter initialEntries={[url]}><AppRoutes /><AccountsProbe /></MemoryRouter>
  </AccountProvider></QueryClientProvider>)
  const teachingReads = () => trace.filter(({ path }) => path.endsWith('/teaching-settings') || path.endsWith('/teaching-activities'))
  return {
    client, url, view, trace, teachingReads,
    async pendingOverview() {
      expect(await screen.findByText('正在读取教学记录')).toBeVisible()
      await waitFor(() => expect(teachingReads()).toHaveLength(2))
      return teachingReads()
    },
    expectReadsOnly() { expect(trace.every(({ request }) => request.method === 'GET')).toBe(true) },
  }
}

// Existing course route uses native dialog methods not implemented by jsdom.
const closeDescriptor = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true,
    value(this: HTMLDialogElement) { this.removeAttribute('open') } })
})
afterAll(() => {
  if (closeDescriptor) Object.defineProperty(HTMLDialogElement.prototype, 'close', closeDescriptor)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('course teaching overview request ownership', () => {
  it.each(['settings-pending', 'settings-failed', 'release-after-view'] as const)('does not let old overview reads expire a new session (%s)', async (scenario) => {
    const oldSettings = heldResponse()
    const oldList = heldResponse()
    const f = renderCourse({ read(path, session) {
      if (session === 'overview-session-1') return path === settingsPath
        ? scenario === 'settings-failed' ? teachingFailure('甲课设置暂时失败') : oldSettings.promise
        : oldList.promise
      return path === settingsPath ? settings('新会话的课程目标') : activities()
    } })
    if (scenario !== 'settings-failed') await f.pendingOverview()
    else expect(await screen.findByRole('alert')).toHaveTextContent('甲课设置暂时失败')
    await waitFor(() => expect(f.teachingReads()).toHaveLength(2))
    const oldReads = f.teachingReads()
    function releaseOldReads() {
      // Ignore the abort in this mock so the real HTTP client must also discard the late status.
      oldSettings.resolve(settings('过期课程目标'))
      oldList.resolve(withdrawn())
    }
    let transition: { rendered: string | null; settings: boolean; list: boolean } | undefined
    const unsubscribe = f.client.getQueryCache().subscribe((event) => {
      if (transition || event.type !== 'updated' || event.query.queryKey.join('/') !== 'account/session') return
      const session = event.query.state.data as { sessionId?: string } | undefined
      if (session?.sessionId !== 'overview-session-2') return
      transition = {
        rendered: screen.getByTestId('overview-session').textContent,
        settings: oldReads.find(({ path }) => path === settingsPath)!.request.signal.aborted,
        list: oldReads.find(({ path }) => path === activitiesPath)!.request.signal.aborted,
      }
      if (scenario !== 'release-after-view') releaseOldReads()
    })
    try {
      fireEvent.click(screen.getByRole('button', { name: '验证测试会话' }))
      await waitFor(() => expect(transition).toBeDefined())
      expect(transition?.rendered).toBe('overview-session-1')
      expect(await screen.findByText('新会话的课程目标')).toBeVisible()
      if (scenario === 'release-after-view') await act(async () => { releaseOldReads() })
      expect(screen.getByTestId('overview-session')).toHaveTextContent('overview-session-2')
      expect(transition?.settings).toBe(scenario !== 'settings-failed')
      expect(transition?.list).toBe(true)
      expect(screen.getByTestId('overview-location')).toHaveTextContent(f.url)
      expect(screen.queryByText('过期课程目标')).not.toBeInTheDocument()
      expect(f.teachingReads().filter(({ session }) => session === 'overview-session-2')).toHaveLength(2)
      expect(f.trace.filter(({ path }) => path === sessionPath)).toHaveLength(2)
      f.expectReadsOnly()
    } finally { unsubscribe() }
  })

  it('still signs out when an overview read for the current session is rejected', async () => {
    const current = heldResponse()
    const f = renderCourse({ read: (path) => path === settingsPath ? settings('当前目标') : current.promise })
    await f.pendingOverview()
    await act(async () => { current.resolve(withdrawn()) })
    expect(await screen.findByLabelText('邮箱')).toBeVisible()
    expect(screen.getByTestId('overview-location')).toHaveTextContent(`/login?redirect=${encodeURIComponent(f.url)}`)
    expect(screen.getByTestId('overview-session')).toHaveTextContent('expired')
    f.expectReadsOnly()
  })

  it.each(['owner', 'reader'] as const)('releases both old overview reads but keeps the classroom authority reads (%s)', async (access) => {
    const staleSettings = heldResponse()
    const staleList = heldResponse()
    let moved = false
    const f = renderCourse({ access, read: (path) => path === settingsPath
      ? moved ? settings('课堂授权设置') : staleSettings.promise
      : moved ? activities() : staleList.promise })
    const obsolete = await f.pendingOverview()
    moved = true
    const button = access === 'owner' ? '备课与批改' : '学习与作业'
    const commands = screen.getByRole('region', { name: '课程操作' })
    const target = [...commands.querySelectorAll('button')].find((element) => element.textContent === button)
    expect(target).toBeDefined()
    fireEvent.click(target!)
    await waitFor(() => expect(f.teachingReads()).toHaveLength(access === 'owner' ? 4 : 3))
    expect(f.teachingReads().slice(2).map(({ path }) => path).sort()).toEqual(
      access === 'owner' ? [activitiesPath, settingsPath].sort() : [activitiesPath],
    )
    await act(async () => {
      staleSettings.resolve(settings('不属于新页面的目标'))
      staleList.resolve(activities())
    })
    expect(obsolete.map(({ request }) => request.signal.aborted)).toEqual([true, true])
    expect(screen.getByTestId('overview-location')).toHaveTextContent('teaching=1')
    expect(screen.queryByText('不属于新页面的目标')).not.toBeInTheDocument()
    f.expectReadsOnly()
  })

  it('cancels the old course while preserving the new course error and not rendering a partial success', async () => {
    const aSettings = heldResponse()
    const aList = heldResponse()
    const f = renderCourse({ read(path) {
      if (path === settingsPath) return aSettings.promise
      if (path === activitiesPath) return aList.promise
      return path.endsWith('/teaching-settings') ? settings('乙课半份目标') : teachingFailure('乙课列表暂时不可用')
    } })
    const obsolete = await f.pendingOverview()
    fireEvent.click(screen.getByRole('button', { name: '返回课程' }))
    fireEvent.click(await screen.findByRole('button', { name: `打开课程 ${otherLabel}` }))
    expect(await screen.findByRole('alert')).toHaveTextContent('乙课列表暂时不可用')
    await act(async () => {
      aSettings.resolve(settings('甲课迟到目标'))
      aList.resolve(activities())
    })
    expect(obsolete.map(({ request }) => request.signal.aborted)).toEqual([true, true])
    expect(screen.queryByText('甲课迟到目标')).not.toBeInTheDocument()
    expect(screen.queryByText('乙课半份目标')).not.toBeInTheDocument()
    expect(screen.queryByText('0 份作业待处理')).not.toBeInTheDocument()
    expect(f.teachingReads()).toHaveLength(4)
    expect(screen.getByTestId('overview-location')).toHaveTextContent('kb_id=course-b')
    f.expectReadsOnly()
  })

  it.each([true, false])('retains empty and legacy result behavior for students (empty=%s)', async (empty) => {
    const legacy = { kind: 'learning_check', state: 'draft' }
    const f = renderCourse({ access: 'reader', read: (path) => path === settingsPath
      ? settings('合成课程目标')
      : activities(empty ? [] : [
        { ...legacy, id: 'legacy' }, { ...legacy, id: 'null', result: null },
        { ...legacy, id: 'feedback', result: { stage: 'feedback' } },
        { ...legacy, id: 'complete', result: { stage: 'complete' } },
      ]) })
    expect(await screen.findByText(`${empty ? 0 : 2} 条学习记录未完成`)).toBeVisible()
    expect(screen.getByText('合成课程目标')).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(f.teachingReads()).toHaveLength(2)
    f.expectReadsOnly()
  })

  it('does not read teaching data without a signed-in course route', async () => {
    const f = renderCourse({ signedOut: true, read: () => { throw new Error('Unexpected teaching read') } })
    expect(await screen.findByLabelText('邮箱')).toBeVisible()
    expect(f.teachingReads()).toHaveLength(0)
    f.expectReadsOnly()
  })

  it.each(['owner', 'reader'] as const)('caches counts without submissions or feedback for %s', async (access) => {
    const input = { title: '未公开题目', submission_text: '合成作答', practice_answer: '合成练习' }
    const result = { teacher_feedback: '合成评语', citations: [{ quote: '合成引文' }] }
    const source = [
      { id: 'a', kind: 'assignment_review', state: 'ready', input, result },
      { id: 'b', kind: 'assignment_review', state: 'published', input, result },
      { id: 'c', kind: 'learning_check', state: 'ready', input, result: { ...result, stage: 'practice' } },
      { id: 'd', kind: 'learning_check', state: 'ready', input, result: { ...result, stage: 'complete' } },
    ]
    const f = renderCourse({ access, read: (path) => path === settingsPath
      ? settings('合成课程目标') : activities(source) })
    const count = access === 'owner' ? '1 份作业待处理' : '1 条学习记录未完成'
    expect(await screen.findByText(count)).toBeVisible()
    const overview = () => f.client.getQueryCache().getAll().filter((q) => q.queryKey.includes('course-overview'))
    expect(overview().find((q) => q.queryKey.at(-1) === 'activities')?.state.data).toStrictEqual([
      { kind: 'assignment_review', state: 'ready' },
      { kind: 'assignment_review', state: 'published' },
      { kind: 'learning_check', state: 'ready', result: { stage: 'practice' } },
      { kind: 'learning_check', state: 'ready', result: { stage: 'complete' } },
    ])
    expect(f.teachingReads()).toHaveLength(2)
    f.expectReadsOnly()
    f.view.unmount()
    await waitFor(() => expect(overview()).toHaveLength(0))
  })
})

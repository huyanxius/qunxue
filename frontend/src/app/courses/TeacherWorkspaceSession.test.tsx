import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { AccountProvider, useAccount, type AccountSession } from '../../modules/account'
import type { SharedCourse } from '../../modules/shared-knowledge'
import { TeacherTeachingPanel } from '../../modules/teaching-assistant'

const course: SharedCourse = {
  id: 'course-a', name: '测试课程', description: '', access: 'owner', sharingEnabled: false,
  shareToken: null, readyDocumentCount: 0, documents: [],
}
const user = { user_id: 'teacher-a', email: 'teacher@example.invalid', display_name: '合成教师' }
const accountKey = ['account', 'session'] as const
const record = {
  id: 'lesson-a', course_id: course.id, owner_user_id: user.user_id, kind: 'lesson_plan', state: 'ready',
  version: 1, input: { title: '合成教案', duration_minutes: 45 }, shared_with_teacher: false,
  result: { markdown: '合成课堂内容' }, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
}
const coursePath = `/api/shared-knowledge-bases/${course.id}`
const listPath = coursePath + '/teaching-activities'
const recordPath = '/api/teaching-activities/' + record.id
const sourcePath = recordPath + '/source'
const materialContextPath = '/api/agent/material-context'
const materialListPath = '/api/agent/materials'
const uploadPath = '/api/research-tasks/task-a/materials'
const attachmentPath = uploadPath + '/attachment-a'
const readyAttachment = { material_id: 'attachment-a', task_id: 'task-a', filename: '讲义.txt', status: 'ready' }
const draft = { ...record, id: 'new-draft', state: 'draft', result: null }
const runPath = (id: string) => '/api/teaching-activities/' + id + '/run'
const json = (body: unknown, status = 200) => Response.json(body, { status })
const denied = () => json({ error: { message: '凭据到期' } }, 401)
const pathname = (request: Request) => new URL(request.url).pathname
const openForm = async () => fireEvent.click(await screen.findByRole('button', { name: '新建备课' }))
const openRecord = async () => {
  const history = within(await screen.findByRole('region', { name: '教学活动历史' }))
  fireEvent.click(await history.findByRole('button', { name: /合成教案/ }))
}
function selectFile() {
  fireEvent.change(screen.getByLabelText('上传讲义或作业'), {
    target: { files: [new File(['课堂证据'], '讲义.txt', { type: 'text/plain' })] },
  })
}
function deferred() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { resolve, promise }
}

function AccountScreen() {
  const { sessionState, retrySession } = useAccount()
  const current = sessionState.status === 'authenticated' ? sessionState.session.sessionId : sessionState.status
  return <><button onClick={retrySession}>复核验收会话</button><output data-testid="workspace-session">{current}</output>
    {sessionState.status === 'authenticated' && <TeacherTeachingPanel course={course} />}</>
}

const sessionShown = () => screen.getByTestId('workspace-session').textContent

function setup(route: (path: string, request: Request) => Response | Promise<Response> | undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  // Begin after the old session is established; only the rotation is under test.
  client.setQueryData<AccountSession>(accountKey, { sessionId: 'session-1',
    user: { userId: user.user_id, email: user.email, displayName: user.display_name }, expiresAt: '2026-12-08T00:00:00Z' })
  const requests: Request[] = []
  vi.stubGlobal('fetch', (request: Request) => {
    requests.push(request)
    const path = pathname(request)
    if (path === '/api/session') return json({ session_id: 'session-2',
      status: 'active', version: 1, allowed_actions: ['logout'], user })
    const override = route(path, request)
    if (override) return override
    if (path === coursePath + '/teaching-settings') return json({ course_id: course.id, version: 1, objectives: '目标', rubric: [] })
    if (path === coursePath + '/learning-summary') return json({ sample_count: 0, issues: [] })
    if (request.method === 'GET' && path === listPath) return json({ items: [record] })
    if (request.method === 'GET' && path === recordPath) return json(record)
    if (path === sourcePath || path === materialListPath) return json({ items: [] })
    throw new Error('Unexpected request ' + request.method + ' ' + path)
  })
  const mounted = render(<QueryClientProvider client={client}><AccountProvider><AccountScreen /></AccountProvider></QueryClientProvider>)
  return {
    async rotate(release: () => void, request?: Request) {
      let edge: { rendered: string | null; aborted: boolean | undefined } | undefined
      const unsubscribe = client.getQueryCache().subscribe((event) => {
        if (edge || event.type !== 'updated' || event.query.queryHash !== JSON.stringify(accountKey)) return
        if ((event.query.state.data as { sessionId?: string } | undefined)?.sessionId !== 'session-2') return
        // AccountProvider has evicted the old private queries, but React hasn't committed the new tree.
        edge = { rendered: sessionShown(), aborted: request?.signal.aborted }
        release()
      })
      try {
        fireEvent.click(screen.getByRole('button', { name: '复核验收会话' }))
        await waitFor(() => expect(edge).toBeDefined())
        return edge
      } finally {
        unsubscribe()
      }
    },
    mounted,
    latest: (path: string) => requests.filter((request) => pathname(request) === path).at(-1),
    writes: () => requests.filter((request) => request.method !== 'GET').map((request) => [request.method, pathname(request)]),
  }
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each(['materials', 'detail', 'source', 'poll', 'attachment'] as const)('retirement cancels the old %s before React changes session and ignores its late 401', async (part) => {
  const pending = deferred()
  let detailReads = 0
  const path = { materials: materialListPath, detail: recordPath, source: sourcePath, poll: recordPath, attachment: attachmentPath }[part]
  const trace = setup((requested, request) => {
    if (requested === recordPath && request.method === 'GET' && part === 'poll' && ++detailReads === 1) {
      return json({ ...record, state: 'running' })
    }
    if (requested === materialContextPath) return json({ task_id: 'task-a' })
    if (requested === uploadPath) return json({ ...readyAttachment, status: 'processing' }, 201)
    if (requested === path) return pending.promise
  })
  if (part === 'materials' || part === 'attachment') {
    await openForm()
    if (part === 'attachment') selectFile()
  } else {
    await openRecord()
  }
  await waitFor(() => {
    expect(trace.latest(path)).toBeDefined()
    if (part === 'poll') expect(detailReads).toBe(2)
  }, { timeout: 3200 })
  const request = trace.latest(path)!
  expect(request.signal.aborted).toBe(false)
  // The transport intentionally returns the response even when the SDK's signal aborts.
  const edge = await trace.rotate(() => pending.resolve(denied()), request)
  await act(async () => { await pending.promise })
  expect({ ...edge, current: sessionShown() }).toEqual({ rendered: 'session-1', aborted: true, current: 'session-2' })
  expect(await screen.findByText('目标')).toBeVisible()
})

it('a 401 from the current workspace still expires the genuine account session', async () => {
  const trace = setup((path) => path === sourcePath ? denied() : undefined)
  await openRecord()
  await waitFor(() => expect(sessionShown()).toBe('expired'))
  expect(trace.latest(sourcePath)).toBeDefined()
})

it.each(['generate', 'revise', 'upload'] as const)('retirement stops the second write in %s, while an active session sends it exactly once', async (kind) => {
  const firstPath = { generate: listPath, revise: recordPath, upload: materialContextPath }[kind]
  const firstMethod = kind === 'revise' ? 'PATCH' : 'POST'
  const secondPath = { generate: runPath(draft.id), revise: runPath(record.id), upload: uploadPath }[kind]
  const first = { generate: json(draft, 201), revise: json({ ...record, version: 2 }), upload: json({ task_id: 'task-a' }) }
  async function exercise(retire: boolean, result: Response) {
    const pending = deferred()
    const trace = setup((path, request) => {
      if (path === firstPath && request.method === firstMethod) return pending.promise
      if (path === secondPath) {
        if (kind === 'upload') return json(readyAttachment, 201)
        const base = kind === 'generate' ? draft : record
        return json({ ...base, state: 'running', version: kind === 'generate' ? 2 : 3 })
      }
    })
    if (kind === 'revise') {
      await openRecord()
      const field = await screen.findByRole('textbox', { name: '局部修改要求' })
      fireEvent.change(field, { target: { value: '保留原例，补充练习。' } })
      fireEvent.click(screen.getByRole('button', { name: '保存并请助手修改' }))
    } else {
      await openForm()
      if (kind === 'upload') selectFile()
      else {
        fireEvent.change(screen.getByRole('textbox', { name: '教学目标' }), { target: { value: '合成目标' } })
        fireEvent.click(screen.getByRole('button', { name: '保存并生成' }))
      }
    }

    const sent = [[firstMethod, firstPath]]
    await waitFor(() => expect(trace.writes()).toEqual(sent))
    if (retire) {
      const edge = await trace.rotate(() => pending.resolve(result))
      expect(edge?.rendered).toBe('session-1')
    } else {
      await act(async () => { pending.resolve(result) })
    }
    await act(async () => { await pending.promise })
    if (retire) {
      expect(trace.writes()).toEqual(sent)
    } else {
      await waitFor(() => expect(trace.writes()).toEqual([...sent, ['POST', secondPath]]))
      if (kind === 'upload') expect(await screen.findByRole('checkbox', { name: '讲义.txt' })).toBeChecked()
      else expect(await screen.findByRole('heading', { name: /合成教案 · 执行中/ })).toBeVisible()
    }
    trace.mounted.unmount()
  }
  await exercise(true, first[kind].clone())
  await exercise(false, first[kind])
})

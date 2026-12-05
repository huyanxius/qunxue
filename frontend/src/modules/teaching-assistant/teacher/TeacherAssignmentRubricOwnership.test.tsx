import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppLocaleContext, type AppLocale } from '../../../i18n/appLocale'
import { PrivateQuerySessionContext } from '../../../query/privateQueryKey'
import type { SharedCourse } from '../../shared-knowledge'
import { TeacherTeachingPanel } from './TeacherTeachingPanel'

const course: SharedCourse = {
  id: 'course-a', name: '合成课程 A', description: '', access: 'owner', sharingEnabled: false,
  shareToken: null, readyDocumentCount: 0, documents: [],
}
const otherCourse = { ...course, id: 'course-b', name: '合成课程 B' }
const identity = { sessionId: 'teacher-a', user: { userId: 'teacher' } }
const courseRubric = [
  { id: 'source', title: '史料引用', max_score: 50 },
  { id: 'comparison', title: '观点比较', max_score: 30 },
  { id: 'expression', title: '行文表达', max_score: 20 },
]
const bRubric = courseRubric.map((row) => ({ ...row, title: '第二范围：' + row.title }))
const builtIn = [
  { id: 'argument', title: '论点与概念', max_score: 30 },
  { id: 'evidence', title: '材料与论证', max_score: 40 },
  { id: 'structure', title: '结构与表达', max_score: 30 },
]
const settingsPath = (id = course.id) => '/api/shared-knowledge-bases/' + id + '/teaching-settings'
const listPath = '/api/shared-knowledge-bases/' + course.id + '/teaching-activities'
const summaryPath = '/api/shared-knowledge-bases/' + course.id + '/learning-summary'
const requirements = '引用两处史料，再比较两组观点。'
const settingError = 'Synthetic scoped read returned 503.'
const settings = (rubric = courseRubric, id = course.id) => ({ course_id: id, version: 3, objectives: '', rubric })
const denied = () => Response.json({ error: { message: settingError } }, { status: 503 })
const read = (rubric = courseRubric, id = course.id) => Response.json(settings(rubric, id))
function pending() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}

function setup(readSettings: (request: Request, attempt: number) => Promise<Response> | Response, locale: AppLocale = 'zh-CN') {
  const client = new QueryClient()
  const requests: Request[] = []
  let attempts = 0
  const writes: { method: string; path: string; key: boolean; body: Record<string, unknown> }[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const path = new URL(request.url).pathname
    requests.push(request)
    if (request.method === 'GET') {
      if (path.endsWith('/teaching-settings')) return readSettings(request, ++attempts)
      if (path.endsWith('/teaching-activities') || path === '/api/agent/materials') return Response.json({ items: [] })
      if (path.endsWith('/learning-summary')) return Response.json({ sample_count: 2, issues: [], updated_at: null })
    }
    if (request.method === 'POST' && path === listPath) {
      const body = await request.json()
      writes.push({ method: request.method, path, key: request.headers.has('Idempotency-Key'), body })
      return Response.json({
        id: 'fixture-draft', course_id: course.id, owner_user_id: identity.user.userId, kind: 'assignment_review',
        version: 1, state: 'draft', shared_with_teacher: false, input: body.input,
        created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
      }, { status: 201 })
    }
    if (request.method === 'PATCH' && path === settingsPath()) {
      const body = await request.json()
      writes.push({ method: request.method, path, key: request.headers.has('Idempotency-Key'), body })
      return Response.json({ ...body, course_id: course.id, version: 4 })
    }
    throw new Error('Unexpected request ' + request.method + ' ' + path)
  })
  const view = (selected = course, auth = identity) => <QueryClientProvider client={client}>
    <PrivateQuerySessionContext.Provider value={auth}>
      <AppLocaleContext.Provider value={{ locale, setLocale: () => undefined, text: (zh, en) => locale === 'en-US' ? en : zh }}>
        <TeacherTeachingPanel course={selected} />
      </AppLocaleContext.Provider>
    </PrivateQuerySessionContext.Provider>
  </QueryClientProvider>
  const panel = render(view())
  return {
    writes, requests,
    switchTo: (selected: SharedCourse, auth: typeof identity) => panel.rerender(view(selected, auth)),
    reads: (path: string) => requests.filter(r => r.method === 'GET' && new URL(r.url).pathname === path),
  }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const launch = (locale: AppLocale = 'zh-CN') => fireEvent.click(screen.getByRole('button', { name: locale === 'en-US' ? 'Review an assignment' : '批改作业' }))
const requirementInput = () => screen.getByLabelText('作业要求', { exact: true })
const draft = () => screen.getByRole('button', { name: '保存草稿' })
const criterion = () => screen.getByLabelText('维度 1', { exact: true })

async function assertDraft(state: ReturnType<typeof setup>, expected: typeof courseRubric) {
  fireEvent.click(draft())
  expect(await screen.findByText('草稿已保存', { exact: true })).toBeVisible()
  const newDrafts = state.writes.filter(x => x.method === 'POST')
  expect(newDrafts).toEqual([{ method: 'POST', path: listPath, key: true, body: {
    kind: 'assignment_review', source_activity_id: null, shared_with_teacher: false,
    input: expect.objectContaining({ requirements, rubric: expected }),
  } }])
}
function typeRequirements() { fireEvent.change(requirementInput(), { target: { value: requirements } }) }

it('blocks both inherited writes before a confirmed read, then persists the exact criteria without losing form input', async () => {
  const settingsRead = pending()
  const state = setup(() => settingsRead.promise)
  expect(await screen.findByText(/当前样本 2 份/)).toBeVisible()
  launch()
  typeRequirements()
  expect(screen.getByText('正在读取课程评价标准，可以先填写作业要求。')).toBeVisible()
  expect(screen.queryByLabelText('维度 1')).not.toBeInTheDocument()
  expect(draft()).toBeDisabled()
  expect(screen.getByRole('button', { name: '保存并生成' })).toBeDisabled()
  fireEvent.click(draft())
  fireEvent.submit(requirementInput().closest('form')!)
  expect(state.requests.filter(x => x.method !== 'GET')).toHaveLength(0)
  await act(async () => settingsRead.resolve(read()))
  expect(criterion()).toHaveValue(courseRubric[0].title)
  expect(requirementInput()).toHaveValue(requirements)
  await assertDraft(state, courseRubric)
  expect(state.reads(settingsPath())).toHaveLength(1)
})

it('localizes a failed read and retries only that GET, preserving requirements and settled overview', async () => {
  const retry = pending()
  const state = setup((_request, attempt) => attempt === 1 ? denied() : retry.promise, 'en-US')
  launch('en-US')
  typeRequirements()
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the course criteria: ' + settingError)
  expect(draft()).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry course criteria' }))
  expect(screen.getByText('Loading the course criteria. You can enter the assignment requirements now.')).toBeVisible()
  expect(screen.getByText(/Sample: 2 assignments/)).toBeVisible()
  await waitFor(() => expect(state.reads(settingsPath())).toHaveLength(2))
  expect(state.reads(listPath)).toHaveLength(1)
  expect(state.reads(summaryPath)).toHaveLength(1)
  expect(state.requests.filter(x => x.method !== 'GET')).toHaveLength(0)
  await act(async () => retry.resolve(read()))
  expect(requirementInput()).toHaveValue(requirements)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  await assertDraft(state, courseRubric)
})

it.each(['while loading', 'after failure', 'after a late success'] as const)('keeps explicit custom criteria %s', async (when) => {
  const settingsRead = pending()
  const state = setup(() => settingsRead.promise)
  launch()
  typeRequirements()
  if (when === 'after failure') await act(async () => settingsRead.resolve(denied()))
  fireEvent.click(screen.getByRole('button', { name: '自定义本次评价标准' }))
  const custom = { ...builtIn[0], title: '本次自定义证据说明', max_score: 37 }
  fireEvent.change(criterion(), { target: { value: custom.title } })
  fireEvent.change(screen.getAllByRole('spinbutton', { name: '满分' })[0], { target: { value: custom.max_score } })
  if (when === 'after a late success') await act(async () => settingsRead.resolve(read()))
  expect(criterion()).toHaveValue(custom.title)
  await assertDraft(state, [custom, ...builtIn.slice(1)])
  if (when === 'while loading') await act(async () => settingsRead.resolve(read()))
  expect(state.reads(settingsPath())).toHaveLength(1)
})

it('keeps the existing built-in criteria only when an inherited course read confirms an empty rubric', async () => {
  const state = setup(() => read([]))
  launch()
  typeRequirements()
  expect(await screen.findByDisplayValue(builtIn[0].title)).toBeVisible()
  await assertDraft(state, builtIn)
})

it.each([
  ['course B', otherCourse, identity],
  ['the next session', course, { ...identity, sessionId: 'teacher-b' }],
] as const)('aborts the failed-to-loading retry on %s and rejects its stale result', async (_, nextCourse, nextIdentity) => {
  const abandoned = pending()
  const state = setup((_request, attempt) => attempt === 1 ? denied() : attempt === 2 ? abandoned.promise : read(bRubric, nextCourse.id))
  launch()
  expect(await screen.findByRole('alert')).toHaveTextContent(settingError)
  fireEvent.click(screen.getByRole('button', { name: '重新读取课程评价标准' }))
  await waitFor(() => expect(state.reads(settingsPath())).toHaveLength(2))
  const oldRetry = state.reads(settingsPath())[1]
  expect(oldRetry.signal.aborted).toBe(false)
  state.switchTo(nextCourse, nextIdentity)
  expect(oldRetry.signal.aborted).toBe(true)
  launch()
  expect(await screen.findByDisplayValue(bRubric[0].title)).toBeVisible()
  await act(async () => abandoned.resolve(read()))
  expect(criterion()).toHaveValue(bRubric[0].title)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(state.writes).toHaveLength(0)
})

it('inherits saved criteria, never discarded edits from the settings form', async () => {
  const state = setup(() => read())
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const settingsButton = screen.getByRole('button', { name: '课程教学要求' })
  fireEvent.click(settingsButton)
  expect(await screen.findByDisplayValue(courseRubric[0].title)).toBeVisible()
  fireEvent.change(criterion(), { target: { value: '未保存，不能成为课程默认值' } })
  launch()
  expect(criterion()).toHaveValue(courseRubric[0].title)
  expect(state.writes).toHaveLength(0)
  fireEvent.click(settingsButton)
  const committed = { ...courseRubric[0], title: '明确保存的新标准' }
  fireEvent.change(criterion(), { target: { value: committed.title } })
  fireEvent.click(screen.getByRole('button', { name: '保存课程要求' }))
  expect(await screen.findByText('课程要求已保存。', { exact: true })).toBeVisible()
  launch()
  typeRequirements()
  expect(criterion()).toHaveValue(committed.title)
  await assertDraft(state, [committed, ...courseRubric.slice(1)])
  expect(state.writes.map(x => x.method)).toEqual(['PATCH', 'POST'])
  await waitFor(() => expect(state.reads(settingsPath())).toHaveLength(1))
})

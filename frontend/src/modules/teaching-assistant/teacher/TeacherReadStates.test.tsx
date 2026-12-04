import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { PrivateQuerySessionContext } from '../../../query/privateQueryKey'
import type { SharedCourse } from '../../shared-knowledge'
import { TeacherTeachingPanel } from './TeacherTeachingPanel'

const course: SharedCourse = {
  id: 'course-a', name: '合成教师课程', description: '', access: 'owner', sharingEnabled: false,
  shareToken: null, readyDocumentCount: 0, documents: [],
}
const session = { sessionId: 'teacher-session-a', user: { userId: 'teacher-a' } }
const record = {
  id: 'assignment-a', course_id: course.id, owner_user_id: session.user.userId, kind: 'assignment_review', state: 'ready',
  version: 1, input: { title: '合成可打开的作业', rubric: [] }, shared_with_teacher: true,
  result: { feedback: '保留的已获准反馈' }, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
}
const summary = { sample_count: 6, issues: [{ description: '合成共性问题', evidence: ['合成已发布依据'], activity_ids: [record.id] }] }
const prefix = '/api/shared-knowledge-bases/'
const teaching = (part: string, id = course.id) => prefix + id + '/' + part
const settingsPath = teaching('teaching-settings')
const listPath = teaching('teaching-activities')
const summaryPath = teaching('learning-summary')
const detailPath = '/api/teaching-activities/' + record.id
const sourcePath = detailPath + '/source'
const historyEmpty = '还没有教学记录，从备课或一份作业开始。'
const summaryEmpty = '暂时没有可汇总的原文依据。'
const sourceEmpty = '暂时没有可展示的片段。'
const history = () => within(screen.getByRole('region', { name: '教学活动历史' }))
const insights = () => within(screen.getByRole('region', { name: '共性困难' }))
const reader = () => within(screen.getByRole('region', { name: '文档阅读器' }))
const settings = (id = course.id) => ({ course_id: id, version: 1, objectives: '已获准的目标', rubric: [] })
const expectedOverview = [settingsPath, listPath, summaryPath].sort()
const response = (data: unknown, status = 200) => Response.json(data, { status })
function denial(area: string, status: 403 | 503) {
  return response({ error: { message: `${area}读取返回 ${status}` } }, status)
}
function deferred() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}
function setup(replace: (path: string, request: Request) => Response | Promise<Response> | undefined) {
  const queryClient = new QueryClient()
  const requests: Request[] = []
  vi.stubGlobal('fetch', (request: Request) => {
    requests.push(request)
    const route = new URL(request.url).pathname
    const fixture = replace(route, request)
    if (fixture) return fixture
    if (route.endsWith('/teaching-settings')) return response(settings())
    if (route === listPath) return response({ items: [record] })
    if (route === summaryPath) return response(summary)
    if (route === detailPath) return response(record)
    if (route === sourcePath) return response({ items: [] })
    throw new Error('Unexpected request ' + request.method + ' ' + route)
  })
  const view = (scope = course, identity = session) => <QueryClientProvider client={queryClient}><PrivateQuerySessionContext.Provider value={identity}>
    <TeacherTeachingPanel course={scope} />
  </PrivateQuerySessionContext.Provider></QueryClientProvider>
  const mounted = render(view())
  return {
    requests,
    switchScope: (scope: SharedCourse, id: typeof session) => mounted.rerender(view(scope, id)),
    routes: () => requests.map((r) => [r.method, new URL(r.url).pathname]),
    expectReads: (paths: string[]) => {
      expect(requests.every((r) => r.method === 'GET')).toBe(true)
      expect(requests.map((r) => new URL(r.url).pathname).sort()).toEqual([...paths].sort())
    },
  }
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each([403, 503] as const)('keeps the authorized summary and source action when activity rows fail with %s', async (status) => {
  const trace = setup((route) => route === listPath ? denial('活动列表', status) : undefined)
  expect(await screen.findByRole('alert')).toHaveTextContent(`活动列表读取返回 ${status}`)
  expect(await insights().findByText(/当前样本 6 份/)).toBeVisible()
  expect(insights().getByText('合成已发布依据')).toBeVisible()
  expect(history().queryByText('0 条')).not.toBeInTheDocument()
  expect(history().queryByText(historyEmpty)).not.toBeInTheDocument()
  for (const label of ['备课文稿', '待处理作业', '已发布反馈']) {
    expect(screen.getByText(label).querySelector('strong')).toHaveTextContent('—')
  }
  fireEvent.click(screen.getByRole('button', { name: '作业管理' }))
  expect(screen.queryByText(/还没有作业/)).not.toBeInTheDocument()
  trace.expectReads(expectedOverview)
  fireEvent.click(insights().getByRole('button', { name: '打开依据作业' }))
  expect(await screen.findByDisplayValue('保留的已获准反馈')).toBeVisible()
  expect(await reader().findByText(sourceEmpty)).toBeVisible()
  trace.expectReads([...expectedOverview, detailPath, sourcePath])
})

it.each([403, 503] as const)('keeps the independently authorized activity row when summary fails with %s', async (status) => {
  const trace = setup((route) => route === summaryPath ? denial('教学观察', status) : undefined)
  expect(await screen.findByRole('alert')).toHaveTextContent(`教学观察读取返回 ${status}`)
  expect(await history().findByText('1 条')).toBeVisible()
  expect(insights().queryByText(/当前样本 0 份/)).not.toBeInTheDocument()
  expect(insights().queryByText(summaryEmpty)).not.toBeInTheDocument()
  fireEvent.click(history().getByRole('button', { name: /合成可打开的作业/ }))
  expect(await screen.findByDisplayValue('保留的已获准反馈')).toBeVisible()
  await reader().findByText(sourceEmpty)
  trace.expectReads([...expectedOverview, detailPath, sourcePath])
})

it('distinguishes pending overview from confirmed 200 empty in both regions', async () => {
  const pendingList = deferred()
  const pendingSummary = deferred()
  const trace = setup((route) => route === listPath ? pendingList.promise : route === summaryPath ? pendingSummary.promise : undefined)
  await waitFor(() => trace.expectReads(expectedOverview))
  expect(history().queryByText('0 条')).not.toBeInTheDocument()
  expect(history().queryByText(historyEmpty)).not.toBeInTheDocument()
  expect(insights().queryByText(summaryEmpty)).not.toBeInTheDocument()
  await act(async () => pendingSummary.resolve(response({ sample_count: 0, issues: [] })))
  expect(await insights().findByText(summaryEmpty)).toBeVisible()
  expect(insights().getByText(/当前样本 0 份/)).toBeVisible()
  expect(history().queryByText(historyEmpty)).not.toBeInTheDocument()
  await act(async () => pendingList.resolve(response({ items: [] })))
  expect(await history().findByText(historyEmpty)).toBeVisible()
  expect(history().getByText('0 条')).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  trace.expectReads(expectedOverview)
})

it.each([403, 503, 200] as const)('never treats a pending source or a rejected %s as a successful empty source', async (status) => {
  const pending = deferred()
  const trace = setup((route) => route === sourcePath ? pending.promise : undefined)
  fireEvent.click(await history().findByRole('button', { name: /合成可打开的作业/ }))
  expect(await screen.findByDisplayValue('保留的已获准反馈')).toBeVisible()
  await waitFor(() => trace.expectReads([...expectedOverview, detailPath, sourcePath]))
  expect(reader().queryByText(sourceEmpty)).not.toBeInTheDocument()
  await act(async () => pending.resolve(status === 200 ? response({ items: [] }) : denial('原文', status)))
  if (status === 200) {
    expect(await reader().findByText(sourceEmpty)).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  } else {
    expect(await screen.findByRole('alert')).toHaveTextContent(`原文读取返回 ${status}`)
    expect(reader().queryByText(sourceEmpty)).not.toBeInTheDocument()
  }
  expect(screen.getByDisplayValue('保留的已获准反馈')).toBeVisible()
  expect(insights().getByText(/当前样本 6 份/)).toBeVisible()
  expect(history().getByRole('button', { name: /合成可打开的作业/ })).toBeVisible()
  trace.expectReads([...expectedOverview, detailPath, sourcePath])
})

it('never retains a denied previous list after a successful write and the already confirmed draft stays open', async () => {
  let reads = 0
  const saved = { ...record, id: 'saved', input: { title: '已经保存的草稿' }, state: 'draft', result: null }
  const trace = setup((route, request) => {
    if (route === listPath && request.method === 'POST') return response(saved, 201)
    if (route === listPath && ++reads === 2) return denial('刷新后的活动列表', 403)
    return undefined
  })
  expect(await history().findByRole('button', { name: /合成可打开的作业/ })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '新建备课' }))
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }))
  expect(await screen.findByRole('heading', { name: '已经保存的草稿 · 草稿' })).toBeVisible()
  expect(await history().findByText('教学记录未能读取。')).toBeVisible()
  expect(await screen.findByRole('alert')).toHaveTextContent('刷新后的活动列表读取返回 403')
  expect(history().queryByRole('button', { name: /合成可打开的作业/ })).not.toBeInTheDocument()
  expect(insights().getByText(/当前样本 6 份/)).toBeVisible()
  expect(trace.routes().filter(([m]) => m !== 'GET')).toEqual([['POST', listPath]])
})

const oldSourceText = '仅来自上一轮的合成片段'
const oldSource = { items: [{ title: '合成原文', document_id: 'document-a', segments: [{ segment_id: 'line-a', text: oldSourceText }] }] }

it('closing a pending original with another selection never reopens it or reports its late failure', async () => {
  const second = { ...record, id: 'assignment-b', input: { title: '合成第二份作业' },
    result: { feedback: '保留的第二份反馈' } }
  const secondDetail = '/api/teaching-activities/' + second.id
  const secondSource = secondDetail + '/source'
  const pending = deferred()
  const trace = setup((path) => {
    if (path === listPath) return response({ items: [record, second] })
    if (path === sourcePath) return pending.promise
    if (path === secondDetail) return response(second)
    if (path === secondSource) return response({ items: [] })
    return undefined
  })
  fireEvent.click(await history().findByRole('button', { name: /合成可打开的作业/ }))
  expect(await screen.findByDisplayValue('保留的已获准反馈')).toBeVisible()
  expect(await reader().findByText('正在读取原文结构')).toBeVisible()
  const abandoned = trace.requests.find((request) => new URL(request.url).pathname === sourcePath)!
  expect(abandoned.signal.aborted).toBe(false)
  fireEvent.click(history().getByRole('button', { name: /合成第二份作业/ }))
  expect(abandoned.signal.aborted).toBe(true)
  expect(await screen.findByDisplayValue('保留的第二份反馈')).toBeVisible()
  expect(await reader().findByText(sourceEmpty)).toBeVisible()
  await act(async () => pending.resolve(denial('已放弃的原文', 503)))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(reader().queryByText('正在读取原文结构')).not.toBeInTheDocument()
  expect(reader().getByText(sourceEmpty)).toBeVisible()
  expect(screen.getByDisplayValue('保留的第二份反馈')).toBeVisible()
  trace.expectReads([...expectedOverview, detailPath, sourcePath, secondDetail, secondSource])
})

it('clears previously read original content when the current source request is forbidden', async () => {
  let calls = 0
  const trace = setup((path) => path === sourcePath
    ? ++calls === 1 ? response(oldSource) : denial('当前原文', 403) : undefined)
  fireEvent.click(await history().findByRole('button', { name: /合成可打开的作业/ }))
  expect(await screen.findByDisplayValue('保留的已获准反馈')).toBeVisible()
  expect(await reader().findByText(oldSourceText)).toBeVisible()
  fireEvent.click(history().getByRole('button', { name: /合成可打开的作业/ }))
  expect(await screen.findByRole('alert')).toHaveTextContent('当前原文读取返回 403')
  expect(reader().queryByText(oldSourceText)).not.toBeInTheDocument()
  expect(reader().queryByText(sourceEmpty)).not.toBeInTheDocument()
  expect(screen.getByDisplayValue('保留的已获准反馈')).toBeVisible()
  trace.expectReads([...expectedOverview, detailPath, sourcePath, detailPath, sourcePath])
})

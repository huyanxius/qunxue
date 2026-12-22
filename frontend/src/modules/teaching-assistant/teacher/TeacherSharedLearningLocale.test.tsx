import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppLocaleContext, type AppLocale } from '../../../i18n/appLocale'
import { PrivateQuerySessionContext } from '../../../query/privateQueryKey'
import type { SharedCourse } from '../../shared-knowledge'
import type { TeachingActivity } from '../teachingApi'
import { TeacherTeachingPanel } from './TeacherTeachingPanel'

const course: SharedCourse = {
  id: 'shared-learning-course', name: '示例课程', access: 'owner', description: null,
  sharingEnabled: false, shareToken: null, readyDocumentCount: 0, documents: [],
}
const identity = { sessionId: 'teacher-session', user: { userId: 'teacher' } }
const title = '原始课题 · Student title'
const objective = '学生自己的学习目标 · objective'
const answer = '原答，保留 2 个空格'
const feedback = '保留原反馈 · student feedback'
const difficulty = '难点 · student difficulty'
const evidence = '保留原证据 · student evidence'
const record: TeachingActivity = {
  id: 'student-learning-id', course_id: course.id, owner_user_id: 'student', kind: 'learning_check',
  version: 2, state: 'ready', shared_with_teacher: true,
  input: { title, objectives: objective, diagnostic_answers: [{ question_id: 'q1', answer }] },
  result: { stage: 'feedback', feedback: `**${feedback}**`, difficulties: [{ description: difficulty, evidence }] },
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
}
const prefix = `/api/shared-knowledge-bases/${course.id}`
const listPath = prefix + '/teaching-activities'
const settingsPath = prefix + '/teaching-settings'
const summaryPath = prefix + '/learning-summary'
const detailPath = '/api/teaching-activities/' + record.id
const sourcePath = detailPath + '/source'
const entryPaths = [settingsPath, listPath, summaryPath]
const response = (body: unknown, status = 200) => Response.json(body, { status })

function mount(initialLocale: AppLocale, { items = [record], delay, denied = false, listError = false, scope = course }: {
  items?: TeachingActivity[]; delay?: Promise<void>; denied?: boolean; listError?: boolean; scope?: SharedCourse
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const requests: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const path = new URL(request.url).pathname
    requests.push(`${request.method} ${path}`)
    if (request.method !== 'GET') throw new Error('Read-only fixture received an unexpected write')
    if (path === settingsPath) return response({ course_id: course.id, version: 1, objectives: '', rubric: [] })
    if (path === summaryPath) return response({ sample_count: 0, issues: [] })
    if (path === listPath) {
      await delay
      return listError ? response({ error: { message: '原始服务诊断 503' } }, 503) : response({ items })
    }
    if (path === detailPath) return denied ? response({ error: { message: '学生已撤回分享' } }, 403) : response(record)
    if (path === sourcePath) return response({ items: [] })
    throw new Error('Unexpected fixture route: ' + path)
  })
  const panel = (locale: AppLocale) => (
    <QueryClientProvider client={client}>
      <PrivateQuerySessionContext.Provider value={identity}>
        <AppLocaleContext.Provider value={{ locale, setLocale: () => undefined, text: (zh, en) => locale === 'en-US' ? en : zh }}>
          <TeacherTeachingPanel course={scope} />
        </AppLocaleContext.Provider>
      </PrivateQuerySessionContext.Provider>
    </QueryClientProvider>
  )
  const mounted = render(panel(initialLocale))
  return {
    rerender: (locale: AppLocale) => mounted.rerender(panel(locale)),
    expectPaths: (...paths: string[]) => expect([...requests].sort()).toEqual(paths.map((path) => 'GET ' + path).sort()),
  }
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('changes read-only shared learning controls and labels without replacing the search, participant content, or read scope', async () => {
  const fixture = mount('zh-CN')
  const tab = await screen.findByRole('button', { name: '学生分享' })
  fireEvent.click(tab)
  const search = screen.getByRole('searchbox', { name: '搜索教学记录' })
  expect(search).toHaveAttribute('placeholder', '搜索主题或学习目标')
  fireEvent.change(search, { target: { value: '无结果' } })
  expect(await screen.findByText('没有找到匹配记录。')).toBeVisible()
  fixture.expectPaths(...entryPaths)
  fireEvent.change(search, { target: { value: '课题' } })
  search.focus()

  fixture.rerender('en-US')
  expect(screen.getByRole('button', { name: 'Shared learning' })).toBe(tab)
  expect(tab).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('searchbox', { name: 'Search records' })).toBe(search)
  expect(search).toHaveFocus()
  expect(search).toHaveValue('课题')
  expect(search).toHaveAttribute('placeholder', 'Search by topic or objective')
  const list = within(screen.getByRole('table', { name: 'Shared learning records' }))
  expect(list.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Name', 'Status', 'Updated', 'Actions'])
  expect(list.getByText(title, { exact: true })).toBeVisible()
  expect(list.getByText('Shared by student', { exact: true })).toBeVisible()
  expect(list.getByText('Ready', { exact: true })).toHaveAttribute('data-state', 'ready')
  fixture.expectPaths(...entryPaths)

  fireEvent.click(list.getByRole('button', { name: 'View record' }))
  const detail = await screen.findByRole('region', { name: 'Shared learning record' })
  const active = within(detail)
  expect(active.getByRole('heading', { name: `${title} · Ready` })).toBeVisible()
  expect(active.getByText('The student shared only this learning record.')).toBeVisible()
  expect(active.getByText(`Objective: ${objective}`, { exact: true })).toBeVisible()
  expect(active.getByText(answer, { exact: true })).toBeVisible()
  expect(active.getByText(feedback, { exact: true, selector: 'strong' })).toBeVisible()
  expect(active.getByText(`${difficulty} · Evidence: ${evidence}`, { exact: true })).toBeVisible()
  expect(active.queryByRole('textbox')).not.toBeInTheDocument()
  expect(active.queryByRole('button')).not.toBeInTheDocument()
  await waitFor(() => fixture.expectPaths(...entryPaths, detailPath, sourcePath))

  fixture.rerender('zh-CN')
  expect(screen.getByRole('region', { name: '当前教学活动' })).toBe(detail)
  expect(active.getByRole('heading', { name: `${title} · 待复核` })).toBeVisible()
  expect(active.getByText('学生仅分享本次学习记录。')).toBeVisible()
  expect(active.getByText(`目标：${objective}`, { exact: true })).toBeVisible()
  expect(active.getByText(`${difficulty} · 依据：${evidence}`, { exact: true })).toBeVisible()
  expect(active.getByText(answer, { exact: true })).toBeVisible()
  expect(active.getByText(feedback, { exact: true, selector: 'strong' })).toBeVisible()
  fireEvent.click(tab)
  expect(screen.queryByRole('region', { name: '当前教学活动' })).not.toBeInTheDocument()
  expect(screen.getByRole('searchbox', { name: '搜索教学记录' })).toHaveValue('')
  fixture.expectPaths(...entryPaths, detailPath, sourcePath)
})

it('does not show the English empty state while shared records are still loading', async () => {
  let resolve!: () => void
  const fixture = mount('en-US', { items: [], delay: new Promise<void>((done) => { resolve = done }) })
  fireEvent.click(screen.getByRole('button', { name: 'Shared learning' }))
  expect(screen.getByText('Loading shared learning records…')).toBeVisible()
  expect(screen.queryByText('Learning records appear here when students share them.')).not.toBeInTheDocument()
  resolve()
  expect(await screen.findByText('Learning records appear here when students share them.')).toBeVisible()
  expect(screen.queryByText('Loading shared learning records…')).not.toBeInTheDocument()
  fixture.expectPaths(...entryPaths)
})

it('localizes the shared list failure and keeps the service diagnostic untouched', async () => {
  const fixture = mount('en-US', { listError: true })
  fireEvent.click(screen.getByRole('button', { name: 'Shared learning' }))
  expect(await screen.findByText('Could not load shared learning records.')).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent('原始服务诊断 503')
  expect(screen.queryByText('Learning records appear here when students share them.')).not.toBeInTheDocument()
  fixture.expectPaths(...entryPaths)
})

it('keeps a revoked detail read blocked without reading its sources or changing the list', async () => {
  const fixture = mount('en-US', { denied: true })
  fireEvent.click(screen.getByRole('button', { name: 'Shared learning' }))
  const list = within(screen.getByRole('table', { name: 'Shared learning records' }))
  fireEvent.click(await list.findByRole('button', { name: 'View record' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('学生已撤回分享')
  expect(list.getByText(title, { exact: true })).toBeVisible()
  expect(screen.queryByRole('region', { name: 'Shared learning record' })).not.toBeInTheDocument()
  expect(screen.queryByText(feedback, { exact: true })).not.toBeInTheDocument()
  fixture.expectPaths(...entryPaths, detailPath)
})

it('does not expose the teacher workspace or read teaching data in a reader-only course', () => {
  const fixture = mount('en-US', { scope: { ...course, access: 'reader' } })
  expect(screen.queryByRole('region', { name: 'Teacher workspace' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Shared learning' })).not.toBeInTheDocument()
  fixture.expectPaths()
})

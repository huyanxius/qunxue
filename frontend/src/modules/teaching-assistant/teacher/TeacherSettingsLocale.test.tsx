import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppLocaleContext, type AppLocale } from '../../../i18n/appLocale'
import { PrivateQuerySessionContext } from '../../../query/privateQueryKey'
import type { SharedCourse } from '../../shared-knowledge'
import { TeacherTeachingPanel } from './TeacherTeachingPanel'

const course: SharedCourse = {
  id: 'course-settings', name: '合成课程', description: null, access: 'owner', sharingEnabled: false,
  shareToken: null, readyDocumentCount: 0, documents: [],
}
const identity = { sessionId: 'course-settings-session', user: { userId: 'fixture-teacher' } }
const prefix = '/api/shared-knowledge-bases/' + course.id
const settingsUrl = prefix + '/teaching-settings'
const activitiesUrl = prefix + '/teaching-activities'
const startingObjective = '教师写入的初始目标 · original'
const updatedObjective = '教师的新目标必须保留 · revised'
const rubric = [
  { id: 'arguments', title: '论点的实际说明', max_score: 30 },
  { id: 'evidence', title: '教师自定的原文依据', max_score: 40 },
  { id: 'structure', title: '教师自定的文章结构', max_score: 30 },
]
const updatedCriterion = '教师自定的更新标准 · keep verbatim'
const updatedRubric = [{ ...rubric[0], title: updatedCriterion, max_score: 32 }, ...rubric.slice(1)]
const diagnostic = 'Fixture service unavailable (503).'

function openPanel(locale: AppLocale) {
  let attempts = 0
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const trace: Array<{ method: string; path: string; body?: unknown; requestKey?: boolean }> = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const path = new URL(request.url).pathname
    const { method } = request
    const body = method !== 'GET' ? await request.json() : undefined
    trace.push({ method, path, ...(body ? { body, requestKey: request.headers.has('Idempotency-Key') } : {}) })
    if (method === 'GET' && path === settingsUrl) return Response.json({
      course_id: course.id, version: 3, objectives: startingObjective, rubric,
    })
    if (method === 'PATCH' && path === settingsUrl) {
      if (++attempts === 1) return Response.json({ error: { message: diagnostic } }, { status: 503 })
      return Response.json({ ...body, course_id: course.id, version: 4 })
    }
    if (method === 'POST' && path === activitiesUrl) return Response.json({
      id: 'saved-draft', course_id: course.id, owner_user_id: identity.user.userId, kind: 'lesson_plan',
      version: 1, state: 'draft', shared_with_teacher: false, input: body.input,
      created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', result: null,
    }, { status: 201 })
    if (method === 'GET' && (path === activitiesUrl || path === '/api/agent/materials')) return Response.json({ items: [] })
    if (method === 'GET' && path === prefix + '/learning-summary') return Response.json({ sample_count: 0, issues: [] })
    throw new Error('Unexpected teaching request ' + method + ' ' + path)
  })
  render(<QueryClientProvider client={queryClient}>
    <PrivateQuerySessionContext.Provider value={identity}>
      <AppLocaleContext.Provider value={{ locale, setLocale: () => undefined, text: (zh, en) => locale === 'en-US' ? en : zh }}>
        <TeacherTeachingPanel course={course} />
      </AppLocaleContext.Provider>
    </PrivateQuerySessionContext.Provider>
  </QueryClientProvider>)
  return trace
}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each([
  { locale: 'en-US', assignments: true },
  { locale: 'en-US', assignments: false },
  { locale: 'zh-CN', assignments: true },
] as const)('attributes a settings save failure to its operation in $locale (assignment tab: $assignments)', async ({ locale, assignments }) => {
  const en = locale === 'en-US'
  const trace = openPanel(locale)
  const desk = within(await screen.findByRole('region', { name: en ? 'Teacher workspace' : '教师教学工作区' }))
  const assignmentsTab = desk.getByRole('button', { name: en ? 'Assignments' : '作业管理' })
  if (assignments) fireEvent.click(assignmentsTab)
  const title = en ? 'Course requirements' : '课程教学要求'
  fireEvent.click(desk.getByRole('button', { name: title }))
  expect(await desk.findByRole('heading', { name: title })).toBeVisible()
  const objectives = desk.getByRole('textbox', { name: en ? 'Default learning objectives' : '默认教学目标' })
  expect(objectives).toHaveValue(startingObjective)
  fireEvent.change(objectives, { target: { value: updatedObjective } })
  const criteria = within(desk.getByRole('group', { name: en ? 'Assessment criteria (3–5 items)' : '评价标准（3—5项）' }))
  const criterion = criteria.getByRole('textbox', { name: en ? 'Criterion 1' : '维度 1' })
  fireEvent.change(criterion, { target: { value: updatedCriterion } })
  fireEvent.change(criteria.getAllByRole('spinbutton', { name: en ? 'Maximum score' : '满分' })[0], { target: { value: '32' } })
  fireEvent.click(criteria.getByRole('button', { name: en ? 'Add criterion' : '添加维度' }))
  expect(criteria.getByRole('textbox', { name: en ? 'Criterion 4' : '维度 4' })).toBeVisible()
  fireEvent.click(criteria.getAllByRole('button', { name: en ? 'Remove' : '移除' }).at(-1)!)
  expect(criteria.queryByRole('textbox', { name: en ? 'Criterion 4' : '维度 4' })).not.toBeInTheDocument()
  const save = desk.getByRole('button', { name: en ? 'Save course requirements' : '保存课程要求' })
  fireEvent.click(save)
  const failure = await desk.findByRole('alert')
  expect(failure.textContent).toBe(en ? 'Could not save course requirements: ' + diagnostic : diagnostic)
  expect(failure).not.toHaveTextContent('problem with this assignment')
  expect(trace.filter(x => x.method === 'PATCH')).toHaveLength(1)
  expect(objectives).toHaveValue(updatedObjective)
  expect(criterion).toHaveValue(updatedCriterion)
  expect(save).toBeEnabled()
  expect(assignmentsTab).toHaveAttribute('aria-pressed', String(assignments))

  fireEvent.click(save)
  expect(await desk.findByText(en ? 'Course requirements saved.' : '课程要求已保存。', { exact: true })).toBeVisible()
  expect(desk.queryByRole('alert')).not.toBeInTheDocument()
  expect(assignmentsTab).toHaveAttribute('aria-pressed', String(assignments))
  fireEvent.click(desk.getByRole('button', { name: en ? 'Plan a lesson' : '新建备课' }))
  expect(desk.getByRole('textbox', { name: en ? 'Learning objectives' : '教学目标' })).toHaveValue(updatedObjective)
  fireEvent.click(desk.getByRole('button', { name: en ? 'Save draft' : '保存草稿' }))
  expect(await desk.findByText(en ? 'Draft saved' : '草稿已保存', { exact: true })).toBeVisible()
  expect(trace.filter(x => x.method === 'GET' && x.path === settingsUrl)).toHaveLength(1)
  expect(trace.filter(x => x.method !== 'GET')).toEqual([
    ...[1, 2].map(() => ({ method: 'PATCH', path: settingsUrl, requestKey: true,
      body: { version: 3, objectives: updatedObjective, rubric: updatedRubric },
    })),
    { method: 'POST', path: activitiesUrl, requestKey: true, body: {
      kind: 'lesson_plan', source_activity_id: null, shared_with_teacher: false,
      input: { title: '', objectives: updatedObjective, duration_minutes: 45, student_background: '', requirements: '',
        material_ids: [], course_document_ids: [], rubric: updatedRubric, improvement_context: '', source_activity_ids: [] },
    } },
  ])
})

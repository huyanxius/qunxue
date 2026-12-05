import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppLocaleContext, type AppLocale } from '../../../i18n/appLocale'
import { PrivateQuerySessionContext } from '../../../query/privateQueryKey'
import type { SharedCourse } from '../../shared-knowledge'
import type { TeachingActivity, TeachingInput } from '../teachingApi'
import { StudentLearningPanel } from './StudentLearningPanel'

const course: SharedCourse = {
  id: 'locale-course', name: '社会学研习课', access: 'reader', description: null,
  sharingEnabled: false, shareToken: null, readyDocumentCount: 0, documents: [],
}
const identity = { sessionId: 'learner-session', user: { userId: 'learner' } }
const prefix = '/api/teaching-activities/'
const collection = `/api/shared-knowledge-bases/${course.id}/teaching-activities`
const createdAt = '2026-12-04T10:00:00Z'
const objective = '对照原文判断社会互动'
const question = '这段观察里有哪些互动？'
const answer = '双方根据对方的回应调整行动。'
const assignmentTitle = '老师布置的课堂观察'
const requirements = '先交观察原文，再写分析。'
const oldAssignment = '我观察了三段课堂讨论。'
const newAssignment = '补充了第四段课堂讨论。'
const teacherFeedback = '请在下一版补全依据。'
const sourceNote = '参与者先互相确认讨论主题。'

function activity(patch: Partial<TeachingActivity> = {}): TeachingActivity {
  return {
    id: 'learning', course_id: course.id, owner_user_id: identity.user.userId, kind: 'learning_check',
    input: { objectives: objective }, result: null, state: 'draft', version: 1,
    shared_with_teacher: false, source_activity_id: null,
    created_at: createdAt, updated_at: createdAt, ...patch,
  }
}

type RecordedRequest = { path: string; method: string; key: string | null; body?: Record<string, unknown> }
const reply = (body: unknown, status = 200) => Response.json(body, { status })

function mount(locale: AppLocale, handle: (request: RecordedRequest) => Response | Promise<Response>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const requests: RecordedRequest[] = []
  vi.stubGlobal('fetch', async (raw: Request) => {
    const { pathname: path } = new URL(raw.url)
    const method = raw.method
    const key = raw.headers.get('Idempotency-Key')
    const body = method === 'GET' ? undefined : await raw.json() as Record<string, unknown>
    const request = { path, method, key, body }
    requests.push(request)
    if (path === '/api/agent/materials') return reply({ items: [] })
    return handle(request)
  })
  const desk = (mode: AppLocale) => <QueryClientProvider client={client}>
    <PrivateQuerySessionContext.Provider value={identity}>
      <AppLocaleContext.Provider value={{ locale: mode, setLocale: () => undefined, text: (zh, en) => mode === 'en-US' ? en : zh }}>
        <StudentLearningPanel course={course} />
      </AppLocaleContext.Provider>
    </PrivateQuerySessionContext.Provider>
  </QueryClientProvider>
  const mounted = render(desk(locale))
  return { requests, changeLocale: (mode: AppLocale) => mounted.rerender(desk(mode)) }
}

function bodyInput(body: Record<string, unknown> | undefined): TeachingInput {
  return body?.input as TeachingInput
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('uses the active locale without replacing a private draft, then resumes and saves exact answers', async () => {
  let own = activity()
  const diagnostic = { stage: 'diagnostic' as const, diagnostic_questions: [{ id: 'q1', prompt: question }] }
  const { requests, changeLocale } = mount('zh-CN', ({ path, method, body }) => {
    if (path === collection && method === 'GET') return reply({ items: [] })
    if (path === collection && method === 'POST') {
      own = { ...own, input: bodyInput(body) }
      return reply(own, 201)
    }
    if (path === prefix + 'learning' && method === 'PATCH') {
      own = { ...own, input: bodyInput(body), version: own.version + 1 }
      return reply(own)
    }
    if (path === prefix + 'learning/run') {
      own = { ...own, result: diagnostic, state: 'ready', version: own.version + 1 }
      return reply(own)
    }
    throw new Error('Unexpected fixture route: ' + path)
  })
  expect(await screen.findByText('还没有学习或作业记录。')).toBeVisible()
  const first = screen.getByRole('textbox', { name: '学习目标' })
  fireEvent.change(first, { target: { value: objective } })
  first.focus()
  const initialReads = requests.length
  changeLocale('en-US')
  const region = within(screen.getByRole('region', { name: 'Student learning and assignments' }))
  expect(region.getByRole('textbox', { name: 'Learning objective' })).toBe(first)
  expect(first).toHaveFocus()
  expect(first).toHaveValue(objective)
  expect(requests).toHaveLength(initialReads)
  fireEvent.click(region.getByRole('button', { name: 'Save draft' }))
  expect(await region.findByRole('heading', { name: objective })).toBeVisible()
  expect(region.getByText('Saved')).toBeVisible()
  fireEvent.click(region.getByRole('button', { name: 'Generate diagnostic questions' }))
  const questionBox = await region.findByRole('textbox', { name: question })
  expect(region.getByRole('button', { name: 'Submit answers and continue' })).toBeDisabled()
  fireEvent.change(questionBox, { target: { value: answer } })
  fireEvent.click(region.getByRole('button', { name: 'Save answers' }))
  await waitFor(() => expect(requests.filter(({ method }) => method !== 'GET')).toHaveLength(4))
  expect(questionBox).toHaveValue(answer)
  const writes = requests.filter(({ method }) => method !== 'GET')
  expect(writes.map(({ method, path }) => [method, path])).toEqual([
    ['POST', collection], ['PATCH', prefix + 'learning'], ['POST', prefix + 'learning/run'], ['PATCH', prefix + 'learning'],
  ])
  expect(writes[0].body).toMatchObject({ input: { objectives: objective }, shared_with_teacher: false, source_activity_id: null })
  expect(writes[1].body).toMatchObject({ version: 1, input: { objectives: objective } })
  expect(writes[2].body).toEqual({ version: 2 })
  expect(writes[3].body).toMatchObject({ version: 3, input: { diagnostic_answers: [{ question_id: 'q1', answer }] } })
  expect(writes.every(({ key }) => Boolean(key))).toBe(true)
})

it('keeps server error wording, distinguishes a history error from no records, and refreshes only reads', async () => {
  let reads = 0
  const backendMessage = '课程材料服务正在恢复 · server detail'
  const { requests } = mount('en-US', ({ path, method }) => {
    if (path === collection && method === 'GET') {
      reads += 1
      return reads === 1 ? reply({ error: { message: backendMessage } }, 503) : reply({ items: [] })
    }
    throw new Error('Unexpected fixture route: ' + path)
  })
  const error = await screen.findByRole('alert')
  expect(error).toHaveTextContent(backendMessage)
  expect(screen.getByText('Could not load learning records.')).toBeVisible()
  expect(screen.queryByText('No learning or assignment records yet.')).not.toBeInTheDocument()
  fireEvent.click(within(error).getByRole('button', { name: 'Refresh records' }))
  expect(await screen.findByText('No learning or assignment records yet.')).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(requests.filter(({ path }) => path === collection)).toHaveLength(2)
  expect(requests.every(({ method }) => method === 'GET')).toBe(true)
})

it('opens published feedback and its cited source before submitting a separately consented revision', async () => {
  const citation = { title: '课堂材料摘录', document_id: 'doc1', segment_id: 'seg1', quote: sourceNote }
  const published = activity({
    id: 'published', kind: 'assignment_review', state: 'published', version: 4, shared_with_teacher: true,
    input: { title: assignmentTitle, requirements, submission_text: oldAssignment, rubric: [{ id: 'evidence', title: '原文依据', max_score: 10 }] },
    result: { teacher_feedback: teacherFeedback, teacher_scores: [{ dimension_id: 'evidence', score: 8, rationale: teacherFeedback, citations: [citation] }] },
  })
  const { requests } = mount('en-US', ({ path, method, body }) => {
    if (path === collection && method === 'GET') return reply({ items: [published] })
    if (path === prefix + 'published') return reply(published)
    if (path === prefix + 'published/source') return reply({ items: [{ title: citation.title, document_id: 'doc1', segments: [{ segment_id: 'seg1', text: sourceNote }] }] })
    if (path === collection && method === 'POST') {
      return reply(activity({
        id: 'revision', input: bodyInput(body), kind: 'assignment_review',
        shared_with_teacher: true, source_activity_id: published.id,
      }), 201)
    }
    throw new Error('Unexpected fixture route: ' + path)
  })
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(assignmentTitle) }))
  expect(await screen.findByRole('heading', { name: 'Published feedback' })).toBeVisible()
  expect(screen.getByText(oldAssignment)).toBeVisible()
  const scores = screen.getByRole('table', { name: 'Teacher-confirmed scores' })
  expect(within(scores).getByRole('cell', { name: '原文依据' })).toBeVisible()
  expect(within(scores).getByText(teacherFeedback)).toBeVisible()
  fireEvent.click(within(scores).getByRole('button', { name: 'Source: 课堂材料摘录' }))
  expect(await screen.findByText(sourceNote)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Close source' }))
  expect(screen.queryByText(sourceNote)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Submit a revision' }))
  expect(screen.getByRole('textbox', { name: 'Assignment requirements' })).toHaveValue(requirements)
  fireEvent.change(screen.getByRole('textbox', { name: 'Assignment response' }), { target: { value: newAssignment } })
  const submit = screen.getByRole('button', { name: 'Submit to the course teacher' })
  expect(submit).toBeDisabled()
  expect(requests.filter(({ method }) => method !== 'GET')).toHaveLength(0)
  fireEvent.click(screen.getByRole('checkbox', { name: /I agree to submit this assignment/ }))
  fireEvent.click(submit)
  expect(await screen.findByText('Waiting for the teacher to review and publish feedback.')).toBeVisible()
  expect(requests.filter(({ method }) => method !== 'GET')).toEqual([{
    path: collection, method: 'POST', key: expect.any(String), body: expect.objectContaining({
      kind: 'assignment_review', source_activity_id: 'published', shared_with_teacher: true,
      input: expect.objectContaining({ title: assignmentTitle, requirements, submission_text: newAssignment }),
    }),
  }])
})

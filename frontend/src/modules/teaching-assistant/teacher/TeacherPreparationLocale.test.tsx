import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppLocaleContext, type AppLocale } from '../../../i18n/appLocale'
import { PrivateQuerySessionContext } from '../../../query/privateQueryKey'
import type { SharedCourse } from '../../shared-knowledge'
import { TeacherTeachingPanel } from './TeacherTeachingPanel'

const course: SharedCourse = {
  id: 'teacher-prep-course', name: '课名只由教师编辑', access: 'owner', description: null,
  sharingEnabled: false, shareToken: null, readyDocumentCount: 0, documents: [],
}
const identity = { sessionId: 'prep-session', user: { userId: 'teacher-a' } }
const objective = '保持教师写下的目标 · keep exactly'
const title = '教师自己的教案题目'
const manuscript = '这是应该原样保留的作者正文。'
const difficulty = '教师观察：先区分观点与依据。'
const excerpt = '不改动已发布的原文依据。'
const evidence = { description: difficulty, evidence: [excerpt], activity_ids: ['supporting-assignment'] }
const rubric = [{ id: 'original', title: '保存已有评价标准，不翻译', max_score: 20 }]
const lesson = {
  id: 'ready-controlled', course_id: course.id, owner_user_id: identity.user.userId, kind: 'lesson_plan',
  version: 4, state: 'ready', shared_with_teacher: false,
  input: { title, objectives: objective, duration_minutes: 45, rubric },
  result: { markdown: `## 原有教案\n\n${manuscript}\n\n讨论：20 分钟。` },
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
}
const coursePrefix = `/api/shared-knowledge-bases/${course.id}`
const list = coursePrefix + '/teaching-activities'
const detail = '/api/teaching-activities/' + lesson.id
const response = (body: unknown, status = 200) => Response.json(body, { status })

function prepare(locale: AppLocale, options = { withEvidence: false, settingsFail: false }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const requests: Array<{ method: string; path: string; body?: unknown }> = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const path = new URL(request.url).pathname
    const method = request.method
    const body = method === 'POST' ? await request.json() : undefined
    requests.push({ method, path, ...(body ? { body } : {}) })
    if (path === coursePrefix + '/teaching-settings') return options.settingsFail ? response({ error: { message: 'Fixture connection lost' } }, 503) : response({ course_id: course.id, version: 1, objectives: objective, rubric })
    if (path === coursePrefix + '/learning-summary') return response({ sample_count: options.withEvidence ? 1 : 0, issues: options.withEvidence ? [evidence] : [] })
    if (path === list && method === 'GET') return response({ items: [lesson] })
    if (path === list && method === 'POST') {
      return response({ ...lesson, id: 'new-draft', version: 1, state: 'draft', result: null, input: body.input }, 201)
    }
    if (path === detail) return response(lesson)
    if (path === detail + '/source' || path === '/api/agent/materials') return response({ items: [] })
    throw new Error('Unexpected fixture route: ' + path)
  })
  const panel = (mode: AppLocale) => (
    <QueryClientProvider client={client}>
      <PrivateQuerySessionContext.Provider value={identity}>
        <AppLocaleContext.Provider value={{ locale: mode, setLocale: () => undefined, text: (zh, en) => mode === 'en-US' ? en : zh }}>
          <TeacherTeachingPanel course={course} />
        </AppLocaleContext.Provider>
      </PrivateQuerySessionContext.Provider>
    </QueryClientProvider>
  )
  const mounted = render(panel(locale))
  return { requests, rerender: (mode: AppLocale) => mounted.rerender(panel(mode)) }
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('lets the teacher save a lesson from English controls without translating the persisted inputs', async () => {
  const { requests } = prepare('en-US')
  expect(await screen.findByText(objective, { selector: 'p' })).toBeVisible()
  const desk = within(screen.getByRole('region', { name: 'Teacher workspace' }))
  const nav = desk.getByRole('navigation', { name: 'Teacher workspace navigation' })
  expect(within(nav).getByRole('button', { name: 'Assignments' })).toBeVisible()
  fireEvent.click(desk.getByRole('button', { name: 'Plan a lesson' }))
  expect(desk.getByRole('heading', { name: 'Lesson preparation' })).toBeVisible()
  expect(desk.getByLabelText(/^Learning objectives/)).toHaveValue(objective)
  expect(desk.getByRole('group', { name: 'Course materials for this lesson' })).toBeVisible()
  expect(desk.getByRole('group', { name: 'Personal materials for this lesson' })).toBeVisible()
  fireEvent.change(desk.getByRole('textbox', { name: 'Topic' }), { target: { value: title } })
  fireEvent.change(desk.getByLabelText(/^Learning objectives/), { target: { value: objective + '（修订）' } })
  fireEvent.change(desk.getByRole('spinbutton', { name: 'Duration (minutes)' }), { target: { value: '60' } })
  fireEvent.click(desk.getByRole('button', { name: 'Save draft' }))
  expect(await desk.findByText('Draft saved', { exact: true })).toBeVisible()
  expect(desk.getByRole('heading', { name: `${title} · Draft` })).toBeVisible()
  expect(requests.filter(r => r.method !== 'GET')).toEqual([{
    method: 'POST', path: list, body: {
      kind: 'lesson_plan', input: {
        title, objectives: objective + '（修订）', duration_minutes: 60, student_background: '',
        requirements: '', material_ids: [], course_document_ids: [], rubric, improvement_context: '', source_activity_ids: [],
      },
      source_activity_id: null, shared_with_teacher: false,
    },
  }])
})

it('changes the labels on a mounted lesson editor without replacing its document, instruction, or read scope', async () => {
  const { requests, rerender } = prepare('zh-CN')
  fireEvent.click(await screen.findByRole('button', { name: '教案文稿' }))
  fireEvent.click(await screen.findByRole('button', { name: '打开文稿' }))
  const editor = await screen.findByRole('region', { name: '教案编辑器' })
  const firstBody = within(editor).getByLabelText('教案正文')
  expect(within(firstBody).getByText(manuscript, { exact: true })).toBeVisible()
  fireEvent.change(within(editor).getByLabelText(/^局部修改要求/), { target: { value: '用户输入的原始修改要求' } })
  await waitFor(() => expect(requests.filter(r => r.path === detail + '/source')).toHaveLength(1))
  const before = [...requests]
  rerender('en-US')
  const translated = within(screen.getByRole('region', { name: 'Lesson plan editor' }))
  expect(translated.getByLabelText('Lesson plan body')).toBe(firstBody)
  expect(within(firstBody).getByText(manuscript, { exact: true })).toBeVisible()
  expect(translated.getByLabelText(/^Revision instructions/)).toHaveValue('用户输入的原始修改要求')
  expect(translated.getByRole('toolbar', { name: 'Text formatting' })).toBeVisible()
  expect(translated.getByRole('button', { name: 'Save and request a revision' })).toBeEnabled()
  expect(translated.getByText(/adds up to 20 minutes; the scheduled duration is 45 minutes/)).toBeVisible()
  expect(requests).toEqual(before)
})

it.each(['en-US', 'zh-CN'] as const)('keeps the preparation path and confirmed evidence connected in %s', async (locale) => {
  const en = locale === 'en-US'
  const { requests } = prepare(locale, { withEvidence: true, settingsFail: false })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  expect(await screen.findByRole('heading', { name: en ? 'Learning objectives for this course' : '本课程的教学目标' })).toBeVisible()
  const observations = within(screen.getByRole('region', { name: en ? 'Common difficulties' : '共性困难' }))
  expect(observations.getByText(excerpt)).toBeVisible()
  expect(observations.getByRole('button', { name: en ? 'Open supporting assignment' : '打开依据作业' })).toBeVisible()
  fireEvent.click(observations.getByRole('button', { name: en ? 'Plan a lesson from this feedback' : '据此备课' }))
  const rawContext = `${difficulty}\n依据：${excerpt}\n活动：${evidence.activity_ids[0]}`
  expect(screen.getByRole('textbox', { name: en ? 'Basis for this revision' : '本次改进依据' })).toHaveValue(rawContext)
  fireEvent.change(screen.getByRole('textbox', { name: en ? 'Topic' : '主题' }), { target: { value: title } })
  fireEvent.click(screen.getByRole('button', { name: en ? 'Teaching overview' : '教学总览' }))
  expect(confirm).toHaveBeenCalledExactlyOnceWith(en ? 'You have unsaved changes. Leave anyway?' : '当前修改尚未保存，确定离开？')
  expect(screen.getByRole('textbox', { name: en ? 'Topic' : '主题' })).toHaveValue(title)
  expect(requests.filter(r => r.method !== 'GET')).toHaveLength(0)

  fireEvent.click(screen.getByRole('button', { name: en ? 'Save draft' : '保存草稿' }))
  expect(await screen.findByRole('heading', { name: `${title} · ${en ? 'Draft' : '草稿'}` })).toBeVisible()
  expect(requests.filter(r => r.method !== 'GET')).toEqual([{
    method: 'POST', path: list, body: {
      kind: 'lesson_plan', source_activity_id: null, shared_with_teacher: false,
      input: { title, objectives: objective, duration_minutes: 45, student_background: '', requirements: '',
        material_ids: [], course_document_ids: [], rubric, improvement_context: rawContext, source_activity_ids: evidence.activity_ids },
    },
  }])
})

it('identifies a course requirements read error without replacing the original diagnostic', async () => {
  const { requests } = prepare('en-US', { withEvidence: false, settingsFail: true })
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load course requirements: Fixture connection lost')
  expect(screen.getByRole('heading', { name: 'Prepare for your next lesson' })).toBeVisible()
  expect(requests.filter(r => r.path === coursePrefix + '/teaching-settings')).toHaveLength(1)
  expect(requests.filter(r => r.method !== 'GET')).toHaveLength(0)
})

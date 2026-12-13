import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import CoursesPageView from './CoursesPageView'

vi.mock('./CourseShader', () => ({ CourseShader: () => null }))
vi.mock('../../modules/account', () => ({
  useAccount: () => ({ sessionState: { status: 'authenticated', session: { user: { userId: 'fixture' } } } }),
}))
vi.mock('./CourseHome', () => { throw new Error('overview unavailable') })
vi.mock('../../modules/teaching-assistant', () => { throw new Error('classroom unavailable') })

// jsdom has no dialog.close; this view closes its initially hidden dialog on mount.
const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')
beforeAll(() => {
  if (!close) Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: () => {} })
})
afterAll(() => { if (!close) Reflect.deleteProperty(HTMLDialogElement.prototype, 'close') })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function Location() {
  const { pathname, search } = useLocation()
  return <output aria-label="地址">{pathname + search}</output>
}

it.each([
  ['teacher', 'section=overview', '课程概览暂时无法加载', 'Couldn’t load the course overview'],
  ['teacher', 'teaching=1', '课堂工具暂时无法加载', 'Couldn’t load classroom tools'],
  ['student', 'teaching=1', '课堂工具暂时无法加载', 'Couldn’t load classroom tools'],
] as const)('keeps %s navigation and retry focus when %s cannot load', async (role, section, zhTitle, enTitle) => {
  const course = {
    id: 'methods', name: '社区观察课', description: '现场记录',
    viewer_access: role === 'teacher' ? 'owner' : 'reader', sharing_enabled: false,
    documents: [], ready_document_count: 0,
  }
  const requests: Request[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    requests.push(request)
    const path = new URL(request.url).pathname
    if (path.endsWith('/course-profile')) return Response.json({ role, guide_dismissed: true })
    if (path.endsWith('/methods')) return Response.json(course)
    return Response.json({ items: [course] })
  })
  const url = `/courses?view=${role}&kb_id=methods&${section}`
  const view = (locale: AppLocale) => (
    <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
      <MemoryRouter initialEntries={[url]}><CoursesPageView /><Location /></MemoryRouter>
    </AppLocaleContext.Provider>
  )
  const { rerender } = render(view('zh-CN'))
  const retry = await screen.findByRole('button', { name: '重新加载当前页面' })
  expect(retry).toHaveFocus()
  expect(screen.getByRole('alert')).toHaveTextContent(zhTitle)
  expect(screen.getByRole('navigation', { name: '课程功能' })).toBeVisible()
  expect(screen.getByLabelText('地址')).toHaveTextContent(url)
  const count = requests.length
  rerender(view('en-US'))
  expect(screen.getByRole('alert')).toHaveTextContent(enTitle)
  expect(screen.getByRole('button', { name: 'Reload this page' })).toBe(retry)
  expect(retry).toHaveFocus()
  expect(requests).toHaveLength(count)
  fireEvent.click(screen.getByRole('button', { name: '课程资料' }))
  expect(await screen.findByRole('table', { name: '课程资料列表' })).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(requests.every(({ method }) => method === 'GET')).toBe(true)
})

import { lazy, Suspense } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { SectionReloadContext } from '../../ui/sectionReload'
import type { SharedCourse } from '../shared-knowledge'
import { getTeachingSettings } from './index'

const mocks = vi.hoisted(() => {
  let releaseTeacher!: () => void
  const teacherReady = new Promise<void>((resolve) => { releaseTeacher = resolve })
  return {
    loadTeacher: vi.fn(),
    loadStudent: vi.fn(),
    releaseTeacher,
    teacherReady,
    getSettings: vi.fn().mockResolvedValue({ objectives: '课程目标' }),
  }
})

vi.mock('./teachingApi', () => ({ getTeachingSettings: mocks.getSettings }))
vi.mock('./teacher', async () => {
  mocks.loadTeacher()
  await mocks.teacherReady
  return {
    TeacherTeachingPanel: ({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) => (
      <button type="button" onClick={() => onDirtyChange(true)}>开始备课</button>
    ),
  }
})
vi.mock('./student', () => {
  mocks.loadStudent()
  throw new Error('Student panel chunk unavailable')
})

const ShellTeacher = lazy(() =>
  import('./index').then(({ TeacherTeachingPanel }) => ({ default: TeacherTeachingPanel })),
)
const ShellStudent = lazy(() =>
  import('./index').then(({ StudentLearningPanel }) => ({ default: StudentLearningPanel })),
)
const course: SharedCourse = {
  id: 'course-test', name: '示例课堂', description: null, access: 'owner',
  sharingEnabled: false, shareToken: null, readyDocumentCount: 0, documents: [],
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('reads the course API with no role panel, then mounts only the requested role under shell Suspense', async () => {
  await expect(getTeachingSettings('course-test')).resolves.toEqual({ objectives: '课程目标' })
  expect(mocks.loadTeacher).not.toHaveBeenCalled()
  expect(mocks.loadStudent).not.toHaveBeenCalled()

  const onDirtyChange = vi.fn()
  const mounted = render(<Suspense fallback={<p role="status">正在打开课程工具</p>}>
    <ShellTeacher course={course} onDirtyChange={onDirtyChange} />
  </Suspense>)
  expect(screen.getByRole('status')).toHaveTextContent('正在打开课程工具')
  expect(screen.queryByRole('button', { name: '开始备课' })).not.toBeInTheDocument()

  await act(async () => { mocks.releaseTeacher() })
  fireEvent.click(await screen.findByRole('button', { name: '开始备课' }))
  expect(onDirtyChange).toHaveBeenCalledWith(true)
  expect(mocks.loadTeacher).toHaveBeenCalledTimes(1)
  expect(mocks.loadStudent).not.toHaveBeenCalled()

  mounted.unmount()
  render(<Suspense fallback={null}><ShellTeacher course={course} /></Suspense>)
  expect(await screen.findByRole('button', { name: '开始备课' })).toBeVisible()
  expect(mocks.loadTeacher).toHaveBeenCalledTimes(1)
})

it('keeps course navigation usable when the student tool import fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const onOverview = vi.fn()
  const reload = vi.fn()
  render(<>
    <button type="button" onClick={onOverview}>课程概览</button>
    <Suspense fallback={<p role="status">正在打开课程工具</p>}>
      <SectionReloadContext.Provider value={reload}>
        <ShellStudent course={{ ...course, access: 'reader' }} />
      </SectionReloadContext.Provider>
    </Suspense>
  </>)
  const error = await screen.findByRole('alert')
  expect(error).toHaveTextContent('课堂工具暂时无法加载')
  expect(error).toHaveTextContent('请刷新浏览器后重试')
  expect(screen.getByRole('button', { name: '重新加载当前页面' })).toHaveFocus()
  fireEvent.click(screen.getByRole('button', { name: '课程概览' }))
  expect(onOverview).toHaveBeenCalledOnce()
  expect(reload).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '重新加载当前页面' }))
  expect(reload).toHaveBeenCalledOnce()
  expect(mocks.loadStudent).toHaveBeenCalledTimes(1)
})

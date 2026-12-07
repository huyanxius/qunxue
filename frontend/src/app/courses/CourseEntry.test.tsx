import { act, cleanup, render, screen } from '@testing-library/react'
import type { ComponentType, PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { RecoveryBoundary } from '../../ui/RecoveryBoundary'
import { createCourseEntry } from './CourseEntry'

vi.mock('../ui/PageShell', () => ({
  PageShell: ({ children, wide, workspace, defaultRailCollapsed }: PropsWithChildren<{
    wide: boolean; workspace: boolean; defaultRailCollapsed: boolean
  }>) => <main data-layout={wide ? 'wide' : workspace ? 'workspace' : 'unknown'} data-collapsed={defaultRailCollapsed}>
    <nav aria-label="应用导航"><a href="/app">工作台</a></nav>{children}
  </main>,
  PageContent: ({ children }: PropsWithChildren) => <>{children}</>,
}))

afterEach(cleanup)

const entries = [
  ['courses', '正在打开课程…', '课程暂时无法打开', 'wide', false],
  ['knowledge', '正在打开课程知识库…', '课程知识库暂时无法打开', 'workspace', true],
] as const

function locale(locale: AppLocale, children: React.ReactNode) {
  return <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
    {children}
  </AppLocaleContext.Provider>
}

describe.each(entries)('%s entry', (entry, loading, unavailable, layout, collapsed) => {
  it('keeps the original shell while loading and does not prefetch the view', async () => {
    let finish!: (module: { default: ComponentType }) => void
    const held = new Promise<{ default: ComponentType }>((resolve) => { finish = resolve })
    const load = vi.fn(() => held)
    const Entry = createCourseEntry(load, entry)
    expect(load).not.toHaveBeenCalled()
    render(<Entry />)
    expect(screen.getByRole('status')).toHaveTextContent(loading)
    expect(screen.getByRole('navigation', { name: '应用导航' })).toBeVisible()
    expect(screen.getByRole('main')).toHaveAttribute('data-layout', layout)
    expect(screen.getByRole('main')).toHaveAttribute('data-collapsed', String(collapsed))
    await act(async () => finish({ default: () => <h1>已打开课程页面</h1> }))
    expect(await screen.findByRole('heading', { name: '已打开课程页面' })).toBeVisible()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(load).toHaveBeenCalledOnce()
  })

  it('focuses explicit reload only after the import fails, with navigation preserved', async () => {
    const load = vi.fn(async () => { throw new TypeError('synthetic chunk unavailable') })
    const Entry = createCourseEntry(load, entry)
    render(<Entry />)
    const retry = await screen.findByRole('button', { name: '重新加载当前页面' })
    expect(screen.getByRole('alert')).toHaveTextContent(unavailable)
    expect(screen.getByRole('navigation', { name: '应用导航' })).toBeVisible()
    expect(screen.getByRole('main')).toHaveAttribute('data-layout', layout)
    expect(screen.getByRole('main')).toHaveAttribute('data-collapsed', String(collapsed))
    expect(retry).toHaveFocus()
    expect(load).toHaveBeenCalledOnce()
  })
})

it('does not re-import or replace the focused retry button when the locale changes', async () => {
  const load = vi.fn(async () => { throw new TypeError('synthetic chunk unavailable') })
  const Entry = createCourseEntry(load, 'knowledge')
  const { rerender } = render(locale('en-US', <Entry />))
  expect(screen.getByRole('status')).toHaveTextContent('Opening the course library…')
  const retry = await screen.findByRole('button', { name: 'Reload this page' })
  expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t open the course library')
  expect(retry).toHaveFocus()
  rerender(locale('zh-CN', <Entry />))
  expect(screen.getByRole('button', { name: '重新加载当前页面' })).toBe(retry)
  expect(retry).toHaveFocus()
  expect(load).toHaveBeenCalledOnce()
})

it('does not mislabel an exception inside an already loaded view as a chunk failure', async () => {
  const failure = new Error('synthetic view render failure')
  const load = vi.fn(async () => ({ default: () => { throw failure } }))
  const Entry = createCourseEntry(load, 'courses')
  const report = vi.fn()
  render(
    <RecoveryBoundary onError={report} renderFallback={() => <p>上层应用恢复</p>}>
      <Entry />
    </RecoveryBoundary>,
    { onCaughtError: () => {} },
  )
  expect(await screen.findByText('上层应用恢复')).toBeVisible()
  expect(screen.queryByText('课程暂时无法打开')).not.toBeInTheDocument()
  expect(report).toHaveBeenCalledWith(failure, expect.anything())
  expect(load).toHaveBeenCalledOnce()
})

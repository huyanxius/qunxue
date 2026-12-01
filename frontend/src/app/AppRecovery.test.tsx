import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { AppRoutes } from './App'
import { ResearchRouteBoundary, SessionRecoveryState } from './RouteFeedback'

import { ErrorBoundary, FatalErrorState } from './ErrorBoundary'

const retrySession = vi.hoisted(() => vi.fn())

afterEach(() => {
  cleanup()
  retrySession.mockReset()
  vi.restoreAllMocks()
})

describe('global recovery', () => {
  it.each(['anonymous', 'authenticated'] as const)('offers the keyboard-ready wildcard when %s', (status) => {
    render(<MemoryRouter initialEntries={['/unmatched/probe?keep=1#anchor']}>
      <AppRoutes sessionState={{ status }} />
    </MemoryRouter>)

    expect(screen.getByRole('heading', { name: '找不到这个页面' })).toHaveFocus()
    expect(screen.getByRole('link', { name: '回到首页' })).toHaveAttribute('href', '/')
  })

  it('retries a failed research route with a focused action instead of a fatal reload', () => {
    let fail = true
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    function Page() {
      if (fail) throw new Error('render failed')
      return <h1>正常研究页面</h1>
    }
    render(<MemoryRouter initialEntries={['/research/example/workspace/writing']}>
      <ResearchRouteBoundary><Page /></ResearchRouteBoundary>
    </MemoryRouter>)
    const retry = screen.getByRole('button', { name: '重试打开研究工作区' })
    expect(retry).toHaveFocus()
    expect(screen.queryByRole('button', { name: '重新加载' })).not.toBeInTheDocument()
    fail = false
    fireEvent.click(retry)
    expect(screen.getByRole('heading', { name: '正常研究页面' })).toBeVisible()
  })

  it('lets a protected route retry a failed session check', () => {
    render(<SessionRecoveryState onRetry={retrySession} />)

    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    expect(retrySession).toHaveBeenCalledTimes(1)
  })

  it('gives a crashed page a reload and home recovery path', () => {
    const reload = vi.fn()
    render(<FatalErrorState onReload={reload} />)

    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))

    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('link', { name: '回到首页' })).toHaveAttribute('href', '/welcome')
  })

  it('turns a render crash into the same recoverable state', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    function BrokenChild(): never {
      throw new Error('render failed')
    }

    render(
      <ErrorBoundary>
        <BrokenChild />
      </ErrorBoundary>,
    )

    expect(screen.getByRole('heading', { name: '页面没有安全地完成渲染。' })).toBeVisible()
    expect(screen.getByRole('button', { name: '重新加载' })).toBeVisible()
    expect(consoleError).toHaveBeenCalled()
    consoleError.mockRestore()
  })
})

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useLayoutEffect, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DegradedState, EmptyState, ErrorState, LoadingState } from './FeedbackStates'

afterEach(cleanup)

function ObserveCommittedFocus({
  children, onCommit,
}: { children: ReactNode; onCommit: (element: Element | null) => void }) {
  // A layout observer runs before passive effects, unlike an assertion after render().
  useLayoutEffect(() => { onCommit(document.activeElement) })
  return children
}

describe('shared page states', () => {
  it('announces loading without presenting successful content', () => {
    render(<LoadingState />)

    expect(screen.getByRole('status')).toHaveTextContent('正在准备页面')
  })

  it('gives an empty result a heading and an optional next action', () => {
    render(<EmptyState title="还没有研究任务" action={<a href="/research/new">新建研究任务</a>} />)

    expect(screen.getByRole('heading', { name: '还没有研究任务' })).toBeVisible()
    expect(screen.getByRole('link', { name: '新建研究任务' })).toHaveAttribute(
      'href',
      '/research/new',
    )
  })

  it('exposes an error to assistive technology and invokes retry', () => {
    const onRetry = vi.fn()
    render(<ErrorState onRetry={onRetry} />)

    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    expect(screen.getByRole('alert')).toHaveTextContent('页面暂时无法加载')
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('focuses the opted-in recovery action in the commit for each failed attempt', () => {
    const onCommit = vi.fn()
    const onRetry = vi.fn()
    const view = (failure: boolean) => (
      <ObserveCommittedFocus onCommit={onCommit}>
        {failure ? <ErrorState onRetry={onRetry} focusRetry /> : <LoadingState />}
      </ObserveCommittedFocus>
    )
    const { rerender } = render(view(true))
    const first = screen.getByRole('button', { name: '重试' })
    expect(onCommit).toHaveBeenLastCalledWith(first)
    fireEvent.click(first)

    rerender(view(false))
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument()
    rerender(view(true))

    const second = screen.getByRole('button', { name: '重试' })
    expect(second).not.toBe(first)
    expect(onCommit).toHaveBeenLastCalledWith(second)
    fireEvent.click(second)
    expect(onRetry).toHaveBeenCalledTimes(2)
  })

  it('does not take focus without an opted-in action or steal it on a content update', () => {
    const onRetry = vi.fn()
    const view = (error: ReactNode) => <><button type="button">返回目录</button>{error}</>
    const { rerender } = render(view(<LoadingState />))
    const navigation = screen.getByRole('button', { name: '返回目录' })
    navigation.focus()

    rerender(view(<ErrorState onRetry={onRetry} focusRetry={false} />))
    expect(navigation).toHaveFocus()
    rerender(view(<ErrorState focusRetry />))
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument()
    expect(navigation).toHaveFocus()

    rerender(view(<LoadingState />))
    rerender(view(<ErrorState onRetry={onRetry} focusRetry />))
    expect(screen.getByRole('button', { name: '重试' })).toHaveFocus()
    navigation.focus()
    rerender(view(<ErrorState onRetry={() => { onRetry() }} focusRetry retryLabel="再次重试" />))
    expect(navigation).toHaveFocus()
    expect(onRetry).not.toHaveBeenCalled()
  })

  it('labels a degraded result without treating it as successful data', () => {
    render(<DegradedState />)

    expect(screen.getByRole('status')).toHaveTextContent('部分功能暂不可用')
  })
})

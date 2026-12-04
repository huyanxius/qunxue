import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, useLocation } from 'react-router'
import { AccountProvider } from '../modules/account'
import { AppRoutes } from './App'
import { ResearchRouteBoundary } from './RouteFeedback'

import { ErrorBoundary, FatalErrorState } from './ErrorBoundary'

const protectedUrl = '/research/tools?source=fixture#recovery'

function ProtectedLocation() {
  const location = useLocation()
  return <output data-testid="protected-location">{location.pathname}{location.search}{location.hash}</output>
}

function renderProtectedSessionRoute() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 30_000, refetchOnWindowFocus: false } } })
  return render(<QueryClientProvider client={client}>
    <AccountProvider>
      <MemoryRouter initialEntries={[protectedUrl]}>
        <AppRoutes />
        <ProtectedLocation />
      </MemoryRouter>
    </AccountProvider>
  </QueryClientProvider>)
}

function deferredSessionResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}

function mockSessionReads(reply: (attempt: number) => Response | Promise<Response>) {
  const methods: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    if (new URL(request.url).pathname !== '/api/session') return Response.json({ items: [] })
    methods.push(request.method)
    return reply(methods.length)
  })
  return methods
}

function unavailableSession() {
  return Response.json({ error: { code: 'fixture_unavailable' } }, { status: 503 })
}

function authenticatedSession() {
  return Response.json({
    session_id: 'synthetic-recovery-session', status: 'active', version: 1, allowed_actions: ['logout'],
    user: { user_id: 'synthetic-r42-user', email: 'fixture@example.invalid', display_name: '本地合成研究者' },
    expires_at: '2030-01-01T00:00:00Z',
  })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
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

  it.each([false, true])('retries a protected URL in place after a session error (repeated failure: %s)', async (repeatFailure) => {
    const held = deferredSessionResponse()
    const sessionReads = mockSessionReads((attempt) => {
      if (attempt === 1) return unavailableSession()
      if (attempt === 2) return held.promise
      return authenticatedSession()
    })
    renderProtectedSessionRoute()

    const error = await screen.findByRole('alert')
    expect(error).toHaveTextContent('暂时无法确认登录状态')
    expect(screen.getByTestId('protected-location')).toHaveTextContent(protectedUrl)
    expect(screen.queryByRole('heading', { name: '研究工具' })).not.toBeInTheDocument()
    expect(sessionReads).toEqual(['GET'])
    const retry = screen.getByRole('button', { name: '重试' })
    await waitFor(() => expect(retry).toHaveFocus())

    fireEvent.click(retry)
    expect(await screen.findByText('正在确认登录状态')).toBeVisible()
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument()
    expect(sessionReads).toEqual(['GET', 'GET'])
    await act(async () => { held.resolve(repeatFailure ? unavailableSession() : authenticatedSession()) })

    if (repeatFailure) {
      expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法确认登录状态')
      const retryAgain = screen.getByRole('button', { name: '重试' })
      await waitFor(() => expect(retryAgain).toHaveFocus())
      expect(sessionReads).toEqual(['GET', 'GET'])
      fireEvent.click(retryAgain)
    }

    expect(await screen.findByRole('heading', { name: '研究工具' })).toBeVisible()
    expect(screen.getByTestId('protected-location')).toHaveTextContent(protectedUrl)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(sessionReads).toEqual(repeatFailure ? ['GET', 'GET', 'GET'] : ['GET', 'GET'])
  })

  it('sends a genuinely anonymous protected visit to login without a recovery action', async () => {
    const sessionReads = mockSessionReads(() => Response.json({ error: { code: 'unauthenticated' } }, { status: 401 }))
    renderProtectedSessionRoute()

    expect(await screen.findByLabelText('邮箱')).toBeVisible()
    expect(screen.getByTestId('protected-location')).toHaveTextContent('/login?redirect=' + encodeURIComponent(protectedUrl))
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '研究工具' })).not.toBeInTheDocument()
    expect(sessionReads).toEqual(['GET'])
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

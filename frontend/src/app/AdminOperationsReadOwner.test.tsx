import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { AccountProvider, useAccount } from '../modules/account'
import { AppRoutes } from './App'

const dialogMethods = ['showModal', 'close'] as const
const originalDialogMethods = dialogMethods.map((name) =>
  Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name))
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') },
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') },
  })
})
afterAll(() => {
  dialogMethods.forEach((name, index) => {
    const descriptor = originalDialogMethods[index]
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor)
    else Reflect.deleteProperty(HTMLDialogElement.prototype, name)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const adminPath = '/admin/operations'
const loginReturn = '/login?redirect=%2Fadmin%2Foperations'
const ownerA = { user: 'fixture-user-A', session: 'fixture-session-A' }
const deadline = '2027-01-01T00:00:00Z'

function RouteControls() {
  const { retrySession, sessionState } = useAccount()
  const navigate = useNavigate()
  const location = useLocation()
  return <>
    <button onClick={retrySession}>Read fixture session</button>
    <button onClick={() => navigate('/docs')}>Open fixture docs</button>
    <button onClick={() => navigate(adminPath)}>Reopen fixture operations</button>
    <p data-testid="location">{location.pathname}{location.search}</p>
    <p data-testid="session">{sessionState.status === 'authenticated'
      ? sessionState.session.sessionId : sessionState.status}</p>
  </>
}

function settings(model: string) {
  return Response.json({
    model, reasoning_effort: 'medium', provider_base_url: 'https://fixture-provider.example.invalid',
  })
}

function failure(status: number) {
  return Response.json({ error: { code: 'fixture-error' } }, { status })
}

function mount(initialOwner: typeof ownerA | null = ownerA) {
  let owner = initialOwner
  const reads: { request: Request; resolve(response: Response): void }[] = []
  const writes: Request[] = []
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (request.method !== 'GET') {
      writes.push(request)
      throw new Error('Unexpected write in the read-only fixture.')
    }
    if (path === '/api/session') {
      return owner ? Response.json({
        session_id: owner.session, status: 'active', version: 1,
        allowed_actions: ['logout'], expires_at: deadline,
        user: { user_id: owner.user, email: 'fixture@example.invalid', display_name: null },
      }) : failure(401)
    }
    if (path === '/api/admin/runtime-settings') {
      // Intentionally ignore abort to exercise the transport and UI's separate guards.
      return new Promise<Response>((resolve) => reads.push({ request, resolve }))
    }
    if (path === '/api/account' && owner) {
      return Response.json({
        user_id: owner.user, email: 'fixture@example.invalid', display_name: null,
        role: 'admin', status: 'active', version: 1, created_at: deadline,
        is_protected_admin: false,
        preferences: {
          locale: 'zh-CN', timezone: 'Asia/Shanghai', research_updates_enabled: false,
          model_improvement_allowed: false, consent_policy_version: 'fixture',
          consent_updated_at: null, version: 1,
        },
      })
    }
    return Response.json({ items: [], next_cursor: null })
  }))
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<MemoryRouter initialEntries={[adminPath]} useTransitions={false}>
    <QueryClientProvider client={queryClient}>
      <AccountProvider><AppRoutes /><RouteControls /></AccountProvider>
    </QueryClientProvider>
  </MemoryRouter>)
  return {
    reads, writes, queryClient,
    async read(index: number) {
      await waitFor(() => expect(reads[index]).toBeDefined())
      return reads[index]!
    },
    switchSession(next: typeof ownerA) {
      owner = next
      fireEvent.click(screen.getByRole('button', { name: 'Read fixture session' }))
    },
    async finish(index: number, response: Response) {
      await act(async () => {
        reads[index]!.resolve(response)
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    },
  }
}

it('prevents a late runtime-settings 401 from ending the replacement account session', async () => {
  const fixture = mount()
  const old = await fixture.read(0)
  fixture.switchSession({ user: 'fixture-user-B', session: 'fixture-session-B' })
  const current = await fixture.read(1)
  await fixture.finish(1, settings('current-B'))
  expect(await screen.findByDisplayValue('current-B')).toBeVisible()

  await fixture.finish(0, failure(401))

  expect(screen.getByTestId('location')).toHaveTextContent(adminPath)
  expect(screen.getByTestId('session')).toHaveTextContent('fixture-session-B')
  expect(screen.getByDisplayValue('current-B')).toBeVisible()
  expect(old.request.signal.aborted).toBe(true)
  expect(current.request.signal.aborted).toBe(false)
  expect(fixture.queryClient.getQueryState(['private', ownerA.user, ownerA.session, 'admin-runtime-settings']))
    .toBeUndefined()
  expect(fixture.reads).toHaveLength(2)
  expect(fixture.writes).toEqual([])
})

it('starts a fresh read for a new session of the same user and ignores the old payload', async () => {
  const fixture = mount()
  const old = await fixture.read(0)
  fixture.switchSession({ ...ownerA, session: 'fixture-session-A-new' })
  await fixture.read(1)
  await fixture.finish(0, settings('obsolete-A'))
  expect(screen.queryByDisplayValue('obsolete-A')).not.toBeInTheDocument()
  expect(screen.getByText('正在读取服务器配置…')).toBeVisible()
  expect(old.request.signal.aborted).toBe(true)

  await fixture.finish(1, settings('current-A'))
  expect(await screen.findByDisplayValue('current-A')).toBeVisible()
  expect(fixture.reads).toHaveLength(2)
  expect(fixture.writes).toEqual([])
})

it.each([401, 403])('ignores a late %i after leaving the operations route', async (status) => {
  const fixture = mount()
  const old = await fixture.read(0)
  fireEvent.click(screen.getByRole('button', { name: 'Open fixture docs' }))
  expect(screen.getByTestId('location')).toHaveTextContent('/docs')
  await fixture.finish(0, failure(status))

  expect(screen.getByTestId('location')).toHaveTextContent('/docs')
  expect(screen.getByTestId('session')).toHaveTextContent(ownerA.session)
  expect(old.request.signal.aborted).toBe(true)
  expect(fixture.reads).toHaveLength(1)
  expect(fixture.writes).toEqual([])
})

it.each([[401, loginReturn], [403, '/settings']] as const)(
  'keeps current %i handling at %s',
  async (status, nextPath) => {
    const fixture = mount()
    const first = await fixture.read(0)
    expect(first.request.signal.aborted).toBe(false)
    await fixture.finish(0, failure(status))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(nextPath))
    expect(fixture.reads).toHaveLength(1)
    expect(fixture.writes).toEqual([])
  },
)

it('leaves a current 503 on the page and retries once on a fresh visit', async () => {
  const fixture = mount()
  await fixture.read(0)
  await fixture.finish(0, failure(503))
  expect(await screen.findByText('无法读取服务器配置')).toBeVisible()
  expect(screen.getByTestId('location')).toHaveTextContent(adminPath)
  expect(screen.getByTestId('session')).toHaveTextContent(ownerA.session)
  expect(fixture.reads).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Open fixture docs' }))
  fireEvent.click(screen.getByRole('button', { name: 'Reopen fixture operations' }))
  const fresh = await fixture.read(1)
  expect(fresh.request.headers.get('Accept')).toBe('application/json')
  expect(fresh.request.credentials).toBe('include')
  await fixture.finish(1, settings('retried-model'))
  expect(await screen.findByDisplayValue('retried-model')).toBeVisible()
  expect(screen.getByText('https://fixture-provider.example.invalid')).toBeVisible()
  expect(screen.getByDisplayValue('medium')).toBeVisible()
  expect(fixture.reads).toHaveLength(2)
  expect(fixture.writes).toEqual([])
})

it('does not request runtime settings before the visitor has a session', async () => {
  const fixture = mount(null)
  await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(loginReturn))
  expect(fixture.reads).toHaveLength(0)
  expect(fixture.writes).toEqual([])
})

it('does not show the previous visit’s settings after a fresh read fails', async () => {
  const fixture = mount()
  await fixture.read(0)
  await fixture.finish(0, settings('previous-visit'))
  expect(await screen.findByDisplayValue('previous-visit')).toBeVisible()
  // Depart and return in the same task, before zero-time cache collection.
  fireEvent.click(screen.getByRole('button', { name: 'Open fixture docs' }))
  fireEvent.click(screen.getByRole('button', { name: 'Reopen fixture operations' }))
  await fixture.read(1)
  expect(screen.queryByDisplayValue('previous-visit')).not.toBeInTheDocument()
  await fixture.finish(1, failure(503))
  expect(await screen.findByText('无法读取服务器配置')).toBeVisible()
  expect(screen.queryByDisplayValue('previous-visit')).not.toBeInTheDocument()
  expect(fixture.reads).toHaveLength(2)
  expect(fixture.writes).toEqual([])
})

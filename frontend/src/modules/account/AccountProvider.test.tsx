import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { AccountProvider } from './AccountProvider'
import { AccountSettingsPage } from './AccountSettingsPage'
import { useAccount } from './accountContext'
import { RecentResearchPanel } from './RecentResearchPanel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('marks an established session as expired after a protected API returns 401', async () => {
  let sessionReads = 0
  const fetchMock = vi.fn(async () => {
    sessionReads += 1
    if (sessionReads === 1) {
      return new Response(JSON.stringify({
        session_id: '25b191bb-2d85-4a88-8863-2cabf506a7a8',
        status: 'active',
        version: 1,
        allowed_actions: ['logout'],
        user: { user_id: '95306bf9-194d-4677-be2d-eef4f6aa86d1', email: 'researcher@example.com', display_name: null },
        expires_at: '2026-08-14T00:00:00Z',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(
      JSON.stringify({ error: { code: 'unauthenticated', message: '请先登录。', trace_id: 'trace-2' } }),
      { status: 401, headers: { 'Content-Type': 'application/json' } },
    )
  })
  vi.stubGlobal('fetch', fetchMock)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider><SessionProbe /></AccountProvider>
    </QueryClientProvider>,
  )
  expect(await screen.findByText('authenticated')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: '重新读取会话' }))

  await waitFor(() => expect(screen.getByText('expired')).toBeVisible())
})

it('clears private queries when a refresh changes only the user identity', async () => {
  let userId = 'first'
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    session_id: 'stable-session', status: 'active', version: 1, allowed_actions: ['logout'],
    user: { user_id: userId, email: `${userId}@example.invalid`, display_name: null },
    expires_at: '2099-01-01T00:00:00Z',
  })))
  const queryClient = new QueryClient()
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider><SessionProbe /></AccountProvider>
    </QueryClientProvider>,
  )
  expect(await screen.findByText('authenticated')).toBeVisible()
  const key = ['private', 'first', 'stable-session', 'research']
  queryClient.setQueryData(key, 'old research')
  queryClient.setQueryData(['public'], 'catalog')
  userId = 'second'
  fireEvent.click(screen.getByRole('button', { name: '重新读取会话' }))
  await waitFor(() => expect(queryClient.getQueryData(key)).toBeUndefined())
  expect(queryClient.getQueryData(['public'])).toBe('catalog')
  expect(screen.getByText('authenticated')).toBeVisible()
})

function SessionProbe() {
  const { retrySession, sessionState } = useAccount()
  return (
    <>
      <span>{sessionState.status}</span>
      <button type="button" onClick={retrySession}>重新读取会话</button>
    </>
  )
}

function researchResponse(taskId: string, title: string) {
  return Response.json({ items: [{
    adopted_theory_count: 0,
    allowed_actions: ['confirm_phenomenon'],
    blocker: null,
    created_at: '2026-08-08T08:00:00Z',
    current_framework_id: null,
    current_match_run_id: null,
    current_material_intake_run_id: null,
    current_phenomenon_candidate_id: 'candidate-1',
    current_stage: 'phenomenon_confirmation',
    entry_type: 'direct',
    next_action_label: '确认现象',
    phenomenon_summary: { phenomenon: title, research_intent: null },
    resume_path: `/research/${taskId}/phenomenon`,
    retry: null,
    seed_theory_id: null,
    seed_theory_name: null,
    stage_label: '现象待确认',
    status: 'active',
    task_id: taskId,
    updated_at: '2026-08-08T08:00:00Z',
    version: 1,
  }], next_cursor: null })
}

function renderAccountResearch(listResearch: (request: Request) => Promise<Response>) {
  const session = (userId: string) => Response.json({
    session_id: `session-${userId}`,
    status: 'active',
    version: 1,
    allowed_actions: ['logout'],
    user: { user_id: userId, email: `${userId}@example.invalid`, display_name: null },
    expires_at: '2026-12-01T00:00:00Z',
  })
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    switch (new URL(request.url).pathname) {
      case '/api/session': return session('first')
      case '/api/session/logout': return Response.json({
        session_id: 'session-first', status: 'revoked', version: 2, allowed_actions: [],
      })
      case '/api/session/login': return session('second')
      case '/api/research-tasks': return listResearch(request)
      default: return new Response(null, { status: 404 })
    }
  }))
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider><AccountResearch /></AccountProvider>
    </QueryClientProvider>,
  )
  return queryClient
}

async function switchToSecondAccount() {
  fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
  fireEvent.click(await screen.findByRole('button', { name: '登录第二个账号' }))
  expect(await screen.findByText('second@example.invalid')).toBeVisible()
}

// FE-01: a pending refresh must not render the previous account's cached research.
it('hides the first account’s recent research while the second account is loading', async () => {
  const firstTitle = '第一位研究者的合成课题'
  const listResearch = vi.fn()
    .mockResolvedValueOnce(researchResponse('task-1', firstTitle))
    .mockReturnValue(new Promise<Response>(() => {}))
  renderAccountResearch(listResearch)
  expect(await screen.findByText(firstTitle)).toBeVisible()

  await switchToSecondAccount()
  await waitFor(() => expect(listResearch).toHaveBeenCalledTimes(2))

  expect(screen.queryByText(firstTitle)).not.toBeInTheDocument()
})

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((complete) => { resolve = complete })
  return { promise, resolve }
}

function renderLogoutTest(reply: (request: Request) => Promise<Response>, nextUser = 'second') {
  const started = vi.fn(reply)
  const session = (user: string, id: string) => Response.json({
    session_id: id, status: 'active', version: 1, allowed_actions: ['logout'],
    user: { user_id: user, email: `${user}@example.invalid`, display_name: null },
    expires_at: '2099-01-01T00:00:00Z',
  })
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    switch (new URL(request.url).pathname) {
      case '/api/session': return session('first', 'logout-session-A')
      case '/api/session/logout': return started(request)
      case '/api/session/login': return session(nextUser, 'logout-session-B')
      default: throw new Error('Unexpected test request')
    }
  }))
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let account!: ReturnType<typeof useAccount>
  function Probe() {
    account = useAccount()
    const { sessionState } = account
    return <span>{sessionState.status === 'authenticated' ? sessionState.session.sessionId : sessionState.status}</span>
  }
  render(<QueryClientProvider client={queryClient}><AccountProvider><Probe /></AccountProvider></QueryClientProvider>)
  return { queryClient, started, current: () => account }
}

function logoutResponse(sessionId: string) {
  return Response.json({ session_id: sessionId, status: 'logged_out', version: 2, allowed_actions: [] })
}

it('shares one same-session logout and cancels and removes its private queries once', async () => {
  const response = deferredResponse()
  const lateRead = deferredResponse()
  const { queryClient, current, started } = renderLogoutTest(() => response.promise)
  await screen.findByText('logout-session-A')
  const oldKey = ['private', 'first', 'logout-session-A', 'pending']
  const publicKey = ['knowledge', 'public']
  let readSignal: AbortSignal | undefined
  queryClient.setQueryData(publicKey, 'public data')
  const read = queryClient.fetchQuery({
    queryKey: oldKey,
    queryFn: ({ signal }) => { readSignal = signal; return lateRead.promise },
  }).catch(() => undefined)
  expect(readSignal?.aborted).toBe(false)
  const cancels = vi.spyOn(queryClient, 'cancelQueries')
  const removals = vi.spyOn(queryClient, 'removeQueries')
  const completeFirst = vi.fn()
  const completeSecond = vi.fn()
  let both!: Promise<void[]>
  await act(async () => {
    both = Promise.all([current().logout(completeFirst), current().logout(completeSecond)])
  })
  expect(started).toHaveBeenCalledOnce()
  expect(completeFirst).not.toHaveBeenCalled()
  expect(completeSecond).not.toHaveBeenCalled()
  const post = started.mock.calls[0][0]
  expect(post.method).toBe('POST')
  expect(post.credentials).toBe('include')
  expect(post.headers.get('Idempotency-Key')).toBeTruthy()

  await act(async () => {
    response.resolve(logoutResponse('logout-session-A'))
    await both
  })
  expect(await screen.findByText('anonymous')).toBeVisible()
  expect(completeFirst).toHaveBeenCalledOnce()
  expect(completeSecond).toHaveBeenCalledOnce()
  expect(readSignal?.aborted).toBe(true)
  expect(cancels.mock.calls.filter(([scope]) => scope?.queryKey?.[0] === 'private')).toHaveLength(1)
  expect(removals.mock.calls.filter(([scope]) => scope?.queryKey?.[0] === 'private')).toHaveLength(1)
  expect(queryClient.getQueryState(oldKey)).toBeUndefined()
  expect(queryClient.getQueryData(publicKey)).toBe('public data')
  lateRead.resolve(Response.json({ data: 'stale' }))
  await read
  expect(queryClient.getQueryState(oldKey)).toBeUndefined()
})

it.each([401, 503])('preserves %i for both callers without automatic retry', async (status) => {
  const response = deferredResponse()
  const { queryClient, current, started } = renderLogoutTest(() => response.promise)
  await screen.findByText('logout-session-A')
  const oldKey = ['private', 'first', 'logout-session-A', 'cached']
  queryClient.setQueryData(oldKey, 'member data')
  const complete = vi.fn()
  let attempts!: Promise<PromiseSettledResult<void>[]>
  await act(async () => {
    attempts = Promise.allSettled([current().logout(complete), current().logout(complete)])
  })
  expect(started).toHaveBeenCalledOnce()
  const firstKey = started.mock.calls[0][0].headers.get('Idempotency-Key')
  await act(async () => {
    response.resolve(Response.json({ error: { code: 'fixture_failure' } }, { status }))
    expect(await attempts).toEqual([
      { status: 'rejected', reason: expect.objectContaining({ status }) },
      { status: 'rejected', reason: expect.objectContaining({ status }) },
    ])
  })
  expect(started).toHaveBeenCalledOnce()
  expect(complete).not.toHaveBeenCalled()
  if (status === 401) {
    expect(await screen.findByText('expired')).toBeVisible()
    expect(queryClient.getQueryState(oldKey)).toBeUndefined()
  } else {
    expect(screen.getByText('logout-session-A')).toBeVisible()
    expect(queryClient.getQueryData(oldKey)).toBe('member data')
    started.mockResolvedValueOnce(logoutResponse('logout-session-A'))
    await act(async () => { await current().logout(complete) })
    expect(started).toHaveBeenCalledTimes(2)
    expect(started.mock.calls[1][0].headers.get('Idempotency-Key')).not.toBe(firstKey)
    expect(complete).toHaveBeenCalledOnce()
    expect(await screen.findByText('anonymous')).toBeVisible()
    expect(queryClient.getQueryState(oldKey)).toBeUndefined()
  }
})

it.each(['first', 'second'])('does not join a prior session’s logout after a fresh sign-in as %s', async (nextUser) => {
  const oldResponse = deferredResponse()
  const newResponse = deferredResponse()
  const reply = vi.fn<(request: Request) => Promise<Response>>()
    .mockReturnValueOnce(oldResponse.promise)
    .mockReturnValueOnce(newResponse.promise)
  const { queryClient, current, started } = renderLogoutTest(reply, nextUser)
  await screen.findByText('logout-session-A')
  const oldCompletion = vi.fn()
  const newCompletion = vi.fn()
  let oldLogout!: Promise<void>
  let newLogout!: Promise<void>
  await act(async () => { oldLogout = current().logout(oldCompletion) })
  await waitFor(() => expect(started).toHaveBeenCalledOnce())
  await act(async () => { await current().login(`${nextUser}@example.invalid`, 'synthetic-only') })
  await screen.findByText('logout-session-B')
  const nextKey = ['private', nextUser, 'logout-session-B', 'cached']
  queryClient.setQueryData(nextKey, 'new session data')
  await act(async () => { newLogout = current().logout(newCompletion) })
  await waitFor(() => expect(started).toHaveBeenCalledTimes(2))
  expect(started.mock.calls[1][0].headers.get('Idempotency-Key')).not.toBe(
    started.mock.calls[0][0].headers.get('Idempotency-Key'),
  )

  await act(async () => {
    oldResponse.resolve(logoutResponse('logout-session-A'))
    await oldLogout
  })
  expect(screen.getByText('logout-session-B')).toBeVisible()
  expect(queryClient.getQueryData(nextKey)).toBe('new session data')
  expect(oldCompletion).not.toHaveBeenCalled()
  expect(newCompletion).not.toHaveBeenCalled()
  await act(async () => {
    newResponse.resolve(logoutResponse('logout-session-B'))
    await newLogout
  })
  expect(newCompletion).toHaveBeenCalledOnce()
  expect(await screen.findByText('anonymous')).toBeVisible()
  expect(queryClient.getQueryState(nextKey)).toBeUndefined()
})

it.each([200, 401])('ignores a late %i response from the previous session’s research request', async (status) => {
  const first = deferredResponse()
  const second = deferredResponse()
  const listResearch = vi.fn<(request: Request) => Promise<Response>>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
  const queryClient = renderAccountResearch(listResearch)
  const knowledgeKey = ['knowledge', 'home-preview']
  queryClient.setQueryData(knowledgeKey, '公共知识预览')
  await waitFor(() => expect(listResearch).toHaveBeenCalledTimes(1))
  const [firstQuery] = queryClient.getQueryCache().findAll({ fetchStatus: 'fetching' })

  await switchToSecondAccount()
  const [currentQuery] = queryClient.getQueryCache().findAll({ fetchStatus: 'fetching' })
  const observer = new QueryObserver(queryClient, { queryKey: currentQuery.queryKey, enabled: false })
  const unsubscribe = observer.subscribe(() => undefined)
  try {
    const firstTitle = '迟到的第一位研究者课题'
    const lateResponse = status === 200
      ? researchResponse('task-1', firstTitle)
      : Response.json({ error: { code: 'unauthenticated' } }, { status })
    const readResponse = vi.spyOn(lateResponse, 'text')
    first.resolve(lateResponse)
    await waitFor(() => expect(readResponse).toHaveBeenCalledOnce())
    await act(async () => { await readResponse.mock.results[0].value })

    expect(observer.getCurrentResult()).toMatchObject({ data: undefined, isPending: true })
    expect(screen.getByText('second@example.invalid')).toBeVisible()
    expect(screen.queryByText(firstTitle)).not.toBeInTheDocument()
    expect(listResearch.mock.calls[0][0].signal.aborted).toBe(true)
    expect(queryClient.getQueryState(firstQuery.queryKey)).toBeUndefined()
    expect(queryClient.getQueryData(knowledgeKey)).toBe('公共知识预览')

    const secondTitle = '第二位研究者的合成课题'
    second.resolve(researchResponse('task-2', secondTitle))
    expect(await screen.findByText(secondTitle)).toBeVisible()
  } finally {
    unsubscribe()
  }
})

function AccountResearch() {
  const { sessionState, login, logout } = useAccount()
  if (sessionState.status === 'anonymous') {
    return (
      <button type="button" onClick={() => void login('second@example.invalid', 'test-password')}>
        登录第二个账号
      </button>
    )
  }
  if (sessionState.status !== 'authenticated') return null
  return (
    <>
      <p>{sessionState.session.user.email}</p>
      <button type="button" onClick={() => void logout()}>退出登录</button>
      <RecentResearchPanel />
    </>
  )
}

function SettingsSessionProbe() {
  const { sessionState, login, logout } = useAccount()
  if (sessionState.status === 'anonymous') {
    return <button type="button" onClick={() => void login('next@example.invalid', 'test-password')}>登录下一个会话</button>
  }
  if (sessionState.status !== 'authenticated') return <span>{sessionState.status}</span>
  return (
    <>
      <span>{sessionState.session.sessionId}</span>
      <button type="button" onClick={() => void logout()}>结束当前会话</button>
      <AccountSettingsPage />
    </>
  )
}

const settingsReads = [
  { resource: 'profile', path: '/api/account', tab: null },
  { resource: 'credits', path: '/api/account/credits', tab: '积分与用量' },
  { resource: 'sessions', path: '/api/account/sessions', tab: '安全' },
] as const

it.each(settingsReads.flatMap((source) => [
  { ...source, nextUser: 'second', lateStatus: 200 },
  { ...source, nextUser: 'first', lateStatus: 401 },
]))('drops the $resource read at logout before $nextUser signs in (late $lateStatus)', async ({ resource, path: delayedPath, tab, nextUser, lateStatus }) => {
  let releaseOldRead!: () => void
  const oldReadGate = new Promise<void>((release) => { releaseOldRead = release })
  const accountRequests: Request[] = []
  const lateRequests: Request[] = []
  const watchDecoder = (response: Response) => vi.spyOn(response, 'text')
  const lateDecoders: Array<ReturnType<typeof watchDecoder>> = []
  const time = '2026-11-29T08:00:00Z'
  const session = (userId: string, sessionId: string) => Response.json({
    session_id: sessionId, status: 'active', version: 1,
    allowed_actions: ['logout'], expires_at: time,
    user: { user_id: userId, email: `${userId}@example.invalid`, display_name: null },
  })
  const account = (userId: string, email: string) => ({
    user_id: userId, email, display_name: null,
    role: 'member', status: 'active', version: 1,
    created_at: time, updated_at: time, last_login_at: null, is_protected_admin: false,
    preferences: {
      locale: 'zh-CN', timezone: 'Asia/Shanghai', model_improvement_allowed: false,
      research_updates_enabled: false, consent_policy_version: 'fixture', consent_updated_at: null, version: 1,
    },
  })
  let firstSession = true
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (path === '/api/session') return session('first', 'old-settings-session')
    if (path === '/api/session/logout') return Response.json({
      session_id: 'old-settings-session', status: 'revoked', version: 2, allowed_actions: [],
    })
    if (path === '/api/session/login') {
      firstSession = false
      return session(nextUser, 'new-settings-session')
    }
    const payload = (old: boolean) => {
      if (path === '/api/account') {
        return account(old ? 'first' : nextUser, old ? 'stale-settings@example.invalid' : 'next-settings@example.invalid')
      }
      if (path === '/api/account/sessions') return { items: old ? [{
        session_id: 'old-settings-session', current: true, created_at: time, last_seen_at: time,
        expires_at: time, device_label: '旧会话里的设备', ip_address: null,
      }] : [] }
      return { balance: old ? 9876 : 2345, credit_limit: 10000, grant_amount: 0, is_unlimited: false, entries: [], total_entries: 0, next_cursor: null }
    }
    if (path.startsWith('/api/account')) {
      accountRequests.push(request)
      if (!firstSession || path !== delayedPath) return Response.json(payload(firstSession))
      lateRequests.push(request)
      await oldReadGate
      const response = lateStatus === 200
        ? Response.json(payload(true))
        : Response.json({ error: { code: 'unauthenticated' } }, { status: 401 })
      lateDecoders.push(watchDecoder(response))
      return response
    }
    throw new Error(`Unexpected test request: ${path}`)
  }))
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const oldRoot = ['private', 'first', 'old-settings-session', 'account-settings']
  const oldKey = [...oldRoot, resource]
  const nextRoot = ['private', nextUser, 'new-settings-session', 'account-settings']
  const publicKey = ['knowledge', 'home-preview']
  // Even a previously cached profile is not displayed before this visit confirms it.
  if (resource === 'profile') queryClient.setQueryData(oldKey, {
    userId: 'first', email: 'prewarmed@example.invalid', displayName: 'Unconfirmed profile',
    role: 'member', status: 'active', version: 1, createdAt: time, isProtectedAdmin: false,
    preferences: {
      locale: 'zh-CN', timezone: 'Asia/Shanghai', modelImprovementAllowed: false,
      researchUpdatesEnabled: false, consentPolicyVersion: 'fixture', consentUpdatedAt: null, version: 1,
    },
  })
  queryClient.setQueryData([...oldRoot, 'unopened-section'], 'private cached data')
  queryClient.setQueryData(publicKey, 'public-data')
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider><SettingsSessionProbe /></AccountProvider>
    </QueryClientProvider>,
  )

  if (tab) {
    await screen.findByRole('heading', { name: '个人资料' })
    expect(accountRequests.map(({ url }) => new URL(url).pathname)).toEqual(['/api/account'])
    fireEvent.click(screen.getByRole('button', { name: tab }))
  }
  await waitFor(() => expect(lateRequests).toHaveLength(1))
  expect(new URL(lateRequests[0].url).pathname).toBe(delayedPath)
  expect(queryClient.getQueryState(oldKey)?.fetchStatus).toBe('fetching')
  expect(screen.queryByRole('heading', { name: '个人资料' })).not.toBeInTheDocument()
  expect(screen.queryByText('Unconfirmed profile')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: '结束当前会话' }))
  const loginButton = await screen.findByRole('button', { name: '登录下一个会话' })
  expect(lateRequests[0].signal.aborted).toBe(true)
  expect(queryClient.getQueryCache().findAll({ queryKey: oldRoot })).toEqual([])
  expect(queryClient.getQueryData(publicKey)).toBe('public-data')
  fireEvent.click(loginButton)
  expect(await screen.findByText('next-settings@example.invalid')).toBeVisible()
  if (tab) {
    fireEvent.click(screen.getByRole('button', { name: tab }))
    if (resource === 'credits') expect(await screen.findByLabelText('积分余额数值')).toHaveTextContent('2,345')
    else expect(await screen.findByText('没有其他活跃会话')).toBeVisible()
  }

  await act(async () => releaseOldRead())
  await waitFor(() => {
    expect(lateDecoders).toHaveLength(1)
    expect(lateDecoders[0]).toHaveBeenCalledOnce()
  })
  await act(async () => { await lateDecoders[0].mock.results[0].value })
  expect(screen.getByText('new-settings-session')).toBeVisible()
  expect(screen.queryByText('stale-settings@example.invalid')).not.toBeInTheDocument()
  expect(screen.queryByText('旧会话里的设备')).not.toBeInTheDocument()
  expect(screen.queryByText('expired')).not.toBeInTheDocument()
  expect(queryClient.getQueryCache().findAll({ queryKey: oldRoot })).toEqual([])
  expect(queryClient.getQueryData([...nextRoot, 'profile'])).toMatchObject({ userId: nextUser, email: 'next-settings@example.invalid' })
  expect(queryClient.getQueryData([...nextRoot, 'credits'])).toEqual(resource === 'credits'
    ? { page: 1, summary: expect.objectContaining({ balance: 2345 }) } : undefined)
  expect(queryClient.getQueryData([...nextRoot, 'sessions'])).toEqual(resource === 'sessions' ? [] : undefined)
})

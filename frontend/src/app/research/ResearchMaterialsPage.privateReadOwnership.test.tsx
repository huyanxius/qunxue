import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode, useLayoutEffect } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { AccountProvider, useAccount } from '../../modules/account'
import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { ResearchMaterialsPage } from './ResearchMaterialsPage'

const expiry = '2099-01-01T00:00:00Z'
const project = { task_id: 'a', project_title: '研究 A', stage_label: '项目研究', next_action_label: '重新进入',
  resume_path: '/research/a', updated_at: expiry, phenomenon_summary: null }
const file = { material_id: 'new-material', task_id: 'a', filename: '新会话的材料.txt', media_type: 'text/plain',
  size_bytes: 11, status: 'ready', version: 1, parse_version: 1, segment_count: 1,
  updated_at: expiry, error_code: null, material_kind: 'interview_transcript' }
const session = (id: string, owner = 'owner') => Response.json({
  session_id: id, status: 'active', version: 1, allowed_actions: ['logout'],
  user: { user_id: owner, email: 'owner@example.invalid', display_name: null },
  expires_at: expiry,
})

function SessionAndMaterials() {
  const account = useAccount()
  return <>
    <div aria-label="会话">{
      account.sessionState.status === 'authenticated' ? account.sessionState.session.sessionId : account.sessionState.status
    }</div>
    <button type="button" onClick={() => { void account.login('owner@example.invalid', 'synthetic-fixture') }}>新会话</button>
    {account.sessionState.status === 'authenticated' && <ResearchMaterialsPage userId={account.sessionState.session.user.userId} />}
  </>
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it.each([
  { nextOwner: 'owner', lateStatus: 401 },
  { nextOwner: 'different-owner', lateStatus: 401 },
  { nextOwner: 'owner', lateStatus: 200 },
  { nextOwner: 'different-owner', lateStatus: 200 },
])('cancels and evicts old materials for $nextOwner before a late $lateStatus can affect the new session', async ({ nextOwner, lateStatus }) => {
  const oldOwner = ['private', 'owner', 'old-session'] as const
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let finishOld!: (response: Response) => void
  const old = new Promise<Response>(resolve => { finishOld = resolve })
  let oldSignal!: AbortSignal
  let newOwner = false
  let oldReadAbortedAtEviction = false
  let observedOwnerAtEviction: string | null = null
  const calls: [string, string][] = []
  const remove = client.removeQueries.bind(client)
  vi.spyOn(client, 'removeQueries').mockImplementation(filters => {
    if (filters?.queryKey?.[0] !== 'private') return remove(filters)
    if (!observedOwnerAtEviction) {
      // React still displays the previous session as AccountProvider cancels/removes its data.
      observedOwnerAtEviction = screen.getByLabelText('会话').textContent
      oldReadAbortedAtEviction = oldSignal.aborted
      finishOld(lateStatus === 401
        ? Response.json({ error: { code: 'unauthorized', message: 'old read only' } }, { status: 401 })
        : Response.json({ task_id: 'a', items: [{ ...file, material_id: 'old-material', filename: '旧会话的材料.txt' }] }))
    }
    return remove(filters)
  })
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    calls.push([request.method, path])
    switch (path) {
      case '/api/session': return session('old-session')
      case '/api/session/login':
        newOwner = true
        return session('new-session', nextOwner)
      case '/api/research-tasks': return Response.json({ items: [project], next_cursor: null })
      case '/api/research-tasks/a/materials':
        if (newOwner) return Response.json({ task_id: 'a', items: [file] })
        oldSignal = request.signal
        return old
      default: throw new Error('Unexpected fixture request')
    }
  }))
  render(<QueryClientProvider client={client}><AccountProvider>
    <MemoryRouter initialEntries={['/research/materials?task_id=a']}><SessionAndMaterials /></MemoryRouter>
  </AccountProvider></QueryClientProvider>)

  await waitFor(() => expect(oldSignal?.aborted).toBe(false))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '新会话' })) })
  expect(observedOwnerAtEviction).toBe('old-session')
  expect(oldReadAbortedAtEviction).toBe(true)
  expect(await screen.findByText('new-session')).toBeVisible()
  expect(await screen.findByRole('link', { name: '打开材料 ' + file.filename })).toBeVisible()
  expect(screen.queryByRole('link', { name: '打开材料 旧会话的材料.txt' })).toBeNull()
  expect(client.getQueriesData({ queryKey: oldOwner })).toEqual([])
  await waitFor(() => expect(client.getQueriesData({ queryKey: ['private', nextOwner, 'new-session'] })).toHaveLength(1))
  expect(calls.filter(([method]) => method !== 'GET')).toEqual([['POST', '/api/session/login']])
  expect(calls.filter(([, path]) => path.endsWith('/materials'))).toHaveLength(2)
})

it('does not resurrect a retried material read after private eviction or after route teardown', async () => {
  const owner = ['private', 'owner', 'old-session'] as const
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let finishRetry!: (response: Response) => void
  const deferredRetry = new Promise<Response>(resolve => { finishRetry = resolve })
  const requests: Request[] = []
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    switch (new URL(request.url).pathname) {
      case '/api/session': return session('old-session')
      case '/api/research-tasks': return Response.json({ items: [project], next_cursor: null })
      case '/api/research-tasks/a/materials':
        requests.push(request)
        return requests.length === 1 ? Response.json({}, { status: 503 }) : deferredRetry
      default: throw new Error('Unexpected fixture request')
    }
  }))
  const view = render(<StrictMode><QueryClientProvider client={client}><AccountProvider>
    <MemoryRouter initialEntries={['/research/materials?task_id=a']}><SessionAndMaterials /></MemoryRouter>
  </AccountProvider></QueryClientProvider></StrictMode>)

  const retry = await screen.findByRole('button', { name: '重试' })
  fireEvent.click(retry)
  await waitFor(() => expect(requests).toHaveLength(2))
  expect(requests[1].signal.aborted).toBe(false)
  // Clear just as the account owner does. The old route is still mounted for this turn.
  await act(async () => {
    void client.cancelQueries({ queryKey: owner })
    client.removeQueries({ queryKey: owner })
    finishRetry(Response.json({ task_id: 'a', items: [file] }))
  })
  expect(requests[1].signal.aborted).toBe(true)
  expect(screen.queryByRole('link', { name: '打开材料 ' + file.filename })).toBeNull()
  expect(client.getQueriesData({ queryKey: owner })).toEqual([])
  view.unmount()
  expect(client.getQueriesData({ queryKey: owner })).toEqual([])
  expect(requests).toHaveLength(2)
})

it('still expires the active session when its current material read returns 401', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let currentReadCount = 0
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    switch (new URL(request.url).pathname) {
      case '/api/session': return session('old-session')
      case '/api/research-tasks': return Response.json({ items: [project], next_cursor: null })
      case '/api/research-tasks/a/materials':
        currentReadCount++
        return Response.json({ error: { code: 'unauthorized', message: 'current read' } }, { status: 401 })
      default: throw new Error('Unexpected fixture request')
    }
  }))
  render(<QueryClientProvider client={client}><AccountProvider>
    <MemoryRouter initialEntries={['/research/materials?task_id=a']}><SessionAndMaterials /></MemoryRouter>
  </AccountProvider></QueryClientProvider>)
  expect(await screen.findByText('expired')).toBeVisible()
  expect(currentReadCount).toBe(1)
  expect(client.getQueriesData({ queryKey: ['private', 'owner', 'old-session'] })).toEqual([])
})

it('loads materials when the unobserved zero-GC slot is collected before route layout', async () => {
  const key = ['private', 'owner', 'mount-session'] as const
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let collected = 0
  function CollectBeforeObserve() {
    useLayoutEffect(() => {
      const initial = client.getQueryCache().findAll({ queryKey: key })
      expect(initial).toHaveLength(1)
      expect(initial[0].getObserversCount()).toBe(0)
      client.removeQueries({ queryKey: key })
      collected++
    }, [])
    return null
  }
  const fetchFixture = vi.fn(async (request: Request) => {
    switch (new URL(request.url).pathname) {
      case '/api/research-tasks': return Response.json({ items: [project], next_cursor: null })
      case '/api/research-tasks/a/materials': return Response.json({ task_id: 'a', items: [file] })
      default: throw new Error('Unexpected fixture request')
    }
  })
  vi.stubGlobal('fetch', fetchFixture)
  render(<QueryClientProvider client={client}>
    <PrivateQuerySessionContext.Provider value={{ user: { userId: 'owner' }, sessionId: 'mount-session' }}>
      <MemoryRouter initialEntries={['/research/materials?task_id=a']}>
        <CollectBeforeObserve /><ResearchMaterialsPage userId="owner" />
      </MemoryRouter>
    </PrivateQuerySessionContext.Provider>
  </QueryClientProvider>)
  expect(collected).toBe(1)
  expect(await screen.findByRole('link', { name: '打开材料 ' + file.filename })).toBeVisible()
  expect(fetchFixture.mock.calls.map(([r]) => new URL(r.url).pathname))
    .toEqual(['/api/research-tasks', '/api/research-tasks/a/materials'])
})

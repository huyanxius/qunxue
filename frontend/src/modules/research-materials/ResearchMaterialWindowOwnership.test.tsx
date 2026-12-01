import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PrivateQuerySessionContext, privateQueryPrefix } from '../../query/privateQueryKey'
import { ResearchMaterialsPanel } from './ResearchMaterialsPanel'

const session = { user: { userId: 'owner-A' }, sessionId: 'session-A' }
type Scope = typeof session
const list = '/api/research-tasks/task-1/materials'
const header = 'X-Qunxue-Materials-Cursor'
const response = (body: unknown, status = 200, keyset = false) => Response.json(body, { status, headers: keyset ? { [header]: 'end' } : {} })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}
function row(id: string, name: string, pending = false) {
  return { task_id: 'task-1', material_id: id, filename: name, media_type: 'text/plain',
    size_bytes: 20, status: pending ? 'processing' : 'ready', ingestion_status: pending ? 'queued' : 'ready',
    version: 1, parse_version: 1, segment_count: 1,
    updated_at: '2026-08-29T00:00:00Z', error_code: null }
}
const material = row('material-A', '课题旧材料.txt')
const next = row('material-B', '课题新材料.txt')
const pending = row('unrelated', '仍在解析的材料.txt', true)
const listOf = (items: object[], keyset = false) => response({ task_id: 'task-1', items }, 200, keyset)
const analysis = () => response({ annotations: [], codes: [], memos: [] })
function intercept(fixture: (request: Request) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    return Promise.resolve(fixture(request))
  }))
}
function scenario(client: QueryClient, keyset: boolean, nextScope: Scope | null = null, presentation: 'workspace' | 'dialog' = 'workspace') {
  function OwnerSwitch() {
    const [active, setActive] = useState<Scope | null>(session)
    return <PrivateQuerySessionContext.Provider value={active}>
      <button onClick={() => {
        if (!nextScope) client.removeQueries({ queryKey: privateQueryPrefix })
        setActive(nextScope)
      }}>切换会话</button>
      <ResearchMaterialsPanel taskId="task-1" presentation={presentation} enableMaterialKeyset={keyset} />
    </PrivateQuerySessionContext.Provider>
  }
  return render(<QueryClientProvider client={client}><OwnerSwitch /></QueryClientProvider>)
}
function privateState(client: QueryClient) {
  return client.getQueryCache().findAll({ queryKey: ['private', session.user.userId, session.sessionId, 'research-materials'] })
}
const materialButton = (name: string) => ({ name: `查看材料：${name}` })
const tick = (duration = 1) => act(() => vi.advanceTimersByTimeAsync(duration))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('private research material window', () => {
  it.each([[false, 200], [false, 401], [true, 200], [true, 401]] as const)(
    'aborts and isolates an old response (opt-in: %s, response: %s)',
    async (keyset, status) => {
      const old = deferred<Response>()
      const requests: Request[] = []
      intercept((request) => {
        const url = new URL(request.url)
        if (url.pathname !== list) return analysis()
        expect(url.searchParams.get('pagination')).toBe(keyset ? 'keyset-v1' : null)
        requests.push(request)
        return requests.length === 1 ? old.promise : listOf([next], keyset)
      })
      const client = new QueryClient()
      const changed = { user: { userId: status === 401 ? 'owner-B' : session.user.userId }, sessionId: 'session-B' }
      scenario(client, keyset, changed)
      await waitFor(() => expect(requests).toHaveLength(1))
      fireEvent.click(screen.getByRole('button', { name: '切换会话' }))
      expect.soft(requests[0].signal.aborted).toBe(true)
      await act(async () => old.resolve(response({ task_id: 'task-1', items: [material] }, status, keyset)))
      expect.soft(requests).toHaveLength(2)
      if (requests.length === 2) expect(await screen.findByRole('button', materialButton(next.filename))).toBeVisible()
      expect.soft(screen.queryByRole('button', materialButton(material.filename))).not.toBeInTheDocument()
      await waitFor(() => expect(privateState(client)).toHaveLength(0))
    },
  )

  it.each([false, true])('distinguishes a failed initial read from a successful empty list (opt-in: %s)', async (keyset) => {
    const reads: string[] = []
    intercept((request) => {
      const url = new URL(request.url)
      if (url.pathname !== list) return analysis()
      reads.push(url.search)
      return reads.length === 1 ? response({ error: { message: '读取服务暂时不可用' } }, 503) : listOf([], keyset)
    })
    scenario(new QueryClient(), keyset)
    expect(await screen.findByRole('alert')).toHaveTextContent('读取服务暂时不可用')
    expect.soft(screen.queryByText('还没有研究材料')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试读取材料' }))
    expect(await screen.findByText('还没有研究材料')).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(reads).toEqual([keyset ? '?pagination=keyset-v1' : '', keyset ? '?pagination=keyset-v1' : ''])
  })

  it('never restores a deleted legacy row from an in-flight ingestion list', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('confirm', vi.fn(() => true))
    const held = deferred<Response>()
    const requests: Request[] = []
    intercept((request) => {
      const path = new URL(request.url).pathname
      if (request.method === 'DELETE') return new Response(null, { status: 204 })
      if (path !== list) return analysis()
      requests.push(request)
      return requests.length === 1 ? listOf([material, pending]) : held.promise
    })
    scenario(new QueryClient(), false)
    await tick()
    await tick(750)
    expect(requests).toHaveLength(2)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: `删除材料：${material.filename}` })))
    await tick()
    expect(screen.queryByRole('button', materialButton(material.filename))).not.toBeInTheDocument()
    await act(async () => held.resolve(listOf([material, pending])))
    await tick()
    expect.soft(requests[1].signal.aborted).toBe(true)
    expect.soft(screen.queryByRole('button', materialButton(material.filename))).not.toBeInTheDocument()
    expect(screen.getByRole('button', materialButton(pending.filename))).toBeVisible()
    expect(requests).toHaveLength(2)
  })

  it.each([false, true])('projects only rows in Query while exact source remains readable (opt-in: %s)', async (keyset) => {
    const fragment = { segment_id: 'segment', material_id: material.material_id, parse_id: 'parse',
      ordinal: 0, kind: 'paragraph', text: '只在本地阅读台呈现的原文。', locator: { paragraph: 1 } }
    intercept((request) => {
      const { pathname } = new URL(request.url)
      if (pathname === list) return listOf([{ ...material, segments: [{ text: '列表响应不应携带的私有文本。' }] }], keyset)
      if (pathname === `${list}/${material.material_id}`) return response({ ...material, segments: [fragment] })
      return analysis()
    })
    const client = new QueryClient()
    scenario(client, keyset)
    fireEvent.click(await screen.findByRole('button', materialButton(material.filename)))
    expect(await screen.findByText(fragment.text, { exact: true })).toBeVisible()
    const entries = privateState(client)
    expect(entries.some((query) => Array.isArray(query.state.data))).toBe(true)
    const cached = JSON.stringify(entries.map((query) => query.state.data))
    expect(cached).not.toContain('segments')
    expect(cached).not.toContain(fragment.text)
    expect(cached).not.toContain('列表响应不应携带的私有文本。')
  })

  it('does not recreate a private scope or start a late detail read after sign-out', async () => {
    const held = deferred<Response>()
    const uploaded = row('uploaded', '旧会话上传.txt')
    const requests: Request[] = []
    intercept((request) => {
      const { pathname } = new URL(request.url)
      requests.push(request)
      if (request.method === 'POST' && pathname === list) return held.promise
      if (pathname === list) return listOf([material])
      return analysis()
    })
    const client = new QueryClient()
    scenario(client, false, null, 'dialog')
    await screen.findByRole('button', materialButton(material.filename))
    fireEvent.change(screen.getByLabelText('选择研究材料文件'), {
      target: { files: [new File(['合成'], uploaded.filename, { type: 'text/plain' })] },
    })
    await waitFor(() => expect(requests.some((request) => request.method === 'POST')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: '切换会话' }))
    expect.soft(requests.find((request) => request.method === 'POST')?.signal.aborted).toBe(true)
    await act(async () => held.resolve(response(uploaded, 201)))
    expect.soft(screen.queryByRole('button', materialButton(uploaded.filename))).not.toBeInTheDocument()
    expect(privateState(client)).toHaveLength(0)
    expect(requests.some((request) => new URL(request.url).pathname.endsWith('/uploaded'))).toBe(false)
  })
})

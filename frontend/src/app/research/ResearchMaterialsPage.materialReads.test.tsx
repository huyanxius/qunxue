import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AccountProvider, useAccount } from '../../modules/account'
import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { ResearchMaterialsPage } from './ResearchMaterialsPage'

const time = '2026-12-03T00:00:00Z'
const path = '/research/materials'
const api = '/api/research-tasks'
const materials = (task: string) => api + '/' + task + '/materials'
const study = (id: string) => ({
  task_id: id, project_title: '研究 ' + id, stage_label: '项目研究', next_action_label: '重新进入',
  resume_path: '/research/' + id, updated_at: time, phenomenon_summary: null,
})
const row = (task: string, id: string, filename: string) => ({
  material_id: id, task_id: task, filename, media_type: 'text/plain', size_bytes: 11,
  status: 'ready', version: 1, parse_version: 1, segment_count: 1,
  updated_at: time, error_code: null, material_kind: 'interview_transcript',
})
const documents = {
  a: row('a', 'id-a', '原文 A.txt'),
  b: row('b', 'id-b', '原文 B.txt'),
  created: row('a', 'created', '新增原文.txt'),
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const list = (task: string, ...items: ReturnType<typeof row>[]) => json({ task_id: task, items })
function deferred() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}
function fixture(
  materialReply: (request: Request, pathname: string) => Promise<Response> | Response,
  studies = () => [study('a'), study('b')],
) {
  const requests: { method: string; path: string; signal: AbortSignal }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const pathname = new URL(request.url).pathname
    requests.push({ method: request.method, path: pathname, signal: request.signal })
    if (pathname === api) return json({ items: studies(), next_cursor: null })
    return materialReply(request, pathname)
  }))
  return {
    requests,
    getReads: () => requests.filter((request) => request.path.endsWith('/materials') && request.method === 'GET'),
    writes: () => requests.filter((request) => !['GET', 'HEAD'].includes(request.method))
      .map(({ method, path: pathname }) => [method, pathname]),
  }
}
function ScopeSwitch() {
  const navigate = useNavigate()
  return <button type="button" onClick={() => navigate(path + '?task_id=b')}>换到测试的研究 B</button>
}

function go(start = path + '?task_id=a') {
  return render(<MemoryRouter initialEntries={[start]}><ResearchMaterialsPage userId="owner" /><ScopeSwitch /></MemoryRouter>)
}

function SessionAwarePage() {
  const { sessionState } = useAccount()
  return <>
    <div aria-label="读取用例会话状态">{sessionState.status}</div>
    {sessionState.status === 'authenticated' ? <ResearchMaterialsPage userId="owner" /> : null}
  </>
}
const materialLink = (name: string) => screen.queryByRole('link', { name: '打开材料 ' + name })
const materialVisible = (name: string) => screen.findByRole('link', { name: '打开材料 ' + name })
function upload(filename = documents.created.filename) {
  fireEvent.click(screen.getByRole('button', { name: '添加材料' }))
  const dialog = screen.getByRole('dialog', { name: '添加材料' })
  const field = dialog.querySelector<HTMLInputElement>('input[type=file]')!
  fireEvent.change(field, { target: { files: [new File(['合成材料'], filename, { type: 'text/plain' })] } })
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('aggregate material library read ownership', () => {
  it('reads only the selected project on cold open, then fills and reuses the entire overview', async () => {
    const f = fixture((_request, p) => p === materials('a') ? list('a', documents.a) : list('b', documents.b))
    go()
    await materialVisible(documents.a.filename)
    expect(f.getReads().map(item => item.path)).toEqual([materials('a')])
    expect(materialLink(documents.b.filename)).toBeNull()

    const library = screen.getByRole('region', { name: '我的研究' })
    fireEvent.click(within(library).getByRole('link', { name: '我的研究' }))
    const b = await screen.findByRole('link', { name: '打开研究 研究 b' })
    expect(await within(b).findByText('1 份文件')).toBeVisible()
    expect(f.getReads().map(item => item.path)).toEqual([materials('a'), materials('b')])
    fireEvent.click(b)
    await materialVisible(documents.b.filename)
    expect(materialLink(documents.a.filename)).toBeNull()
    expect(f.getReads()).toHaveLength(2)
    expect(f.writes()).toEqual([])
  })

  it('keeps a selected read failure distinct from empty and retries only that project', async () => {
    let calls = 0
    const f = fixture(async (_request, p) => {
      if (p === materials('a') && ++calls === 1) throw new TypeError('Fixture network disconnected')
      if (p === materials('a')) return list('a')
      return list('b', documents.b)
    })
    go()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('当前项目的文件暂时无法读取。')
    expect(screen.queryByRole('heading', { name: '从材料开始研究' })).toBeNull()
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('heading', { name: '从材料开始研究' })).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(f.getReads().map(item => item.path)).toEqual([materials('a'), materials('a')])
  })

  it('retries only failed overview projects without replacing an active read or refetching ready materials', async () => {
    let aReads = 0
    const retryA = deferred()
    const pendingC = deferred()
    const documentC = row('c', 'id-c', '原文 C.txt')
    const f = fixture((_request, p) => {
      if (p === materials('a')) return ++aReads === 1 ? json({}, 503) : retryA.promise
      if (p === materials('b')) return list('b', documents.b)
      if (p === materials('c')) return pendingC.promise
      throw new Error('Unexpected fixture path ' + p)
    }, () => [study('a'), study('b'), study('c')])
    go(path + '?tab=files')

    const b = await materialVisible(documents.b.filename)
    const c = f.getReads().find(x => x.path === materials('c'))!
    expect(c.signal.aborted).toBe(false)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('1 个项目的文件暂时无法读取。')
    const retry = within(alert).getByRole('button', { name: '重试' })
    act(() => { retry.click(); retry.click() })
    expect(c.signal.aborted).toBe(false)
    await waitFor(() => expect(f.getReads().map(item => item.path)).toEqual([
      materials('a'), materials('b'), materials('c'), materials('a'),
    ]))
    expect(materialLink(documents.b.filename)).toBe(b)
    expect(b).not.toHaveAttribute('aria-disabled', 'true')

    await act(async () => { retryA.resolve(list('a', documents.a)) })
    expect(await materialVisible(documents.a.filename)).toBeVisible()
    expect(materialLink(documentC.filename)).toBeNull()
    expect(c.signal.aborted).toBe(false)
    await act(async () => { pendingC.resolve(list('c', documentC)) })
    expect(await materialVisible(documentC.filename)).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(f.writes()).toEqual([])
  })

  it('does not let a successful older read erase a just-saved material or the older established row', async () => {
    const old = deferred()
    const f = fixture((request, p) => {
      if (p === materials('a') && request.method === 'GET') return old.promise
      if (p === materials('a') && request.method === 'POST') return json(documents.created, 201)
      return list('b', documents.b)
    })
    go()
    await screen.findByRole('heading', { name: '研究 a' })
    await waitFor(() => expect(f.getReads().some(x => x.path === materials('a'))).toBe(true))
    upload()
    await materialVisible(documents.created.filename)
    await act(async () => { old.resolve(list('a', documents.a)) })
    expect(await materialVisible(documents.a.filename)).toBeVisible()
    expect(materialLink(documents.created.filename)).toBeVisible()
    expect(f.writes()).toEqual([['POST', materials('a')]])
    expect(f.getReads()).toHaveLength(1)
  })

  it('does not resurrect deleted old rows or re-add an item uploaded and deleted during the same read', async () => {
    const first = deferred()
    const old = deferred()
    let aReads = 0
    let aUploads = 0
    const f = fixture((request, p) => {
      if (p === materials('a') && request.method === 'GET') return ++aReads === 1 ? first.promise : old.promise
      if (p === materials('b') && request.method === 'GET') return list('b', documents.b)
      if (p === materials('a') && request.method === 'POST') return json(++aUploads === 1 ? documents.a : documents.created, 201)
      if (p.startsWith(materials('a') + '/') && request.method === 'DELETE') return new Response(null, { status: 204 })
      throw new Error('Unexpected fixture path ' + p)
    })
    vi.stubGlobal('confirm', () => true)
    go(path + '?tab=files')
    await materialVisible(documents.b.filename)
    // A write acknowledged during A's initial read survives an A read error.
    upload(documents.a.filename)
    await materialVisible(documents.a.filename)
    await act(async () => { first.resolve(json({}, 503)) })
    fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(aReads).toBe(2))
    upload()
    await materialVisible(documents.created.filename)
    for (const document of [documents.a, documents.created]) {
      fireEvent.click(screen.getByRole('button', { name: '删除文件 ' + document.filename }))
      await waitFor(() => expect(materialLink(document.filename)).toBeNull())
    }
    // The second read captured both files before their deletes; neither may return.
    await act(async () => { old.resolve(list('a', documents.a, documents.created)) })
    expect(materialLink(documents.b.filename)).toBeVisible()
    expect(materialLink(documents.a.filename)).toBeNull()
    expect(materialLink(documents.created.filename)).toBeNull()
    expect(f.writes()).toEqual([
      ['POST', materials('a')], ['POST', materials('a')],
      ['DELETE', materials('a') + '/id-a'], ['DELETE', materials('a') + '/created'],
    ])
  })

  it('aborts an obsolete material read on a project switch before the normal session owner sees a late 401', async () => {
    const old = deferred()
    const f = fixture((_request, p) => {
      if (p === '/api/session') return json({
        session_id: 'fixture-active', expires_at: time,
        user: { user_id: 'owner', email: 'example@example.invalid', display_name: '合成用户' },
      })
      return p === materials('a') ? old.promise : list('b', documents.b)
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><AccountProvider>
      <MemoryRouter initialEntries={[path + '?task_id=a']}>
        <SessionAwarePage /><ScopeSwitch />
      </MemoryRouter>
    </AccountProvider></QueryClientProvider>)
    await waitFor(() => expect(f.getReads().some(x => x.path === materials('a'))).toBe(true))
    expect(screen.getByLabelText('读取用例会话状态')).toHaveTextContent('authenticated')
    const oldRead = f.getReads().find(x => x.path === materials('a'))!
    fireEvent.click(screen.getByRole('button', { name: '换到测试的研究 B' }))
    await materialVisible(documents.b.filename)
    const abortedBeforeOldDelivery = oldRead.signal.aborted
    await act(async () => { old.resolve(json({ error: { code: 'unauthorized', message: 'Fixture old read' } }, 401)) })
    expect(screen.getByLabelText('读取用例会话状态')).toHaveTextContent('authenticated')
    expect(abortedBeforeOldDelivery).toBe(true)
    expect(materialLink(documents.b.filename)).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not reuse local rows across either a new session or a different signed-in account', async () => {
    let version = 0
    const changed = ['第一次会话.txt', '同账户新会话.txt', '不同账户.txt']
    const f = fixture(() => list('a', row('a', 'scoped-' + version, changed[version])))
    const host = (id: string, sessionId: string) => <MemoryRouter initialEntries={[path + '?task_id=a']}>
      <PrivateQuerySessionContext.Provider value={{ sessionId, user: { userId: id } }}>
        <ResearchMaterialsPage userId={id} />
      </PrivateQuerySessionContext.Provider>
    </MemoryRouter>
    const view = render(host('owner', 'one'))
    await materialVisible(changed[0])
    version += 1
    view.rerender(host('owner', 'two'))
    await materialVisible(changed[1])
    expect(materialLink(changed[0])).toBeNull()
    version += 1
    view.rerender(host('other', 'three'))
    await materialVisible(changed[2])
    expect(materialLink(changed[1])).toBeNull()
    expect(f.getReads().map(x => x.path)).toEqual([materials('a'), materials('a'), materials('a')])
  })

  it('does not fetch any materials when the chosen project is absent from the signed-in project list', async () => {
    const f = fixture(() => list('a', documents.a))
    go(path + '?task_id=unknown')
    await screen.findByRole('button', { name: '添加材料' })
    await act(async () => { await Promise.resolve() })
    expect(f.requests.some(item => item.path === api)).toBe(true)
    expect(f.getReads()).toEqual([])
    expect(materialLink(documents.a.filename)).toBeNull()
    // Preserve the existing unknown-URL state; do not change authorization or label it as an empty project.
    expect(screen.getByText('正在读取研究材料…')).toBeVisible()
  })
})

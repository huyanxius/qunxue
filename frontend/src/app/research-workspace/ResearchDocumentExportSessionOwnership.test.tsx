import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Fragment, type ReactNode } from 'react'
import { Link, MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { AccountProvider, useAccount } from '../../modules/account'
import { ResearchDocumentExportProvider } from './ResearchDocumentExportProvider'
import { ResearchDocumentWorkbench } from './ResearchDocumentWorkbench'

vi.mock('../agent/ResearchAgentConversationPage', () => ({ ResearchAgentConversationPage: () => null }))
vi.mock('./ResearchMapCanvas', () => ({
  ResearchMapCanvas: ({ expandedNodeContent }: { expandedNodeContent: Record<string, ReactNode> }) => (
    <>{Object.entries(expandedNodeContent).map(([id, child]) => <Fragment key={id}>{child}</Fragment>)}</>
  ),
}))

const taskId = 'existing-export-session'
const taskPath = '/api/research-tasks/' + taskId
const workspace = '/research/' + taskId + '/workspace/'

function document(id: string, plan: string) {
  return {
    task_id: taskId, document_id: id, theory_plan_id: plan, knowledge_release_id: 'fixture-release',
    revision_id: id + '-3', version: 3, title: '既有合成研究文稿', status: 'confirmed', actor: 'user',
    change_summary: '已保存且已确认的合成稿', restored_from_version: null, confirmed_at: '2026-01-01T00:01:00Z',
    research_analysis: null, created_at: '2026-01-01T00:00:00Z',
    sections: [{ section_id: 'research_question', key: 'research_question', title: '研究问题', content: '甲会话已保存正文',
      status: 'reviewed', evidence_refs: [], citation_refs: [] }],
    formatting: { template_id: 'chinese-social-science', csl_style_id: 'china-national-standard-gb-t-7714-2015-author-date', locale: 'zh-CN' },
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

it.each([
  ['leave', 200], ['after', 200], ['after', 401],
  ['atomic', 200], ['atomic', 401], ['different', 200], ['current', 401],
  ['draft', 409], ['conflict', 409], ['down', 503],
  ['after', 503], ['atomic', 409], ['leave-failure', 409],
] as const)('keeps the existing Workbench export inside its session (%s %s)', async (mode, lateStatus) => {
  const confirmed = document('audit-export-existing-doc', 'audit-export-theory')
  const a = mode === 'draft' ? { ...confirmed, status: 'draft', confirmed_at: null } : confirmed
  const currentFailure = mode === 'draft' || mode === 'conflict' || mode === 'down'
  const requestId = '1054cd51-5658-46d7-9821-e3b75ca90adc'
  const serverMessage = 'only the latest confirmed document version can be exported'
  const b = { ...a, sections: [{ ...a.sections[0], content: '乙会话已保存正文' }] }
  const exportPath = '/api/research-documents/' + a.document_id + '/export'
  const fileName = 'approved-old-draft-v3-fixture.md'
  const fixtureBody = '甲已确认的合成成果，仅用于会话交接验证'
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const writes: string[] = []
  const exports: Request[] = []
  const downloads: { filename: string; shell: string | null }[] = []
  let reply: ((r: Response) => void) | undefined
  let session = 'download-a'
  let sessionGets = 0

  const label = () => screen.getByLabelText('现用导出账户').textContent
  const blob = vi.fn((value: Blob) => { void value; return 'blob:synthetic-only' })
  const url = globalThis.URL
  const make = Object.getOwnPropertyDescriptor(url, 'createObjectURL')
  const release = Object.getOwnPropertyDescriptor(url, 'revokeObjectURL')
  Object.defineProperty(url, 'createObjectURL', { configurable: true, value: blob })
  Object.defineProperty(url, 'revokeObjectURL', { configurable: true, value: vi.fn() })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ filename: this.download, shell: label() })
  })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init)
    const path = new URL(req.url).pathname
    if (req.method !== 'GET') {
      writes.push(req.method + ' ' + path)
      return Response.json({}, { status: 405 })
    }
    if (path === '/api/session') {
      sessionGets++
      return Response.json({
        session_id: session, version: 1, status: 'active', allowed_actions: ['logout'], expires_at: '2030-01-01T00:00:00Z',
        user: { user_id: session === 'download-b' && mode === 'different' ? 'synthetic-b' : 'synthetic-a',
          email: 'fixture@example.invalid', display_name: session === 'download-b' ? '乙账户' : '甲账户' },
      })
    }
    if (path === exportPath) {
      exports.push(req)
      return new Promise<Response>(resolve => { reply = resolve })
    }
    if (path === taskPath + '/navigation') return Response.json({
      task_id: taskId, current_framework_id: a.document_id, current_theory_plan_id: a.theory_plan_id, current_match_run_id: null,
      allowed_actions: [], knowledge_release_id: 'fixture-release', resume_path: workspace + 'writing',
    })
    if (path === taskPath + '/research-documents' || path === '/api/research-documents/' + a.document_id + '/versions')
      return Response.json({ items: [session === 'download-a' ? a : b] })
    return Response.json({ items: [] })
  }))
  function Scope() {
    const { sessionState, retrySession } = useAccount()
    return <>
      <output aria-label="现用导出账户">{sessionState.status === 'authenticated' ? sessionState.session.sessionId : sessionState.status}</output>
      <button type="button" onClick={() => { session = 'download-b'; retrySession() }}>收到新用户会话</button>
      <Link to="/outside-audit-document">离开文稿工作台</Link>
      <Link to={workspace + 'writing'}>返回文稿工作台</Link>
      <Routes>
        <Route path="/research/:task_id/workspace/:tool" element={sessionState.status === 'authenticated'
          ? <ResearchDocumentWorkbench embedded workspaceMode="framework" focusDocument initialDocumentId={a.document_id} /> : null} />
        <Route path="/outside-audit-document" element={<p>当前页已离开文稿</p>} />
      </Routes>
    </>
  }
  function respond(status: number = lateStatus) {
    if (status !== 200) {
      const code = status === 401 ? 'unauthenticated' : status === 409 ? 'validation_error' : 'internal_server_error'
      reply!(Response.json({
        error: { code, message: status === 409 ? serverMessage : 'Raw internal fixture error', trace_id: 'ca836763-122d-454a-9d16-a599bf697d9c' },
      }, { status, headers: { 'X-Request-ID': requestId } }))
      return
    }
    reply!(Response.json({
      document_id: a.document_id, task_id: taskId, theory_plan_id: a.theory_plan_id, knowledge_release_id: 'fixture-release',
      version: 3, filename: fileName, media_type: 'text/markdown', markdown: fixtureBody, manifest: { schema_version: 'research-delivery-v2' },
    }))
  }
  let atRelease: { shell: string | null; aborted: boolean } | undefined
  let stop = () => {}
  try {
    render(<QueryClientProvider client={client}><AccountProvider><ResearchDocumentExportProvider>
      <MemoryRouter initialEntries={[workspace + 'writing']}><Scope /></MemoryRouter>
    </ResearchDocumentExportProvider></AccountProvider></QueryClientProvider>)
    expect(await screen.findByText(a.sections[0].content)).toBeVisible()
    const exportMenu = () => screen.getByLabelText('导出研究文档').closest('details')!
    const download = () => within(exportMenu()).getByRole('button', { name: /^下载 Markdown$/ })
    exportMenu().open = true
    fireEvent.click(download())
    await waitFor(() => expect(reply).toBeDefined())
    expect(new URL(exports[0].url).searchParams.get('version')).toBe('3')
    const observed = () => ({ shell: label(), aborted: exports[0].signal.aborted })

    if (mode === 'leave' || mode === 'leave-failure') {
      fireEvent.click(screen.getByRole('link', { name: '离开文稿工作台' }))
      expect(await screen.findByText('当前页已离开文稿')).toBeVisible()
      atRelease = observed()
      await act(async () => { respond() })
      if (mode === 'leave') {
        await waitFor(() => expect(downloads).toEqual([{ filename: fileName, shell: 'download-a' }]))
      } else {
        fireEvent.click(screen.getByRole('link', { name: '返回文稿工作台' }))
        expect(await screen.findByText(a.sections[0].content)).toBeVisible()
      }
    } else if (mode === 'current' || currentFailure) {
      if (mode === 'down') exportMenu().open = false
      atRelease = observed()
      await act(async () => { respond() })
    } else if (mode === 'after') {
      fireEvent.click(screen.getByRole('button', { name: '收到新用户会话' }))
      await waitFor(() => expect(label()).toBe('download-b'))
      atRelease = observed()
      await act(async () => { respond() })
    } else {
      stop = client.getQueryCache().subscribe(event => {
        if (atRelease || event.type !== 'updated' || event.query.queryKey.join('/') !== 'account/session') return
        if ((event.query.state.data as { sessionId?: string } | undefined)?.sessionId !== 'download-b') return
        atRelease = observed()
        respond()
      })
      fireEvent.click(screen.getByRole('button', { name: '收到新用户会话' }))
      await waitFor(() => expect(atRelease?.shell).toBe('download-a'))
    }
    const staysInSession = mode === 'leave' || mode === 'leave-failure' || currentFailure
    const expected = staysInSession ? 'download-a' : mode === 'current' ? 'expired' : 'download-b'
    await waitFor(() => expect(label()).toBe(expected))
    const payload = blob.mock.calls.length ? await new Promise<string>((done, reject) => {
      const reader = new FileReader()
      reader.addEventListener('load', () => done(String(reader.result)))
      reader.addEventListener('error', reject)
      reader.readAsText(blob.mock.calls[0][0])
    }) : null
    if (mode === 'leave') expect(payload).toBe(fixtureBody)
    else {
      expect(downloads).toEqual([])
      expect(payload).toBeNull()
    }
    expect(atRelease?.aborted).toBe(!staysInSession && mode !== 'current')
    expect(writes).toEqual([])
    expect(exports).toHaveLength(1)
    expect(sessionGets).toBe(staysInSession || mode === 'current' ? 1 : 2)
    expect(downloads).toHaveLength(blob.mock.calls.length)
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['private'] })).toHaveLength(0))
    if (currentFailure) {
      const area = within(screen.getByRole('region', { name: '研究文档节点' }))
      const expectedCopy = mode === 'down' ? '未能导出文稿。请稍后再试。' : '请刷新文稿并检查确认状态'
      const notices = area.queryAllByRole('alert').filter(node => node.textContent?.includes(expectedCopy))
      expect(notices).toHaveLength(1)
      const [notice] = notices
      expect(notice).toBeVisible()
      expect(notice).toHaveTextContent(requestId)
      expect(notice).not.toHaveTextContent(serverMessage)
      expect(notice).not.toHaveTextContent('Raw internal fixture error')
      exportMenu().open = true
      expect(download()).not.toBeDisabled()
      if (mode === 'down') {
        fireEvent.click(download())
        await waitFor(() => expect(exports).toHaveLength(2))
        expect(area.queryByText(/未能导出文稿/)).not.toBeInTheDocument()
        await act(async () => { respond(200) })
        await waitFor(() => expect(downloads).toEqual([{ filename: fileName, shell: 'download-a' }]))
        expect(writes).toEqual([])
      }
    } else {
      expect(screen.queryByText(/刷新文稿并检查确认状态|未能导出文稿|请求编号/)).not.toBeInTheDocument()
    }
  } finally {
    stop()
    click.mockRestore()
    if (make) Object.defineProperty(url, 'createObjectURL', make)
    else Reflect.deleteProperty(url, 'createObjectURL')
    if (release) Object.defineProperty(url, 'revokeObjectURL', release)
    else Reflect.deleteProperty(url, 'revokeObjectURL')
  }
})

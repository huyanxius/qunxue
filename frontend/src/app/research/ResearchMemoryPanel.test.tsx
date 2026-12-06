import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { Profiler } from 'react'
import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResearchMemoryPanel } from './ResearchMemoryPanel'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
function memoryView(preview: boolean, taskId: string | null, locale: AppLocale) {
  return <AppLocaleContext.Provider value={{ locale, setLocale: () => undefined, text: (zh, en) => locale === 'zh-CN' ? zh : en }}>
    <MemoryRouter initialEntries={['/research/materials?tab=memory&preview=memory']}>
      <ResearchMemoryPanel taskId={taskId} projectName="研究项目" preview={preview} />
    </MemoryRouter>
  </AppLocaleContext.Provider>
}
function setup(preview = true, taskId: string | null = null, locale: AppLocale = 'zh-CN') {
  return render(memoryView(preview, taskId, locale))
}
describe('ResearchMemoryPanel', () => {
  it('keeps one localized personal or project scope while leaving authored text unchanged', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const view = setup(true, 'project-1', 'en-US')
    expect(screen.getByRole('heading', { name: 'About this project' })).toBeVisible()
    expect(screen.getByText('研究项目')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Memory settings' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Use project memory' }))
    expect(screen.getByRole('switch', { name: 'Use project memory' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('switch', { name: 'Learn from conversations' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Add memory' }))
    const authored = '保留「松林」引文：Input One。'
    fireEvent.change(screen.getByLabelText('What should the agent remember for this project?'), { target: { value: authored } })
    view.rerender(memoryView(true, 'project-1', 'zh-CN'))
    expect(screen.getByLabelText('希望在这个项目里记住什么？')).toHaveValue(authored)
    expect(screen.getByRole('switch', { name: '使用项目记忆' })).toHaveAttribute('aria-checked', 'false')
    view.rerender(memoryView(true, 'project-1', 'en-US'))
    fireEvent.click(screen.getByRole('button', { name: 'Save memory' }))
    expect(screen.getByRole('status')).toHaveTextContent('Sample memory updated in this preview.')
    expect(screen.getByRole('button', { name: 'View memory: ' + authored })).toHaveTextContent(authored)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('uses one localized, manually retried overview error for each actual HTTP status', async () => {
    const faults = [503, 429, 409]
    const authoredSummary = '原样概览：Native summary.'
    const server = installMemoryServer({
      entries: [record('来源文本保持中文。')],
      overview: () => {
        const status = faults.shift()
        return Promise.resolve(status ? json({ detail: '原始服务描述（不用于英语界面）' }, status) : json({ summary: authoredSummary, scope_version: 3, memory_count: 1 }))
      },
    })
    const view = setup(false, null, 'en-US')
    expect(await screen.findByText('The overview is unavailable. You can still view and edit memory records.')).toBeVisible()
    expect(screen.queryByText('原始服务描述（不用于英语界面）')).not.toBeInTheDocument()
    view.rerender(memoryView(false, null, 'zh-CN'))
    expect(screen.getByText('概览暂未生成，你仍可查看和编辑记忆明细。')).toBeVisible()
    view.rerender(memoryView(false, null, 'en-US'))
    expect(server.overviewVersions).toEqual([3])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('An overview is already being prepared. Try again shortly.')).toBeVisible()
    expect(server.overviewVersions).toEqual([3, 3])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('The memories changed. Refresh records before rebuilding the overview.')).toBeVisible()
    expect(server.overviewVersions).toEqual([3, 3, 3])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(authoredSummary)).toBeVisible()
    expect(server.overviewVersions).toEqual([3, 3, 3, 3])
    expect(server.deletes).toEqual([])
  })

  it('keeps a versioned delete conflict on the manual refresh path in English', async () => {
    const authored = '保留原始访谈记录。'
    const server = installMemoryServer({
      entries: [{ ...record(authored), version: 3 }],
      deleteResponse: () => Promise.resolve(json({ detail: 'not the presentation message' }, 409)),
    })
    setup(false, null, 'en-US')
    await screen.findByText('概览：' + authored)
    fireEvent.click(screen.getByRole('button', { name: 'Show memory records' }))
    fireEvent.click(screen.getByRole('button', { name: 'View memory: ' + authored }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete memory?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete memory' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This record changed elsewhere. Refresh records before trying again.')
    expect(screen.queryByText('not the presentation message')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'View memory: ' + authored })).toBeVisible()
    const retry = screen.getByRole('button', { name: 'Refresh records' })
    await waitFor(() => expect(retry).toHaveFocus())
    const attempted = [{ path: '/api/memories/memory-1', version: '3', keyed: true }]
    expect(server.deletes).toEqual(attempted)
    fireEvent.click(retry)
    await screen.findByText('概览：' + authored)
    expect(server.deletes).toEqual(attempted)
  })

  it('does not ask for another save if the independent read fails after a confirmed save', async () => {
    const original = '原记忆'
    const authored = '保存后的真实原文。'
    installMemoryServer({ entries: [record(original)], failRefresh: true })
    setup(false, null, 'en-US')
    await screen.findByText('概览：' + original)
    fireEvent.click(screen.getByRole('button', { name: 'Add memory' }))
    fireEvent.change(screen.getByLabelText('What should the agent remember?'), { target: { value: authored } })
    fireEvent.click(screen.getByRole('button', { name: 'Save memory' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Your change was saved, but the list could not refresh. Refresh records to see the latest version.')
    expect(screen.getByText('Memory saved.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'View memory: ' + authored })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Save memory' })).not.toBeInTheDocument()
  })

  it('keeps the original Chinese business detail and uses bounded English copy for the same rejected input', async () => {
    const serviceDetail = '此范围最多保存 100 条记忆，请删除不再需要的条目。'
    const writes: Request[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request
      if (request.method === 'POST') {
        writes.push(request.clone())
        return json({ error: { code: 'validation_error', message: serviceDetail, trace_id: 'synthetic' } }, 422)
      }
      if (new URL(request.url).pathname.endsWith('/settings')) return json({ task_id: null, version: 0, use_memory: true, learn_memory: true })
      return json({ items: [], limits: { max_entries: 100, max_content_bytes: 2000 } })
    }))
    const view = setup(false, null, 'en-US')
    const add = screen.getByRole('button', { name: 'Add memory' })
    await waitFor(() => expect(add).toBeEnabled())
    fireEvent.click(add)
    const authored = '保持输入原样。'
    fireEvent.change(screen.getByLabelText('What should the agent remember?'), { target: { value: authored } })
    fireEvent.click(screen.getByRole('button', { name: 'Save memory' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The memory could not be saved. Check the text and current limits, then try again.')
    expect(screen.queryByText(serviceDetail)).not.toBeInTheDocument()
    view.rerender(memoryView(false, null, 'zh-CN'))
    expect(screen.getByRole('alert')).toHaveTextContent(serviceDetail)
    expect(screen.getByLabelText('希望 Agent 记住什么？')).toHaveValue(authored)
    expect(writes).toHaveLength(1)
    expect(await writes[0].json()).toMatchObject({ content: authored, task_id: null })
    expect(writes[0].headers.get('Idempotency-Key')).toBeTruthy()
  })

  it('shows a session rejection without replacing the pending input', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request
      if (request.method === 'POST') return json({ detail: 'signed out' }, 401)
      if (new URL(request.url).pathname.endsWith('/settings')) return json({ task_id: null, version: 0, use_memory: true, learn_memory: true })
      return json({ items: [], limits: { max_entries: 100, max_content_bytes: 2000 } })
    }))
    setup(false, null, 'en-US')
    const add = screen.getByRole('button', { name: 'Add memory' })
    await waitFor(() => expect(add).toBeEnabled())
    fireEvent.click(add)
    const input = screen.getByLabelText('What should the agent remember?')
    fireEvent.change(input, { target: { value: '仍保留当前原稿。' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save memory' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Your session expired. Sign in again to continue.')
    expect(input).toHaveValue('仍保留当前原稿。')
  })
  it('opens with a readable overview and reveals individual records on request', () => {
    setup()
    expect(screen.getByRole('region', { name: '记忆概览' })).toHaveTextContent('知识生产')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /查看记忆明细/ }))
    expect(screen.getByRole('table', { name: '个人记忆列表' })).toBeVisible()
  })
  it('previews creation, editing, history and deletion without network writes', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher); setup()
    expect(screen.getByText('5 条记忆')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '添加记忆' }))
    fireEvent.change(screen.getByLabelText('希望 Agent 记住什么？'), { target: { value: '核验原文。' } })
    fireEvent.click(screen.getByRole('button', { name: '保存记忆' }))
    expect(await screen.findByText('6 条记忆')).toBeVisible()
    let card = screen.getByRole('complementary', { name: '记忆详情' })
    fireEvent.click(within(card).getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '保留反例。' } })
    fireEvent.click(screen.getByRole('button', { name: '保存记忆' }))
    card = screen.getByRole('complementary', { name: '记忆详情' })
    fireEvent.click(within(card).getByRole('button', { name: /修改历史/ }))
    expect(within(card).getByText('核验原文。')).toBeVisible()
    fireEvent.click(within(card).getByRole('button', { name: '删除' }))
    let confirmation = await screen.findByRole('alertdialog', { name: '确认删除记忆' })
    expect(confirmation).toHaveAccessibleDescription('删除这条示例记忆？刷新预览可以恢复。')
    fireEvent.click(within(confirmation).getByRole('button', { name: '取消' }))
    expect(card).toBeVisible()
    fireEvent.click(within(card).getByRole('button', { name: '删除' }))
    confirmation = await screen.findByRole('alertdialog', { name: '确认删除记忆' })
    fireEvent.click(within(confirmation).getByRole('button', { name: '确认删除' }))
    expect(await screen.findByText('5 条记忆')).toBeVisible()
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('separates project memory use from learning and exposes source quotes', () => {
    setup(true, 'project-1')
    expect(screen.getByText('4 条记忆')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '记忆设置' }))
    fireEvent.click(screen.getByRole('switch', { name: '使用项目记忆' }))
    expect(screen.getByRole('switch', { name: '使用项目记忆' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('switch', { name: '从对话中学习' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('button', { name: /查看记忆明细/ }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '沉默' } })
    expect(screen.getAllByRole('button', { name: /^查看记忆/ })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /^查看记忆/ }))
    expect(screen.getByText('这里的沉默可能是在想怎么表达，也可能是不同意，先把前后文留下。')).toBeVisible()
  })
  it('sends scope and version to the API and preserves an edit on conflict', async () => {
    const record = { memory_id: 'memory-1', task_id: 'project-1', key: 'method', content: '核验原文。', origin: 'manual', version: 3, created_at: '2026-09-05T00:00:00Z', updated_at: '2026-09-05T00:00:00Z', source_quote: null, source_conversation_id: null, source_message_id: null }
    const requests: Request[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init); requests.push(req.clone())
      if (new URL(req.url).pathname.endsWith('/overview')) return json({ summary: '你希望核验原文。', memory_count: 1, scope_version: 0 })
      if (req.method === 'PATCH') return json({ detail: 'conflict' }, 409)
      if (new URL(req.url).pathname.endsWith('/settings')) return json({ task_id: 'project-1', version: 0, use_memory: true, learn_memory: true })
      return json({ items: [record], limits: { max_entries: 100, max_content_bytes: 2000 } })
    }))
    setup(false, 'project-1')
    expect(await screen.findByText('你希望核验原文。')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: /查看记忆明细/ }))
    fireEvent.click(await screen.findByRole('button', { name: '查看记忆：核验原文。' }))
    const card = screen.getByRole('complementary', { name: '记忆详情' })
    fireEvent.click(within(card).getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '保留反例。' } })
    fireEvent.click(screen.getByRole('button', { name: '保存记忆' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('已在别处更新')
    expect(screen.getByRole('textbox')).toHaveValue('保留反例。')
    expect(requests.filter(req => req.method === 'GET').every(req => new URL(req.url).searchParams.get('task_id') === 'project-1')).toBe(true)
    const patch = requests.find(req => req.method === 'PATCH')!
    expect(await patch.json()).toEqual({ content: '保留反例。', expected_version: 3 })
    expect(patch.headers.get('Idempotency-Key')).toBeTruthy()
  })

  it('counts UTF-8 bytes and prevents oversized Chinese memory in preview', async () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: '添加记忆' }))
    const input = screen.getByLabelText('希望 Agent 记住什么？')
    fireEvent.change(input, { target: { value: `${'中'.repeat(666)}ab` } })
    expect(screen.getByText(/2000 \/ 2000 字节/)).toBeVisible()
    expect(screen.getByRole('button', { name: '保存记忆' })).toBeEnabled()
    fireEvent.change(input, { target: { value: '中'.repeat(667) } })
    expect(screen.getByText(/2001 \/ 2000 字节/)).toBeVisible()
    expect(screen.getByRole('button', { name: '保存记忆' })).toBeDisabled()
  })

  it('respects server entry capacity while allowing edits at capacity', async () => {
    installMemoryServer({ entries: [record('原记忆')], maxEntries: 1 })
    setup(false)
    await screen.findByText('概览：原记忆')
    expect(screen.getByRole('button', { name: '添加记忆' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /查看记忆明细/ }))
    fireEvent.click(screen.getByRole('button', { name: '查看记忆：原记忆' }))
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '已修改' } })
    expect(screen.getByRole('button', { name: '保存记忆' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '保存记忆' }))
    expect(await screen.findByText('概览：已修改')).toBeVisible()
    expect(screen.getByRole('button', { name: '添加记忆' })).toBeDisabled()
  })

  it('keeps the overview when either setting changes without another overview request', async () => {
    const server = installMemoryServer({ entries: [record('原记忆')] })
    setup(false)
    await screen.findByText('概览：原记忆')
    fireEvent.click(screen.getByRole('button', { name: '记忆设置' }))
    fireEvent.click(screen.getByRole('switch', { name: '使用个人记忆' }))
    await waitFor(() => expect(screen.getByRole('switch', { name: '使用个人记忆' })).toHaveAttribute('aria-checked', 'false'))
    expect(screen.getByText('概览：原记忆')).toBeVisible()
    fireEvent.click(screen.getByRole('switch', { name: '从对话中学习' }))
    await waitFor(() => expect(screen.getByRole('switch', { name: '从对话中学习' })).toHaveAttribute('aria-checked', 'false'))
    expect(screen.getByText('概览：原记忆')).toBeVisible()
    expect(server.overviewVersions).toEqual([3])
  })

  it('uses a fresh server scope version after saving alongside background changes', async () => {
    const server = installMemoryServer({ entries: [record('原记忆')], nextWriteVersion: 37 })
    setup(false)
    await screen.findByText('概览：原记忆')
    fireEvent.click(screen.getByRole('button', { name: '添加记忆' }))
    fireEvent.change(screen.getByLabelText('希望 Agent 记住什么？'), { target: { value: '新增记忆' } })
    fireEvent.click(screen.getByRole('button', { name: '保存记忆' }))
    expect(await screen.findByText('概览：原记忆、新增记忆')).toBeVisible()
    expect(server.overviewVersions).toEqual([3, 37])
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    const confirmation = await screen.findByRole('alertdialog', { name: '确认删除记忆' })
    fireEvent.click(within(confirmation).getByRole('button', { name: '确认删除' }))
    expect(await screen.findByText('概览：原记忆')).toBeVisible()
    await waitFor(() => expect(screen.getByRole('button', { name: '收起记忆明细' })).toHaveFocus())
    expect(server.overviewVersions).toEqual([3, 37, 38])
    expect(server.deletes).toEqual([{ path: '/api/memories/memory-new', version: '2', keyed: true }])
  })

  it('returns focus without deleting on Escape and protects the versioned confirmation while pending', async () => {
    let resolveDelete!: (response: Response) => void
    const pending = new Promise<Response>(resolve => { resolveDelete = resolve })
    const server = installMemoryServer({ entries: [{ ...record('原记忆'), version: 3 }], deleteResponse: () => pending })
    setup(false)
    await screen.findByText('概览：原记忆')
    fireEvent.click(screen.getByRole('button', { name: '查看记忆明细' }))
    fireEvent.click(screen.getByRole('button', { name: '查看记忆：原记忆' }))
    const detail = screen.getByRole('complementary', { name: '记忆详情' })
    const trigger = within(detail).getByRole('button', { name: '删除' })
    trigger.focus()
    fireEvent.click(trigger)
    let confirmation = await screen.findByRole('alertdialog', { name: '确认删除记忆' })
    const cancel = within(confirmation).getByRole('button', { name: '取消' })
    await waitFor(() => expect(cancel).toHaveFocus())
    expect(confirmation).toHaveAccessibleDescription('删除这条记忆及其修改历史？原始对话仍保留。')
    fireEvent.keyDown(cancel, { key: 'Escape' })
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(confirmation).not.toBeInTheDocument()
    expect(server.deletes).toEqual([])

    fireEvent.click(trigger)
    confirmation = await screen.findByRole('alertdialog', { name: '确认删除记忆' })
    const accept = within(confirmation).getByRole('button', { name: '确认删除' })
    act(() => {
      fireEvent.click(accept)
      fireEvent.click(accept)
      fireEvent.click(within(confirmation).getByRole('button', { name: '取消' }))
      fireEvent.keyDown(accept, { key: 'Escape' })
    })
    expect(confirmation).toHaveAttribute('aria-busy', 'true')
    expect(accept).toHaveAttribute('aria-disabled', 'true')
    await waitFor(() => expect(server.deletes).toEqual([{ path: '/api/memories/memory-1', version: '3', keyed: true }]))
    await act(async () => { resolveDelete(json({ error: { message: 'conflict' } }, 409)) })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('这条记录已在别处更新，请刷新后再试。')
    await waitFor(() => expect(within(alert).getByRole('button', { name: '刷新记录' })).toHaveFocus())
    expect(confirmation).not.toBeInTheDocument()
    expect(detail).toBeVisible()
    expect(server.deletes).toHaveLength(1)
  })

  it('does not restore an old overview when its response arrives after a save', async () => {
    let resolveOld!: (response: Response) => void
    const oldResponse = new Promise<Response>(resolve => { resolveOld = resolve })
    const server = installMemoryServer({ entries: [record('原记忆')], overview: version => version === 3 ? oldResponse : undefined })
    setup(false)
    await waitFor(() => expect(server.overviewVersions).toEqual([3]))
    fireEvent.click(screen.getByRole('button', { name: '添加记忆' }))
    fireEvent.change(screen.getByLabelText('希望 Agent 记住什么？'), { target: { value: '新增记忆' } })
    fireEvent.click(screen.getByRole('button', { name: '保存记忆' }))
    await screen.findByText('概览：原记忆、新增记忆')
    await act(async () => { resolveOld(json({ summary: '过期概览', scope_version: 3, memory_count: 1 })); await oldResponse })
    expect(screen.queryByText('过期概览')).not.toBeInTheDocument()
    expect(screen.getByText('概览：原记忆、新增记忆')).toBeVisible()
  })

  it('keeps the successful write visible and clears stale overview when refresh fails', async () => {
    installMemoryServer({ entries: [record('原记忆')], failRefresh: true })
    const staleSummaryAfterSave: boolean[] = []
    render(<Profiler id="memory" onRender={() => {
      if (screen.queryByText('记忆已保存。')) staleSummaryAfterSave.push(Boolean(screen.queryByText('概览：原记忆')))
    }}><MemoryRouter><ResearchMemoryPanel taskId={null} /></MemoryRouter></Profiler>)
    await screen.findByText('概览：原记忆')
    fireEvent.click(screen.getByRole('button', { name: '添加记忆' }))
    fireEvent.change(screen.getByLabelText('希望 Agent 记住什么？'), { target: { value: '新增记忆' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存记忆' })) })
    await screen.findByRole('alert')
    expect(staleSummaryAfterSave).not.toContain(true)
    expect(screen.queryByText('概览：原记忆')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看记忆：新增记忆' })).toBeVisible()
    expect(screen.queryByRole('button', { name: '保存记忆' })).not.toBeInTheDocument()
  })
})

function record(content: string) {
  return { memory_id: 'memory-1', task_id: null, key: 'note.1', content, origin: 'manual' as const, version: 1, created_at: '2026-09-05T00:00:00Z', updated_at: '2026-09-05T00:00:00Z', source_quote: null, source_conversation_id: null, source_message_id: null }
}
function installMemoryServer({ entries, maxEntries = 100, nextWriteVersion = 4, overview, failRefresh = false, deleteResponse }: {
  entries: ReturnType<typeof record>[]; maxEntries?: number; nextWriteVersion?: number;
  overview?: (version: number) => Promise<Response> | undefined; failRefresh?: boolean
  deleteResponse?: () => Promise<Response>
}) {
  let version = 3
  let settings = { task_id: null, version, use_memory: true, learn_memory: true }
  const overviewVersions: number[] = []
  const deletes: { path: string; version: string | null; keyed: boolean }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init)
    const path = new URL(req.url).pathname
    if (path.endsWith('/overview')) {
      const body = await req.json() as { expected_version: number }
      overviewVersions.push(body.expected_version)
      return overview?.(body.expected_version) ?? json({ summary: `概览：${entries.map(item => item.content).join('、')}`, scope_version: version, memory_count: entries.length })
    }
    if (path.endsWith('/settings')) {
      if (req.method === 'PATCH') settings = { ...settings, ...await req.json(), version: ++version }
      return json({ ...settings, version })
    }
    if (req.method === 'POST' || req.method === 'PATCH') {
      const body = await req.json() as { content: string }
      version = nextWriteVersion
      const updated = { ...record(body.content), memory_id: req.method === 'POST' ? 'memory-new' : 'memory-1', version: 2 }
      entries = [...entries.filter(item => item.memory_id !== updated.memory_id), updated]
      return json(updated, req.method === 'POST' ? 201 : 200)
    }
    if (req.method === 'DELETE') {
      deletes.push({ path, version: new URL(req.url).searchParams.get('expected_version'), keyed: req.headers.has('Idempotency-Key') })
      const response = await (deleteResponse?.() ?? new Response(null, { status: 204 }))
      if (response.ok) { entries = entries.filter(item => !path.endsWith(item.memory_id)); version++ }
      return response
    }
    if (failRefresh && version !== 3) return json({ detail: 'unavailable' }, 503)
    return json({ items: entries, limits: { max_entries: maxEntries, max_content_bytes: 2000 } })
  }))
  return { overviewVersions, deletes }
}

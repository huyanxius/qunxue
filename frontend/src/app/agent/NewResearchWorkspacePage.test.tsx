import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountProvider, useAccount } from '../../modules/account'
import { parseMultipartRequest } from '../../test/multipart'

import { NewResearchWorkspacePage } from './NewResearchWorkspacePage'

const cytoscapeMock = vi.hoisted(() => vi.fn(() => ({
  add: vi.fn(),
  destroy: vi.fn(),
  elements: vi.fn(() => ({ remove: vi.fn() })),
  fit: vi.fn(),
  layout: vi.fn(() => ({ run: vi.fn() })),
  on: vi.fn(),
})))

vi.mock('cytoscape', () => ({ default: cytoscapeMock }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
  window.localStorage.clear()
  cytoscapeMock.mockClear()
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function conversationFixture(prompt = '为什么同一社区里的互助正在减少？', answer = '可以从信任、资源压力与互动机会三个层面分析。'): import('../../modules/research-agent').AgentConversation {
  return {
    conversation_id: 'conversation-research-new',
    title: prompt,
    created_at: '2026-08-19T00:00:00Z',
    updated_at: '2026-08-19T00:00:01Z',
    turn_count: 1,
    turns: [{
      turn_id: 'turn-research-new',
      user: {
        message_id: 'message-user',
        role: 'user' as const,
        content: prompt,
        citations: [],
        sequence: 1,
        created_at: '2026-08-19T00:00:00Z',
      },
      assistant: {
        message_id: 'message-assistant',
        role: 'assistant' as const,
        content: answer,
        citations: [],
        sequence: 2,
        created_at: '2026-08-19T00:00:01Z',
      },
      tool_traces: [],
      knowledge_release_id: null,
    }],
  }
}

function researchStartJourneyFixture(overrides: Record<string, unknown> = {}) {
  return {
    conversation_id: 'conversation-research-new',
    status: 'proposal_pending',
    task_id: null,
    proposal: {
      proposal_id: 'proposal-research-new',
      conversation_id: 'conversation-research-new',
      source_run_id: 'run-research-new',
      source_turn_id: 'turn-research-new',
      knowledge_release_id: 'release-formal-1',
      phenomenon: '同一社区里的互助正在减少',
      research_intent: '理解互助衰退背后的社会机制',
      context: '大城市老旧小区的日常生活',
      version: 1,
      status: 'pending_confirmation',
      requires_user_confirmation: true,
      confirmed_task_id: null,
      created_at: '2026-08-19T00:00:01Z',
      confirmed_at: null,
    },
    navigation: null,
    ...overrides,
  }
}

function researchStartNavigationFixture(overrides: Record<string, unknown> = {}) {
  return {
    task_id: 'task-created-once',
    entry_type: 'direct_input',
    status: 'in_progress',
    current_stage: 'theory_matching',
    stage_label: '理论匹配',
    next_action_label: '开始理论匹配',
    version: 1,
    allowed_actions: ['start_matching'],
    seed_theory_id: null,
    seed_theory_name: null,
    phenomenon_summary: {
      phenomenon_query_id: 'phenomenon-query-1',
      version: 1,
      phenomenon: '同一社区里的互助正在减少',
      research_intent: '理解互助衰退背后的社会机制',
    },
    adopted_theory_count: 0,
    current_phenomenon_candidate_id: 'phenomenon-candidate-1',
    current_material_intake_run_id: null,
    current_match_run_id: null,
    current_theory_plan_id: null,
    current_framework_id: null,
    resume_path: '/server-owned-next',
    blocker: null,
    retry: null,
    knowledge_release_id: 'release-formal-1',
    conversation_id: 'conversation-research-new',
    source_turn_id: 'turn-research-new',
    source_run_id: 'run-research-new',
    created_at: '2026-08-19T00:00:01Z',
    updated_at: '2026-08-19T00:00:02Z',
    ...overrides,
  }
}

function streamResponse(conversation: ReturnType<typeof conversationFixture>, runtimeMode: 'mock' | 'base' | 'sft' = 'mock') {
  const events = [
    ['turn_started', { conversation_id: conversation.conversation_id, run_id: 'run-1', replayed: false, runtime_mode: runtimeMode }],
    ['agent_status', { status: 'answering' }],
    ['assistant_delta', { delta: conversation.turns[0].assistant.content }],
    ['turn_completed', { conversation, knowledge_release_id: 'release-a' }],
  ]
    .map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}`)
    .join('\n\n')
  return new Response(`${events}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
}

function streamWithToolTrace(
  conversation: ReturnType<typeof conversationFixture>,
  detail = '找到 1 条知识条目',
) {
  const events = [
    ['turn_started', { conversation_id: conversation.conversation_id, run_id: 'run-tool', replayed: false, runtime_mode: 'mock' }],
    ['agent_status', { status: 'thinking' }],
    ['tool_started', { tool: 'search_knowledge', call_id: 'tool-search', input: { query: '社区互助' } }],
    ['tool_finished', { tool: 'search_knowledge', call_id: 'tool-search', output: { items: [{ title: '社会资本与互助', knowledge_id: 'D1:C001' }] }, detail }],
    ['assistant_delta', { delta: conversation.turns[0].assistant.content }],
    ['turn_completed', { conversation, knowledge_release_id: 'release-a' }],
  ]
    .map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}`)
    .join('\n\n')
  return new Response(`${events}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
}

function pausableStream() {
  const encoder = new TextEncoder()
  const cancel = vi.fn()
  let close = () => undefined
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode([
        'event: turn_started\ndata: {"conversation_id":"conversation-research-new","run_id":"run-stop","replayed":false,"runtime_mode":"mock"}',
        'event: agent_status\ndata: {"status":"thinking"}',
        'event: tool_started\ndata: {"tool":"search_knowledge","call_id":"stop-tool","input":{"query":"青年孤独"}}',
        '',
      ].join('\n\n')))
      close = () => controller.close()
    },
    cancel,
  }), { headers: { 'Content-Type': 'text/event-stream' } })
  return { cancel, close: () => { if (!cancel.mock.calls.length) close() }, response }
}

function renderPage(path = '/research/new', strict = false, userId = 'user-a', withAccountFixture = false) {
  function LocationProbe() {
    const location = useLocation()
    return <output aria-label="当前测试路径">{location.pathname}{location.search}</output>
  }
  function SessionReady({ children }: { children: ReactNode }) {
    return useAccount().sessionState.status === 'authenticated' ? children : null
  }
  const router = <MemoryRouter initialEntries={[path]}><NewResearchWorkspacePage userId={userId} /><LocationProbe /></MemoryRouter>
  const page = withAccountFixture
    ? <QueryClientProvider client={new QueryClient()}><AccountProvider><SessionReady>{router}</SessionReady></AccountProvider></QueryClientProvider>
    : router
  return render(strict ? <StrictMode>{page}</StrictMode> : page)
}

describe('NewResearchWorkspacePage', () => {
  it('keeps the draft when switching between mobile Agent and map panes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [] })))
    renderPage()
    const input = await screen.findByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(input, { target: { value: '需要保留的研究问题' } })
    const tabs = screen.getByRole('navigation', { name: '研究工作区视图' })
    fireEvent.click(within(tabs).getByRole('button', { name: '研究地图' }))
    expect(within(tabs).getByRole('button', { name: '研究地图' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(tabs).getByRole('button', { name: /^Agent$/ }))
    expect(input).toHaveValue('需要保留的研究问题')
  })

  it('keeps the research entry actions inside the empty-map hierarchy', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [] })))

    renderPage()

    const mapNote = await screen.findByLabelText('画布说明')
    const entryActions = within(mapNote).getByRole('group', { name: '研究起点' })
    expect(within(mapNote).queryByText('问题、理论、主张与证据，将随着研究推进逐步出现。')).not.toBeInTheDocument()
    expect(within(entryActions).getByText('直接提问，或先放入一批材料')).toBeVisible()
    expect(within(entryActions).getByRole('button', { name: '从材料开始研究' })).toBeVisible()
    expect(within(entryActions).getByLabelText('从材料开始研究')).toBeInTheDocument()
    expect(within(entryActions).getByRole('link', { name: '接入已有研究' })).toBeVisible()
  })

  it('creates no empty task on open and keeps first materials on one draft task', async () => {
    const taskId = 'material-first-task'
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const url = new URL(request.url)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      if (url.pathname === '/api/research-tasks' && request.method === 'POST') {
        return json({
          task_id: taskId,
          entry_type: 'material_input',
          entry_mode: 'from_scratch',
          lifecycle_status: 'draft',
          project_title: '社区访谈.txt',
          project_stage: null,
          method_orientation: null,
          last_central_tool: 'materials',
          status: 'draft',
          version: 1,
          allowed_actions: ['submit_phenomenon'],
          seed_theory_id: null,
          seed_theory_name: null,
          created_at: '2026-08-31T00:00:00Z',
          updated_at: '2026-08-31T00:00:00Z',
        }, 201)
      }
      if (url.pathname === `/api/research-tasks/${taskId}/materials` && request.method === 'POST') {
        const form = await parseMultipartRequest(request)
        const file = form.get('file') as File
        return json({
          material_id: `material-${file.name}`,
          task_id: taskId,
          filename: file.name,
          media_type: file.type || 'text/plain',
          material_kind: 'other',
          size_bytes: file.size,
          status: 'ready',
          version: 1,
          parse_version: 1,
          segment_count: 1,
          created_at: '2026-08-31T00:00:00Z',
          updated_at: '2026-08-31T00:00:00Z',
        }, 201)
      }
      return json({}, 404)
    })
    vi.stubGlobal('fetch', fetch)
    renderPage()

    await screen.findByRole('region', { name: 'Agent 对话记录' })
    expect(fetch.mock.calls.some(([input, init]) => {
      const request = input instanceof Request ? input : new Request(input, init)
      return new URL(request.url).pathname === '/api/research-tasks' && request.method === 'POST'
    })).toBe(false)

    const files = [
      new File(['第一份访谈'], '社区访谈.txt', { type: 'text/plain' }),
      new File(['第二份访谈'], '补充访谈.md', { type: 'text/markdown' }),
    ]
    fireEvent.change(screen.getByLabelText('从材料开始研究'), { target: { files } })

    await waitFor(() => expect(screen.getByLabelText('当前测试路径')).toHaveTextContent(
      `/research/new?task_id=${taskId}`,
    ))
    expect(screen.getByRole('status', { name: '材料来源' })).toHaveTextContent('社区访谈.txt')
    expect(screen.getByRole('status', { name: '材料来源' })).toHaveTextContent('另 1 份')
    const uploadRequests = fetch.mock.calls.filter(([input, init]) => {
      const request = input instanceof Request ? input : new Request(input, init)
      return new URL(request.url).pathname.endsWith('/materials')
    })
    expect(uploadRequests).toHaveLength(2)
    await waitFor(() => expect(screen.getByRole('status', { name: '材料来源' })).toHaveTextContent('已添加'))
    fireEvent.click(within(screen.getByRole('navigation', { name: '桌面主导航' })).getByRole('link', { name: '新建研究' }))
    fireEvent.change(await screen.findByLabelText('从材料开始研究'), {
      target: { files: [new File(['另一项研究'], '另一项研究.txt', { type: 'text/plain' })] },
    })
    await waitFor(() => {
      const creationRequests = fetch.mock.calls.map(([input, init]) => input instanceof Request ? input : new Request(input, init))
        .filter((request) => new URL(request.url).pathname === '/api/research-tasks' && request.method === 'POST')
      expect(creationRequests).toHaveLength(2)
      expect(new Set(creationRequests.map((request) => request.headers.get('Idempotency-Key'))).size).toBe(2)
    })
  })

  it.each(['known rejection', 'committed response lost', 'uncaptured session'])('fences recovery after %s', async (failure) => {
    const taskId = 'intake-retry-task'
    const noCapturedSession = failure === 'uncaptured session'
    const sessionReads: string[] = []
    const createKeys: string[] = []
    const uploadCalls: { key: string; text: string }[] = []
    const stored = new Map<string, string>()
    let releaseRetry: (() => void) | undefined
    let retryArrived = false
    let failNext = true
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/api/session' && request.method === 'GET') {
        sessionReads.push(request.cache)
        return json({ session_id: 'live-local-user-a', user: { user_id: 'user-a', email: 'fixture@example.com', display_name: null }, expires_at: '2027-01-01T00:00:00Z' })
      }
      if (request.method === 'POST' && path === '/api/research-tasks') {
        createKeys.push(request.headers.get('Idempotency-Key')!)
        return json({ task_id: taskId, entry_type: 'material_input', entry_mode: 'from_scratch', status: 'draft', version: 1, allowed_actions: [], created_at: '2026-08-31T00:00:00Z', updated_at: '2026-08-31T00:00:00Z' }, 201)
      }
      if (request.method === 'POST' && path === `/api/research-tasks/${taskId}/materials`) {
        const file = (await parseMultipartRequest(request)).get('file') as File
        const text = await file.text()
        const key = request.headers.get('Idempotency-Key')!
        uploadCalls.push({ key, text })
        if (text === 'second' && failNext) {
          failNext = false
          if (failure === 'committed response lost') stored.set(key, 'original-second')
          return json({ error: { code: 'fixture_unavailable', message: '原始失败消息' } }, 503)
        }
        if (text === 'second') {
          retryArrived = true
          await new Promise<void>(resolve => { releaseRetry = resolve })
        }
        if (!stored.has(key)) stored.set(key, text)
        return json({ material_id: stored.get(key), task_id: taskId, filename: file.name, media_type: 'text/plain', material_kind: 'other', size_bytes: file.size, status: 'ready', version: 1, parse_version: 1, segment_count: 1, created_at: '2026-08-31T00:00:00Z', updated_at: '2026-08-31T00:00:00Z' }, 201)
      }
      return json({ items: [] })
    })
    vi.stubGlobal('fetch', fetch)
    renderPage('/research/new', false, 'user-a', !noCapturedSession)
    const input = await screen.findByLabelText('从材料开始研究')
    fireEvent.change(input, { target: { files: [
      new File(['first'], 'same.txt', { type: 'text/plain' }),
      new File(['second'], 'same.txt', { type: 'text/plain' }),
    ] } })

    const error = await screen.findByRole('alert', { name: '' })
    expect(error).toHaveTextContent('原始失败消息')
    await waitFor(() => expect(screen.getByLabelText('当前测试路径')).toHaveTextContent(`/research/new?task_id=${taskId}`))
    expect(screen.queryByLabelText('从材料开始研究')).not.toBeInTheDocument()
    const retry = screen.getByRole('button', { name: '重试导入材料' })
    expect(sessionReads).toEqual(noCapturedSession ? [] : ['default'])
    fireEvent.click(retry)
    if (noCapturedSession) {
      expect(await screen.findByText('登录会话已变更，请在当前账户中重新选择材料。')).toBeVisible()
      expect(screen.queryByRole('status', { name: '材料来源' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: '重试导入材料' })).not.toBeInTheDocument()
      expect(createKeys).toHaveLength(1)
      expect(uploadCalls.map(call => call.text)).toEqual(['first', 'second'])
      expect(sessionReads).toEqual([])
      return
    }
    await waitFor(() => expect(retryArrived).toBe(true))
    expect(retry).toBeDisabled()
    fireEvent.click(retry)
    releaseRetry?.()
    await waitFor(() => expect(screen.getByRole('status', { name: '材料来源' })).toHaveTextContent('已添加'))
    expect(screen.queryByRole('button', { name: '重试导入材料' })).not.toBeInTheDocument()
    expect(createKeys).toHaveLength(1)
    expect(uploadCalls.map(call => call.text)).toEqual(['first', 'second', 'second'])
    expect(uploadCalls[0].key).not.toBe(uploadCalls[1].key)
    expect(uploadCalls[1].key).toBe(uploadCalls[2].key)
    expect(stored.size).toBe(2)
    if (failure === 'committed response lost') expect(stored.get(uploadCalls[1].key)).toBe('original-second')
    expect(sessionReads).toEqual(['default', 'no-store'])
  })

  it('does not start a later file or reveal an old error after leaving the active intake route', async () => {
    const taskId = 'intake-abandoned-task'
    const postedNames: string[] = []
    let pending: Request | undefined
    let finish: ((response: Response) => void) | undefined
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const path = new URL(request.url).pathname
      if (request.method === 'POST' && path === '/api/research-tasks') {
        return json({ task_id: taskId, entry_type: 'material_input', entry_mode: 'from_scratch', status: 'draft', version: 1, allowed_actions: [], created_at: '2026-08-31T00:00:00Z', updated_at: '2026-08-31T00:00:00Z' }, 201)
      }
      if (request.method === 'POST' && path === `/api/research-tasks/${taskId}/materials`) {
        const file = (await parseMultipartRequest(request)).get('file') as File
        postedNames.push(file.name)
        pending = request
        return new Promise<Response>(resolve => { finish = resolve })
      }
      return json({ items: [] })
    }))
    renderPage()
    fireEvent.change(await screen.findByLabelText('从材料开始研究'), { target: { files: [
      new File(['first'], 'a.txt', { type: 'text/plain' }),
      new File(['second'], 'b.txt', { type: 'text/plain' }),
    ] } })
    await waitFor(() => expect(pending).toBeDefined())
    await waitFor(() => expect(screen.getByLabelText('当前测试路径')).toHaveTextContent(`/research/new?task_id=${taskId}`))
    const nav = screen.getByRole('navigation', { name: '桌面主导航' })
    fireEvent.click(within(nav).getByRole('link', { name: '新建研究' }))
    await screen.findByLabelText('从材料开始研究')
    expect(pending?.signal.aborted).toBe(true)
    await act(async () => { finish?.(json({ material_id: 'acknowledged-too-late', filename: 'a.txt' }, 201)) })
    await waitFor(() => expect(screen.queryByRole('status', { name: '材料来源' })).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: '重试导入材料' })).not.toBeInTheDocument()
    expect(postedNames).toEqual(['a.txt'])
  })

  it('shows saved Agent conversations in the left rail', async () => {
    const conversation = conversationFixture('青年为什么推迟进入婚姻？')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/conversations') {
        return json({
          items: [{
            conversation_id: conversation.conversation_id,
            title: conversation.title,
            updated_at: conversation.updated_at,
            turn_count: conversation.turn_count,
          }],
        })
      }
      return json({}, 404)
    }))

    renderPage()

    const history = await screen.findByRole('region', { name: 'Agent 对话记录' })
    expect(history.parentElement).toHaveClass('desktop-rail__secondary')
    expect(within(history).getByRole('button', { name: /青年为什么推迟进入婚姻/ })).toBeVisible()
  })

  it('restores the pending research proposal beside its persisted conversation', async () => {
    const conversation = conversationFixture()
    const journey = researchStartJourneyFixture()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname.endsWith('/journey')) return json(journey)
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))

    renderPage(`/research/new?conversation_id=${conversation.conversation_id}`)

    const proposal = await screen.findByRole('region', { name: '研究建立确认' })
    expect(within(proposal).getByText(journey.proposal!.phenomenon)).toBeVisible()
    expect(within(proposal).getByText(journey.proposal!.research_intent!)).toBeVisible()
    expect(within(proposal).getByText(journey.proposal!.context!)).toBeVisible()
    expect(within(proposal).getByRole('button', { name: '确认研究起点' })).toBeEnabled()
    expect(within(proposal).getByRole('button', { name: '继续修改' })).toBeEnabled()
  })

  it('keeps confirmation visible when the conversation already owns its draft project', async () => {
    const conversation = conversationFixture()
    const journey = researchStartJourneyFixture({
      task_id: 'draft-task-created-from-first-message',
      navigation: researchStartNavigationFixture({
        task_id: 'draft-task-created-from-first-message',
        status: 'draft',
        current_stage: 'phenomenon_input',
      }),
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname.endsWith('/journey')) return json(journey)
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))

    renderPage(`/research/new?conversation_id=${conversation.conversation_id}`)

    expect(await screen.findByRole('region', { name: '研究建立确认' })).toBeVisible()
    expect(screen.queryByRole('region', { name: '研究已建立' })).not.toBeInTheDocument()
  })

  it('keeps one confirmation transaction across duplicate clicks and an explicit retry', async () => {
    const conversation = conversationFixture()
    const journey = researchStartJourneyFixture()
    const confirmedResearchStart = {
      conversation_id: journey.conversation_id,
      status: 'task_bound' as const,
      task_id: 'task-created-once',
      proposal: {
        ...journey.proposal!,
        status: 'confirmed' as const,
        requires_user_confirmation: false,
        confirmed_task_id: 'task-created-once',
        confirmed_at: '2026-08-19T00:00:02Z',
      },
      navigation: researchStartNavigationFixture(),
    }
    let releaseFirstConfirmation!: (response: Response) => void
    const firstConfirmation = new Promise<Response>((resolve) => { releaseFirstConfirmation = resolve })
    let confirmationAttempts = 0
    const fetch = vi.fn(async (request: Request) => {
      const url = new URL(request.url)
      if (url.pathname.endsWith('/journey')) return json(journey)
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      if (url.pathname.endsWith('/confirm') && request.method === 'POST') {
        confirmationAttempts += 1
        return confirmationAttempts === 1 ? firstConfirmation : json(confirmedResearchStart)
      }
      return json({}, 404)
    })
    vi.stubGlobal('fetch', fetch)
    renderPage(`/research/new?conversation_id=${conversation.conversation_id}`)

    const proposal = await screen.findByRole('region', { name: '研究建立确认' })
    const textbox = screen.getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: '我还想补充一个社区情境' } })
    const confirm = within(proposal).getByRole('button', { name: '确认研究起点' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)

    await waitFor(() => expect(confirmationAttempts).toBe(1))
    expect(confirm).toBeDisabled()
    releaseFirstConfirmation(json({}, 503))

    expect(await within(proposal).findByRole('alert')).toHaveTextContent('你的内容已保留')
    expect(textbox).toHaveValue('我还想补充一个社区情境')
    expect(within(proposal).getByText(journey.proposal!.phenomenon)).toBeVisible()
    expect(within(proposal).getByRole('button', { name: '返回继续修改' })).toBeEnabled()

    fireEvent.click(within(proposal).getByRole('button', { name: '重试建立研究' }))
    expect(await screen.findByRole('region', { name: '研究已建立' })).toBeVisible()
    expect(screen.getByLabelText('当前测试路径')).toHaveTextContent('/research/new')
    fireEvent.click(screen.getByRole('button', { name: '展开文档节点' }))
    expect(await screen.findByText('/server-owned-next')).toBeVisible()

    const confirmationRequests = fetch.mock.calls.map(([request]) => request).filter((request) => {
      const url = new URL(request.url)
      return url.pathname.endsWith('/confirm') && request.method === 'POST'
    })
    expect(confirmationRequests).toHaveLength(2)
    expect(confirmationRequests.map((request) => request.headers.get('Idempotency-Key'))).toEqual([
      'research-start:proposal-research-new',
      'research-start:proposal-research-new',
    ])
    expect(await Promise.all(confirmationRequests.map((request) => request.json()))).toEqual([
      {
        expected_version: 1,
        phenomenon: journey.proposal!.phenomenon,
        research_intent: journey.proposal!.research_intent,
        context: journey.proposal!.context,
      },
      {
        expected_version: 1,
        phenomenon: journey.proposal!.phenomenon,
        research_intent: journey.proposal!.research_intent,
        context: journey.proposal!.context,
      },
    ])
  })

  it('keeps an already bound conversation on the canvas until the user explicitly continues', async () => {
    const conversation = conversationFixture()
    const journey = researchStartJourneyFixture({
      status: 'task_bound',
      task_id: 'task-bound',
      proposal: { ...researchStartJourneyFixture().proposal!, status: 'confirmed' },
      navigation: researchStartNavigationFixture({
        task_id: 'task-bound',
        resume_path: '/resume/from-server',
      }),
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname.endsWith('/journey')) return json(journey)
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))

    renderPage(`/research/new?conversation_id=${conversation.conversation_id}&knowledge_release_id=must-not-drive-routing`)

    expect(await screen.findByRole('region', { name: '研究已建立' })).toBeVisible()
    expect(screen.getByLabelText('当前测试路径')).toHaveTextContent('/research/new')
    expect(screen.queryByRole('region', { name: '研究建立确认' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '展开文档节点' }))
    expect(await screen.findByText('/resume/from-server')).toBeVisible()
  })

  it('opens document nodes when the server resume path points back to the current canvas', async () => {
    const conversation = conversationFixture()
    const journey = researchStartJourneyFixture({
      status: 'task_bound', task_id: 'task-bound',
      proposal: { ...researchStartJourneyFixture().proposal!, status: 'confirmed' },
      navigation: researchStartNavigationFixture({
        task_id: 'task-bound', resume_path: `/research/new?conversation_id=${conversation.conversation_id}`,
      }),
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost')
      if (url.pathname.endsWith('/journey')) return json(journey)
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderPage(`/research/new?conversation_id=${conversation.conversation_id}`)
    fireEvent.click(await screen.findByRole('button', { name: '展开文档节点' }))
    expect(screen.getByLabelText('当前测试路径')).toHaveTextContent('/research/task-bound/workspace/map')
  })

  it('carries the bound Agent conversation into the canonical project workspace', async () => {
    const conversation = conversationFixture()
    const journey = researchStartJourneyFixture({
      status: 'task_bound',
      task_id: 'task-bound',
      proposal: { ...researchStartJourneyFixture().proposal!, status: 'confirmed' },
      navigation: researchStartNavigationFixture({
        task_id: 'task-bound',
        resume_path: '/research/task-bound/phenomenon?section_id=research_question',
      }),
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname.endsWith('/journey')) return json(journey)
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))

    renderPage(`/research/new?conversation_id=${conversation.conversation_id}`)

    fireEvent.click(await screen.findByRole('button', { name: '展开文档节点' }))
    expect(screen.getByLabelText('当前测试路径')).toHaveTextContent(
      '/research/task-bound/workspace/map?section_id=research_question&conversation_id=conversation-research-new',
    )
  })

  it('binds the confirmed research task to the shared Agent panel', async () => {
    const conversation = conversationFixture()
    const journey = researchStartJourneyFixture({
      status: 'task_bound',
      task_id: 'task-bound',
      proposal: { ...researchStartJourneyFixture().proposal!, status: 'confirmed' },
      navigation: researchStartNavigationFixture({ task_id: 'task-bound' }),
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname.endsWith('/journey')) return json(journey)
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))

    renderPage(`/research/new?conversation_id=${conversation.conversation_id}`)

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    await within(workspace).findByRole('region', { name: '研究已建立' })
    fireEvent.click(within(workspace).getByRole('button', { name: '添加研究材料' }))
    expect(within(workspace).getByRole('menuitem', { name: '查看材料库' })).toBeVisible()
  })

  it('loads the proposal persisted by a completed Agent turn', async () => {
    const conversation = conversationFixture()
    const journey = researchStartJourneyFixture()
    const journeyRequests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') return streamResponse(conversation, 'base')
      if (url.pathname.endsWith('/journey')) {
        journeyRequests.push(url.pathname)
        return json(journey)
      }
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderPage()

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const textbox = within(workspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: conversation.title } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)

    const proposal = await within(workspace).findByRole('region', { name: '研究建立确认' })
    expect(within(proposal).getByText(journey.proposal!.phenomenon)).toBeVisible()
    expect(journeyRequests).toEqual([
      `/api/agent/conversations/${conversation.conversation_id}/journey`,
    ])
  })

  it('reconnects a disconnected Agent turn with the original question and idempotency key', async () => {
    const question = '为什么青年在熟人社区里也会感到孤独？'
    const conversation = conversationFixture(question, '可以从关系稳定性与情感劳动继续分析。')
    const turnRequests: RequestInit[] = []
    const randomUUID = vi.fn(() => turnRequests.length ? 'must-not-be-used' : 'turn-stable-key')
    vi.stubGlobal('crypto', { randomUUID })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') {
        turnRequests.push(init ?? {})
        return turnRequests.length === 1
          ? new Response(
              'event: turn_started\ndata: {"conversation_id":"conversation-research-new","run_id":"run-disconnected","replayed":false}\n\n'
                + 'event: assistant_delta\ndata: {"delta":"只有半段"}\n\n',
              { headers: { 'Content-Type': 'text/event-stream' } },
            )
          : streamResponse(conversation, 'base')
      }
      if (url.pathname.endsWith('/journey')) return json(researchStartJourneyFixture({ proposal: null }))
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderPage()

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const textbox = within(workspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: question } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)

    expect(await within(workspace).findByText(conversation.turns[0].assistant.content)).toBeVisible()
    expect(turnRequests).toHaveLength(2)
    expect(turnRequests.map((request) => new Headers(request.headers).get('Idempotency-Key'))).toEqual([
      'turn-stable-key',
      'turn-stable-key',
    ])
    expect(turnRequests.map((request) => JSON.parse(String(request.body)).message)).toEqual([question, question])
    expect(randomUUID).toHaveBeenCalledTimes(1)
  })

  it('recovers an interrupted mobile request with the same idempotency key', async () => {
    const question = '刷新后继续研究社区照护为什么变弱'
    const conversation = conversationFixture(question, '可以继续从照护资源与关系网络分析。')
    const turnRequests: RequestInit[] = []
    const randomUUID = vi.fn(() => 'turn-survives-refresh')
    vi.stubGlobal('crypto', { randomUUID })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') {
        turnRequests.push(init ?? {})
        return turnRequests.length === 1
          ? new Response(
              'event: turn_started\ndata: {"conversation_id":"conversation-research-new","run_id":"run-refresh","replayed":false}\n\n'
                + 'event: assistant_delta\ndata: {"delta":"未完成"}\n\n',
              { headers: { 'Content-Type': 'text/event-stream' } },
            )
          : streamResponse(conversation, 'base')
      }
      if (url.pathname.endsWith('/journey')) return json(researchStartJourneyFixture({ status: 'collecting', proposal: null }))
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))

    renderPage()
    const firstWorkspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const firstTextbox = within(firstWorkspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(firstTextbox, { target: { value: question } })
    fireEvent.submit(firstTextbox.closest('form') as HTMLFormElement)
    expect(await within(firstWorkspace).findByText(conversation.turns[0].assistant.content)).toBeVisible()
    expect(turnRequests.map((request) => new Headers(request.headers).get('Idempotency-Key'))).toEqual([
      'turn-survives-refresh',
      'turn-survives-refresh',
    ])
    expect(randomUUID).toHaveBeenCalledTimes(1)
  })

  it('stabilizes the first run URL and waits for explicit resume after reopening', async () => {
    const question = '切回微信后继续回答这个问题'
    const conversation = conversationFixture(question, '后台生成的回答已经恢复。')
    const first = pausableStream()
    let turnRequests = 0
    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'mobile-resume-key') })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') {
        turnRequests += 1
        return turnRequests === 1 ? first.response : streamResponse(conversation, 'base')
      }
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      if (url.pathname.endsWith('/stop')) return json({ run_id: 'run-stop', status: 'interrupted', cancel_requested: true })
      if (url.pathname.endsWith('/conversation-research-new')) return json({ ...conversation, turns: [], turn_count: 0 })
      if (url.pathname.endsWith('/journey')) return json(researchStartJourneyFixture({ proposal: null }))
      return json({}, 404)
    }))

    const firstPage = renderPage()
    const firstWorkspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const textbox = within(firstWorkspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: question } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)
    await within(firstWorkspace).findByRole('button', { name: '停止生成' })

    await waitFor(() => expect(screen.getByLabelText('当前测试路径')).toHaveTextContent('/research/new?conversation_id=conversation-research-new'))
    firstPage.unmount()
    expect(first.cancel).toHaveBeenCalledTimes(1)
    first.close()
    renderPage('/research/new?conversation_id=conversation-research-new')
    const resume = await screen.findByRole('button', { name: '继续研究' })
    expect(turnRequests).toBe(1)
    fireEvent.click(resume)

    expect(await screen.findByText(conversation.turns[0].assistant.content)).toBeVisible()
    expect(turnRequests).toBe(2)
  })

  it('keeps a timed-out turn visible after leaving and returning', async () => {
    const question = '这轮回答会超时吗？'
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') {
        return new Response(
          'event: turn_started\ndata: {"conversation_id":"conversation-timeout","run_id":"run-timeout","replayed":false}\n\n'
            + 'event: turn_failed\ndata: {"code":"turn_timeout","message":"本轮回答超时，已停止生成。"}\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))

    const firstPage = renderPage()
    const firstWorkspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const textbox = within(firstWorkspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: question } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)
    expect(await within(firstWorkspace).findByRole('alert')).toHaveTextContent('本轮回答超时')
    firstPage.unmount()

    renderPage('/research/new?conversation_id=conversation-timeout')
    const restoredWorkspace = await screen.findByRole('region', { name: '新建研究工作区' })
    expect(await within(restoredWorkspace).findByText('本轮回答超时，已停止生成。')).toBeVisible()
    expect(within(restoredWorkspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })).toHaveValue(question)
  })

  it('keeps an unsent composer draft across refresh in this browser tab', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    const firstPage = renderPage()
    const draft = '我还没有发送的研究背景也不能在刷新时丢失'
    fireEvent.change(await screen.findByRole('textbox', { name: '和 Agent 讨论你的研究' }), {
      target: { value: draft },
    })
    firstPage.unmount()

    renderPage()
    expect(await screen.findByRole('textbox', { name: '和 Agent 讨论你的研究' })).toHaveValue(draft)
  })

  it('does not restore another account\'s research draft in the same tab', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [] })))
    renderPage('/research/new', false, 'user-a')
    const privateDraft = '账号 A 尚未发送的田野笔记'
    fireEvent.change(await screen.findByRole('textbox', { name: '和 Agent 讨论你的研究' }), {
      target: { value: privateDraft },
    })

    cleanup()
    renderPage('/research/new', false, 'user-b')

    expect(await screen.findByRole('textbox', { name: '和 Agent 讨论你的研究' })).toHaveValue('')
  })

  it('keeps the conversation available when journey recovery needs an explicit retry', async () => {
    const conversation = conversationFixture()
    const journey = researchStartJourneyFixture()
    let journeyAttempts = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname.endsWith('/journey')) {
        journeyAttempts += 1
        return journeyAttempts === 1 ? json({}, 503) : json(journey)
      }
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderPage(`/research/new?conversation_id=${conversation.conversation_id}`)

    expect(await screen.findByText(conversation.turns[0].assistant.content)).toBeVisible()
    const recovery = await screen.findByRole('alert', { name: '研究状态恢复失败' })
    expect(recovery).toHaveTextContent('对话已保留')
    expect(within(recovery).getByRole('button', { name: '继续对话' })).toBeEnabled()

    fireEvent.click(within(recovery).getByRole('button', { name: '重试' }))
    const proposal = await screen.findByRole('region', { name: '研究建立确认' })
    expect(within(proposal).getByText(journey.proposal!.phenomenon)).toBeVisible()
    expect(journeyAttempts).toBe(2)
  })

  it('retains the configured mock runtime truth without restoring the removed status strip', async () => {
    const conversation = conversationFixture()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') return streamResponse(conversation, 'mock')
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))

    const workspace = renderPage().container

    const region = within(workspace).getByRole('region', { name: '新建研究工作区' })
    const panel = within(region).getByRole('complementary', { name: '研究 Agent 对话栏' })
    expect(panel).toHaveAttribute('data-runtime-mode', 'unknown')
    expect(within(region).queryByText('运行模式待确认')).not.toBeInTheDocument()
    const textbox = within(region).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: conversation.title } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)

    await waitFor(() => expect(panel).toHaveAttribute('data-runtime-mode', 'mock'))
    expect(within(region).queryByText('预览 Agent')).not.toBeInTheDocument()
    expect(within(region).queryByText('真实 Agent 运行')).not.toBeInTheDocument()
  })

  it('keeps the composer within the server message contract', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    const workspace = renderPage().container
    const region = await within(workspace).findByRole('region', { name: '新建研究工作区' })
    expect(within(region).getByRole('textbox', { name: '和 Agent 讨论你的研究' })).toHaveAttribute('maxlength', '12000')
  })

  it('shows the external base-model runtime reported by the Agent stream', async () => {
    const conversation = conversationFixture('请解释社区互助的变化。')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') return streamResponse(conversation, 'base')
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderPage()

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const textbox = within(workspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: conversation.title } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)

    const panel = within(workspace).getByRole('complementary', { name: '研究 Agent 对话栏' })
    await waitFor(() => expect(panel).toHaveAttribute('data-runtime-mode', 'base'))
    expect(within(workspace).queryByText('基础模型运行')).not.toBeInTheDocument()
    expect(within(workspace).queryByText('预览 Agent')).not.toBeInTheDocument()
  })

  it('marks an uncited answer as a working hypothesis instead of implying sourced evidence', async () => {
    const conversation = conversationFixture(
      '请先不用检索，解释社区互助为什么会减少。',
      '可以先从信任、资源压力与互动机会三个层面提出解释。',
    )
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') return streamResponse(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderPage()

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const textbox = within(workspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: conversation.title } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)

    expect(await within(workspace).findByText(/未调用知识库/)).toBeVisible()
    expect(within(workspace).getByText(/工作假设/)).toBeVisible()
  })

  it('renders a real GFM table in the Agent answer', async () => {
    const conversation = conversationFixture(
      '平台算法如何改变年轻人的职业选择？',
      '| 机制 | 观察线索 |\n| --- | --- |\n| 推荐排序 | 职业可见性变化 |',
    )
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') return streamResponse(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderPage()

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const textbox = within(workspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: conversation.title } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)

    const table = await within(workspace).findByRole('table')
    expect(within(table).getByRole('columnheader', { name: '机制' })).toBeVisible()
    expect(within(table).getByRole('cell', { name: '职业可见性变化' })).toBeVisible()
  })

  it('regenerates by starting a real follow-up Agent turn and exposes no dead feedback controls', async () => {
    const first = conversationFixture('为什么同一社区里的互助正在减少？', '第一版回答。')
    const second = conversationFixture('为什么同一社区里的互助正在减少？', '重新生成后的回答。')
    let turnCalls = 0
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') {
        turnCalls += 1
        return streamResponse(turnCalls === 1 ? first : second)
      }
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    })
    vi.stubGlobal('fetch', fetch)

    const workspace = renderPage().container
    const region = await within(workspace).findByRole('region', { name: '新建研究工作区' })
    const textbox = within(region).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: first.title } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)

    expect(await within(region).findByText('第一版回答。', { exact: true })).toBeVisible()
    expect(within(region).queryByRole('button', { name: '有帮助' })).not.toBeInTheDocument()
    expect(within(region).queryByRole('button', { name: '没帮助' })).not.toBeInTheDocument()

    fireEvent.click(within(region).getByRole('button', { name: '重新生成' }))

    await waitFor(() => expect(turnCalls).toBe(2))
    expect(await within(region).findByText('重新生成后的回答。', { exact: true })).toBeVisible()
  })

  it('does not claim a copy succeeded when the browser clipboard rejects it', async () => {
    const conversation = conversationFixture('复制测试问题', '需要复制的回答。')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') return streamResponse(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    const originalClipboard = navigator.clipboard
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } })
    try {
      const workspace = renderPage().container
      const region = await within(workspace).findByRole('region', { name: '新建研究工作区' })
      const textbox = within(region).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
      fireEvent.change(textbox, { target: { value: conversation.title } })
      fireEvent.submit(textbox.closest('form') as HTMLFormElement)
      fireEvent.click(await within(region).findByRole('button', { name: '复制回答' }))
      const failedCopy = await within(region).findByRole('button', { name: '复制失败' })
      expect(failedCopy).toHaveAttribute('title', '复制失败')
      expect(failedCopy).toHaveTextContent('')
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard })
    }
  })

  it('shows one interruption note and leaves the composer available after stopping', async () => {
    const stream = pausableStream()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') return stream.response
      if (url.pathname.endsWith('/stop')) return new Response(null, { status: 204 })
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderPage()

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const textbox = within(workspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: '怎么理解青年孤独？' } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)
    fireEvent.click(await within(workspace).findByRole('button', { name: '停止生成' }))
    stream.close()

    expect(await within(workspace).findByText('本轮已停止，已保留生成内容和 0 个已完成步骤。')).toBeVisible()
    expect(within(workspace).getAllByText(/已保留生成内容/)).toHaveLength(1)
    expect(within(workspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })).toHaveValue('怎么理解青年孤独？')
    expect(within(workspace).getByRole('button', { name: '继续研究' })).toBeEnabled()
  })

  it('turns a truncated Agent stream into a recoverable error instead of a stuck composer', async () => {
    let attempts = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') {
        attempts += 1
        if (attempts > 1) {
          return new Response(
            'event: turn_failed\ndata: {"code":"agent_unavailable","message":"Agent 暂时无法完成回答。"}\n\n',
            { headers: { 'Content-Type': 'text/event-stream' } },
          )
        }
        return new Response(
          'event: turn_started\ndata: {"conversation_id":"conversation-research-new","run_id":"run-truncated","replayed":false,"runtime_mode":"mock"}\n\n'
            + 'event: assistant_delta\ndata: {"delta":"半段回答"}\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    const workspace = renderPage().container
    const region = await within(workspace).findByRole('region', { name: '新建研究工作区' })
    const textbox = within(region).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: '这个流会被截断吗？' } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)

    expect(await within(region).findByRole('alert')).toHaveTextContent('Agent 暂时无法完成回答')
    expect(within(region).getByRole('textbox', { name: '和 Agent 讨论你的研究' })).toBeEnabled()
  })

  it('opens citation context in Basis before offering the knowledge entry link', async () => {
    const conversation = conversationFixture()
    conversation.turns[0].assistant.citations = [{
      citation_id: 'citation-basis',
      label: '互惠规范',
      kind: 'entry',
      excerpt: '互惠规范描述了持续互动中信任与回报的关系。',
      knowledge_id: 'D1:C001',
    }]
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/conversations') return json({ items: [{ conversation_id: conversation.conversation_id, title: conversation.title, updated_at: conversation.updated_at, turn_count: 1 }] })
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      return json({}, 404)
    }))
    renderPage(`/research/new?conversation_id=${conversation.conversation_id}&knowledge_release_id=release-a`)

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    fireEvent.click(await within(workspace).findByRole('button', { name: /查看证据：互惠规范/ }))
    const sources = await screen.findByRole('group', { name: '知识库' })
    fireEvent.click(within(sources).getByRole('button', { name: /互惠规范/ }))

    const basis = await screen.findByRole('region', { name: '依据' })
    expect(basis).toHaveTextContent('互惠规范描述了持续互动中信任与回报的关系。')
    expect(within(basis).getByRole('link', { name: /打开知识条目/ })).toHaveAttribute(
      'href',
      '/knowledge/D1%3AC001?knowledge_release_id=release-a&return_to=%2Fresearch%2Fnew%3Fconversation_id%3Dconversation-research-new%26knowledge_release_id%3Drelease-a',
    )
  })

  it('presents legacy preview citations as knowledge entries without review state', async () => {
    const conversation = conversationFixture('请检索预览知识。')
    conversation.turns[0].assistant.citations = [{
      citation_id: 'citation-preview',
      label: '社区互助工作笔记',
      kind: 'preview',
      excerpt: '这是一条知识库工作材料。',
      knowledge_id: 'D1:C099',
    }]
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      return json({}, 404)
    }))
    renderPage(`/research/new?conversation_id=${conversation.conversation_id}&knowledge_release_id=release-preview`)

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    fireEvent.click(await within(workspace).findByRole('button', { name: /查看证据：社区互助工作笔记/ }))
    const sources = await screen.findByRole('group', { name: '知识库' })
    expect(sources).toHaveTextContent('知识条目')
    expect(sources).not.toHaveTextContent('未审核')
    fireEvent.click(within(sources).getByRole('button', { name: /社区互助工作笔记/ }))

    const basis = await screen.findByRole('region', { name: '依据' })
    expect(basis).toHaveTextContent('知识条目')
    expect(basis).not.toHaveTextContent('未审核')
    expect(basis).toHaveTextContent('这是一条知识库工作材料。')
  })

  it('withholds a knowledge entry link when the conversation release is unknown', async () => {
    const conversation = conversationFixture()
    conversation.turns[0].assistant.citations = [{
      citation_id: 'citation-without-release',
      label: '互惠规范',
      kind: 'entry',
      excerpt: '互惠规范描述了持续互动中信任与回报的关系。',
      knowledge_id: 'D1:C001',
    }]
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      return json({}, 404)
    }))
    renderPage(`/research/new?conversation_id=${conversation.conversation_id}`)

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    fireEvent.click(await within(workspace).findByRole('button', { name: /查看证据：互惠规范/ }))
    const sources = await screen.findByRole('group', { name: '知识库' })
    fireEvent.click(within(sources).getByRole('button', { name: /互惠规范/ }))

    const basis = await screen.findByRole('region', { name: '依据' })
    expect(within(basis).queryByRole('link', { name: /打开知识条目/ })).not.toBeInTheDocument()
    expect(basis).toHaveTextContent('当前回合的知识版本尚未确认，暂不提供跳转。')
  })

  it('restores a persisted turn release after a research page refresh', async () => {
    const conversation = conversationFixture('请检索知识库解释社区互助。')
    conversation.turns[0].assistant.citations = [{
      citation_id: 'citation-persisted-release',
      label: '社会资本与互助',
      kind: 'entry',
      excerpt: '社会资本与互助的关系。',
      knowledge_id: 'D1:C213',
    }]
    conversation.turns[0].knowledge_release_id = 'release-a'
    let firstRender = true
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns' && firstRender) {
        firstRender = false
        return streamResponse(conversation)
      }
      if (url.pathname === '/api/agent/conversations') {
        return json({ items: [{ conversation_id: conversation.conversation_id, title: conversation.title, updated_at: conversation.updated_at, turn_count: 1 }] })
      }
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      return json({}, 404)
    }))

    const firstPage = renderPage()
    const firstWorkspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const firstTextbox = within(firstWorkspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(firstTextbox, { target: { value: conversation.title } })
    fireEvent.submit(firstTextbox.closest('form') as HTMLFormElement)
    await within(firstWorkspace).findByText(conversation.turns[0].assistant.content, { exact: true })
    firstPage.unmount()
    window.sessionStorage.clear()

    renderPage(`/research/new?conversation_id=${conversation.conversation_id}`)
    const refreshedWorkspace = await screen.findByRole('region', { name: '新建研究工作区' })
    fireEvent.click(await within(refreshedWorkspace).findByRole('button', { name: /查看证据：社会资本与互助/ }))
    const sources = await screen.findByRole('group', { name: '知识库' })
    fireEvent.click(within(sources).getByRole('button', { name: /社会资本与互助/ }))
    const basis = await screen.findByRole('region', { name: '依据' })

    expect(within(basis).getByRole('link', { name: /打开知识条目/ })).toHaveAttribute(
      'href',
      '/knowledge/D1%3AC213?knowledge_release_id=release-a&return_to=%2Fresearch%2Fnew%3Fconversation_id%3Dconversation-research-new%26knowledge_release_id%3Drelease-a',
    )
  })

  it('opens a saved research conversation from the shared history rail', async () => {
    const conversation = conversationFixture()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost')
      if (url.pathname === '/api/agent/conversations') return json({ items: [conversation] })
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      return json({}, 404)
    }))
    renderPage()
    const history = await screen.findByRole('region', { name: 'Agent 对话记录' })
    fireEvent.click(await within(history).findByRole('button', { name: conversation.title }))
    expect(await screen.findByText(conversation.turns[0].assistant.content)).toBeVisible()
    expect(screen.getByLabelText('当前测试路径')).toHaveTextContent(`conversation_id=${conversation.conversation_id}`)
  })

  it('lets the conversation panel be resized by dragging or keyboard and remembers the width', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    const page = renderPage()
    const workspace = await within(page.container).findByRole('region', { name: '新建研究工作区' })
    const columns = workspace.querySelector<HTMLElement>('.new-research__workspace')!
    Object.defineProperty(columns, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ width: 1000, height: 800, top: 0, right: 1000, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}) }),
    })
    const separator = within(workspace).getByRole('separator', { name: '调整对话栏宽度' })
    Object.defineProperty(separator, 'setPointerCapture', { configurable: true, value: vi.fn() })
    Object.defineProperty(separator, 'releasePointerCapture', { configurable: true, value: vi.fn() })

    fireEvent.pointerDown(separator, { pointerId: 1, clientX: 560 })
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 500 })
    fireEvent.pointerUp(separator, { pointerId: 1 })
    expect(separator).toHaveAttribute('aria-valuenow', '500')
    expect(columns.style.getPropertyValue('--new-research-agent-width')).toBe('500px')

    fireEvent.keyDown(separator, { key: 'ArrowRight' })
    expect(separator).toHaveAttribute('aria-valuenow', '476')
    expect(window.localStorage.getItem('qunxue.research.agent-panel-width')).toBe('476')

    fireEvent.mouseDown(separator, { button: 0, clientX: 524 })
    fireEvent.mouseMove(window, { clientX: 460 })
    expect(separator).toHaveAttribute('aria-valuenow', '540')
    fireEvent.mouseUp(window)
    expect(window.localStorage.getItem('qunxue.research.agent-panel-width')).toBe('540')
  })

  it('turns a selected question node into an explicit follow-up prompt', async () => {
    const conversation = conversationFixture('为什么社区互助正在减少？', '可以先从信任与资源压力分析。')
    conversation.research_map = {
      schema_version: 1,
      nodes: [{
        id: 'question-community-help',
        kind: 'question',
        title: '为什么社区互助正在减少？',
        summary: '追问关系结构与资源压力如何共同变化。',
        status: 'developing',
        citation_ids: [],
      }],
      relations: [],
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      if (url.pathname === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
      return json({}, 404)
    }))
    const workspace = renderPage(`/research/new?conversation_id=${conversation.conversation_id}`)
    const region = await within(workspace.container).findByRole('region', { name: '新建研究工作区' })
    const map = within(region).getByRole('region', { name: '研究论证地图' })
    fireEvent.click(within(map).getByRole('button', { name: '打开节点目录' }))
    fireEvent.click(within(map).getByRole('button', { name: /为什么社区互助正在减少/ }))
    fireEvent.click(await within(map).findByRole('button', { name: /让 Agent 继续推进/ }))

    expect(within(region).getByRole('textbox', { name: '和 Agent 讨论你的研究' })).toHaveValue(
      '请继续拆解这个研究问题：为什么社区互助正在减少？',
    )
  })

  it('keeps local tool trace visible after the server completes without echoing traces', async () => {
    const conversation = conversationFixture('请检索知识库解释社区互助。')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/agent/turns') return streamWithToolTrace(conversation)
      if (url.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderPage()

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const textbox = within(workspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: conversation.title } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)

    expect(await within(workspace).findByText('Agent 已完成工具调用')).toBeVisible()
    fireEvent.click(within(workspace).getAllByRole('button', { name: '查看活动' })[0])
    const activityPanel = await screen.findByRole('group', { name: '工作流程' })
    expect(activityPanel).toHaveTextContent('检索知识库')
    expect(activityPanel).toHaveTextContent('找到 1 条知识条目')
    expect(activityPanel).not.toHaveTextContent('未审核')
  })

  it('does not turn an aborted history request into a visible product error', async () => {
    let listCalls = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? new URL(input, 'http://localhost') : new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname === '/api/research-tasks') return json({ items: [], next_cursor: null })
      if (url.pathname === '/api/agent/conversations') {
        listCalls += 1
        if (listCalls === 1) throw new DOMException('The operation was aborted.', 'AbortError')
        return json({ items: [] })
      }
      return json({}, 404)
    }))
    renderPage('/research/new', true)

    await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(2))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

it('clears the project when starting an independent conversation after opening project history', async () => {
  const conversation = { ...conversationFixture(), task_id: 'project-a' }
  const requests: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const path = new URL(request.url).pathname
    if (path === '/api/research-tasks') return json({ items: [{ task_id: 'project-a', project_title: '社区研究', status: 'draft' }], next_cursor: null })
    if (path === '/api/agent/conversations') return json({ items: [conversation] })
    if (path.endsWith('/journey')) return json(researchStartJourneyFixture({ task_id: 'project-a', proposal: null }))
    if (path === `/api/agent/conversations/${conversation.conversation_id}`) return json(conversation)
    if (path === '/api/agent/turns') {
      requests.push(await request.json())
      return new Response('event: turn_failed\ndata: {"message":"test ended"}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    }
    return json({ items: [] })
  }))
  renderPage(`/research/new?conversation_id=${conversation.conversation_id}&task_id=project-a`)
  await screen.findByText(conversation.turns[0].assistant.content)
  fireEvent.click(screen.getByRole('button', { name: '开始新对话' }))
  const input = screen.getByRole('textbox', { name: '和 Agent 讨论你的研究' })
  fireEvent.change(input, { target: { value: '独立问题' } })
  fireEvent.submit(input.closest('form')!)
  await waitFor(() => expect(requests).toHaveLength(1))
  expect(requests[0]).toMatchObject({ workspace: 'agent', task_id: null, conversation_id: null })
  expect(screen.queryByText(conversation.turns[0].assistant.content)).toBeNull()
})

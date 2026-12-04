import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { AppRoutes } from './App'
import { AccountProvider, useAccount } from '../modules/account'

const cytoscapeMock = vi.hoisted(() => vi.fn(() => ({
  destroy: vi.fn(),
  elements: vi.fn(() => ({})),
  fit: vi.fn(),
  on: vi.fn(),
})))

vi.mock('cytoscape', () => ({ default: cytoscapeMock }))
vi.mock('@paper-design/shaders-react', () => ({
  GrainGradient: () => null,
  MeshGradient: () => null,
  NeuroNoise: () => null,
  PaperTexture: () => null,
  ShaderMount: () => null,
  Warp: () => null,
}))

const dialogMethods = ['showModal', 'close'] as const
const originalDialogMethods = dialogMethods.map(name => Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name))
beforeAll(async () => {
  // Preload the route dependency before testing navigation, not its cold transform time.
  await import('./research-workspace/SharedMaterialsPilot')
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') } })
})
afterAll(() => {
  dialogMethods.forEach((name, index) => {
    const descriptor = originalDialogMethods[index]
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor)
    else Reflect.deleteProperty(HTMLDialogElement.prototype, name)
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
})

function renderRoute(
  path: string,
  sessionState: { status: 'authenticated' | 'anonymous' | 'expired' | 'loading' } = {
    status: 'anonymous',
  },
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  return render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={queryClient}>
        <AppRoutes sessionState={sessionState} />
        <RouteLocation />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

function RouteLocation() {
  const location = useLocation()
  return <div data-testid="route-location">{`${location.pathname}${location.search}${location.hash}`}</div>
}

function RefreshSession() {
  const { retrySession } = useAccount()
  return <button type="button" onClick={retrySession}>核对当前账户</button>
}

it.each(['other-user', 'new-session', 'same-session', 'expired'])(
  'isolates settings page state when refreshing into %s',
  async (change) => {
    let refreshed = false
    const fetchMock = vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname
      const userId = refreshed && change === 'other-user' ? 'second' : 'first'
      if (path === '/api/session') {
        if (refreshed && change === 'expired') {
          return Response.json({ error: { code: 'unauthenticated' } }, { status: 401 })
        }
        return Response.json({
          session_id: refreshed && ['other-user', 'new-session'].includes(change) ? 'session-second' : 'session-first',
          status: 'active', version: 1, allowed_actions: ['logout'],
          user: { user_id: userId, email: `${userId}@example.invalid`, display_name: null },
          expires_at: '2027-01-01T00:00:00Z',
        })
      }
      if (path === '/api/account') return Response.json({
        user_id: userId, email: `${userId}@example.invalid`, display_name: null,
        role: 'member', status: 'active', version: 1, created_at: '2026-12-01T00:00:00Z',
        is_protected_admin: false,
        preferences: {
          locale: 'zh-CN', timezone: 'Asia/Shanghai', research_updates_enabled: false,
          model_improvement_allowed: false, consent_policy_version: '2026-08-secondary-use-v1',
          consent_updated_at: null, version: 1,
        },
      })
      if (path === '/api/account/credits') return Response.json({
        balance: 0, credit_limit: 0, grant_amount: 0, is_unlimited: false,
        entries: [], total_entries: 0, next_cursor: null,
      })
      return Response.json({ items: [], next_cursor: null })
    })
    vi.stubGlobal('fetch', fetchMock)
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <MemoryRouter initialEntries={['/settings']} useTransitions={false}>
        <QueryClientProvider client={queryClient}>
          <AccountProvider><RefreshSession /><AppRoutes /><RouteLocation /></AccountProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )
    const navigation = await screen.findByRole('navigation', { name: '账户设置分区' })
    fireEvent.click(within(navigation).getByRole('button', { name: '安全' }))
    const oldPassword = screen.getByLabelText('当前密码')
    fireEvent.change(oldPassword, { target: { value: 'synthetic-unsent-password' } })

    refreshed = true
    fireEvent.click(screen.getByRole('button', { name: '核对当前账户' }))
    await waitFor(() => expect(queryClient.isFetching({ queryKey: ['account', 'session'] })).toBe(0))

    if (change === 'expired') {
      expect(await screen.findByRole('heading', { name: '登录' })).toBeVisible()
      expect(oldPassword).not.toBeInTheDocument()
      expect(screen.queryByRole('navigation', { name: '账户设置分区' })).not.toBeInTheDocument()
      return
    }
    if (change === 'same-session') {
      expect(screen.getByLabelText('当前密码')).toBe(oldPassword)
      expect(oldPassword).toHaveValue('synthetic-unsent-password')
      return
    }
    await waitFor(() => expect(oldPassword).not.toBeInTheDocument())
    const newNavigation = await screen.findByRole('navigation', { name: '账户设置分区' })
    expect(screen.getByText(`${change === 'other-user' ? 'second' : 'first'}@example.invalid`)).toBeVisible()
    fireEvent.click(within(newNavigation).getByRole('button', { name: '安全' }))
    expect(screen.getByLabelText('当前密码')).toHaveValue('')
    expect(screen.getByTestId('route-location')).toHaveTextContent('/settings')
  },
)

function knowledgeSummary() {
  return {
    category: '概念',
    category_id: 'C001',
    content_version: 1,
    dimension: '本体论',
    dimension_id: 'D1',
    directory_path: [
      { node_id: 'D1', node_type: 'dimension', title: '本体论' },
      { node_id: 'C001', node_type: 'category', title: '概念' },
    ],
    eligibility: {
      browse_eligible: true,
      match_eligible: false,
      rag_eligible: false,
      review_record_ids: [],
      training_candidate_eligible: false,
    },
    knowledge_id: 'D1:C001',
    review_status: 'pending',
    title: '概念',
  }
}

function knowledgePage() {
  return {
    entries: [knowledgeSummary()],
    knowledge_release_id: 'release-a',
    next_cursor: null,
    stable_order: ['D1:C001'],
    total_count: 1,
  }
}

function knowledgeDirectory() {
  return {
    knowledge_release_id: 'release-a',
    nodes: [
      { entry_count: 1, node_id: 'D1', node_type: 'dimension', parent_node_id: null, title: '本体论' },
      { entry_count: 1, node_id: 'C001', node_type: 'category', parent_node_id: 'D1', title: '概念' },
      ...['D2', 'D3', 'D4', 'D5', 'D6', 'D7'].map((nodeId, index) => ({
        entry_count: 0,
        node_id: nodeId,
        node_type: 'dimension',
        parent_node_id: null,
        title: ['实践论', '方法论', '价值论', '认识论', '学派传统', '学科史'][index],
      })),
    ],
  }
}

function knowledgeResponse(input: RequestInfo | URL) {
  const request = requestUrl(input)
  return request.pathname === '/api/knowledge/directory'
    ? json(knowledgeDirectory())
    : json(knowledgePage())
}

function knowledgeDetail() {
  return {
    ...knowledgeSummary(),
    aliases: [],
    content: '一段真实条目正文。',
    knowledge_release_id: 'release-a',
    relations: [],
    sources: [],
    theory_profile: null,
  }
}

function knowledgeDetailWithRelation() {
  return {
    ...knowledgeDetail(),
    relations: [
      {
        content_version: 1,
        description: '真实已审核关系。',
        direction: 'directed',
        evidence_grade: 'A',
        evidence_source_ids: [],
        relation_id: 'relation-1',
        relation_type: '概念关联',
        review_status: 'reviewed',
        source_knowledge_id: 'D1:C001',
        target_knowledge_id: 'D1:C002',
      },
    ],
  }
}

function knowledgeDetailWithTheoryProfile() {
  return {
    ...knowledgeDetail(),
    theory_profile: {
      analysis_levels: [],
      applicable_phenomena: [],
      competing_or_complementary_theory_ids: [],
      content_version: 1,
      core_propositions: [],
      exclusion_signals: [],
      match_eligible: true,
      observable_evidence: [],
      prerequisites: [],
      related_knowledge_ids: ['D1:C001'],
      review_status: 'reviewed',
      source_ids: [],
      theory_id: 'theory-social-capital',
      title: '社会资本理论',
    },
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function requestUrl(input: RequestInfo | URL) {
  if (typeof input === 'string') return new URL(input, 'http://localhost')
  if (input instanceof URL) return input
  return new URL(input.url)
}

function researchNavigationFixture(resumePath: string) {
  const stage = resumePath.endsWith('/phenomenon')
    ? 'phenomenon_confirmation'
    : resumePath.endsWith('/framework')
      ? 'framework_drafting'
      : 'theory_matching'
  return {
    adopted_theory_count: 0,
    allowed_actions: stage === 'phenomenon_confirmation'
      ? ['confirm_phenomenon']
      : stage === 'framework_drafting'
        ? ['review_framework']
        : ['review_theory_candidates'],
    blocker: null,
    conversation_id: 'conversation-1',
    created_at: '2026-08-21T08:00:00Z',
    current_framework_id: null,
    current_match_run_id: null,
    current_material_intake_run_id: null,
    current_phenomenon_candidate_id: null,
    current_stage: stage,
    current_theory_plan_id: null,
    entry_type: 'direct_input',
    knowledge_release_id: 'release-formal-1',
    next_action_label: stage === 'phenomenon_confirmation'
      ? '确认现象'
      : stage === 'framework_drafting'
        ? '审校研究框架'
        : '查看候选理论',
    phenomenon_summary: null,
    resume_path: resumePath,
    retry: null,
    seed_theory_id: null,
    seed_theory_name: null,
    source_run_id: 'run-1',
    source_turn_id: 'turn-1',
    stage_label: stage === 'phenomenon_confirmation'
      ? '现象待确认'
      : stage === 'framework_drafting'
        ? '框架草稿'
        : '匹配生成中',
    status: 'in_progress',
    task_id: 'task-1',
    updated_at: '2026-08-21T09:00:00Z',
    version: 3,
  }
}

function researchWorkspaceResponse(input: RequestInfo | URL, resumePath: string) {
  const request = requestUrl(input)
  if (request.pathname.endsWith('/navigation')) return json(researchNavigationFixture(resumePath))
  if (request.pathname === '/api/research-tasks/task-1') return json({
    task_id: 'task-1',
    entry_type: 'direct_input',
    entry_mode: 'from_scratch',
    lifecycle_status: 'in_progress',
    project_title: '社区互助研究',
    project_stage: '理论分析',
    method_orientation: null,
    last_central_tool: 'theory_matching',
    status: 'in_progress',
    version: 3,
    allowed_actions: [],
    seed_theory_id: null,
    seed_theory_name: null,
    created_at: '2026-08-21T08:00:00Z',
    updated_at: '2026-08-21T09:00:00Z',
  })
  if (request.pathname.endsWith('/research-documents')) return json({ items: [] })
  if (request.pathname.endsWith('/document-proposals')) return json({ items: [] })
  if (request.pathname.endsWith('/analysis')) return json({ annotations: [], codes: [], memos: [], comparisons: [] })
  return json({}, 404)
}

function agentConversationFixture(prompt = '为什么同一社区里的互助正在减少？') {
  return {
    conversation_id: 'agent-conversation-1',
    title: prompt,
    created_at: '2026-08-18T00:00:00Z',
    updated_at: '2026-08-18T00:00:01Z',
    turn_count: 1,
    turns: [
      {
        turn_id: 'agent-turn-1',
        user: {
          message_id: 'agent-user-message-1',
          role: 'user',
          content: prompt,
          citations: [],
          sequence: 1,
          created_at: '2026-08-18T00:00:00Z',
        },
        assistant: {
          message_id: 'agent-assistant-message-1',
          role: 'assistant',
          content: '知识库回答：互助关系会受到资源压力、信任和互动机会的共同影响。',
          citations: [],
          sequence: 2,
          created_at: '2026-08-18T00:00:01Z',
        },
        tool_traces: [],
      },
    ],
  }
}

function agentStreamResponse(conversation: ReturnType<typeof agentConversationFixture>) {
  const events = [
    ['turn_started', { conversation_id: conversation.conversation_id, run_id: 'agent-run-1', replayed: false }],
    ['agent_status', { status: 'thinking' }],
    ['tool_started', { tool: 'search_knowledge', call_id: 'tool-call-1', input: { query: '社区互助减少' } }],
    ['tool_finished', { tool: 'search_knowledge', call_id: 'tool-call-1', output: { summary: '找到 1 条可引用证据' } }],
    ['agent_status', { status: 'answering' }],
    ['assistant_delta', { delta: conversation.turns[0].assistant.content }],
    ['turn_completed', { conversation, knowledge_release_id: 'release-a' }],
  ]
    .map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}`)
    .join('\n\n')
  return new Response(`${events}\n\n`, {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

function failedToolStreamResponse(conversation: ReturnType<typeof agentConversationFixture>) {
  const events = [
    ['turn_started', { conversation_id: conversation.conversation_id, run_id: 'agent-run-2', replayed: false }],
    ['agent_status', { status: 'thinking' }],
    ['tool_started', { tool: 'search_knowledge', call_id: 'tool-call-2', input: { query: '青年孤独' } }],
    ['tool_failed', { tool: 'search_knowledge', call_id: 'tool-call-2', message: '知识库暂时不可用' }],
    ['assistant_delta', { delta: conversation.turns[0].assistant.content }],
    ['turn_completed', { conversation, knowledge_release_id: 'release-a' }],
  ]
    .map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}`)
    .join('\n\n')
  return new Response(`${events}\n\n`, {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

function repeatedToolStreamResponse(conversation: ReturnType<typeof agentConversationFixture>) {
  const events = [
    ['turn_started', { conversation_id: conversation.conversation_id, run_id: 'agent-run-3', replayed: false }],
    ['agent_status', { status: 'thinking' }],
    ['tool_started', { tool: 'search_knowledge', call_id: 'tool-call-a', input: { query: '青年' } }],
    ['tool_started', { tool: 'search_knowledge', call_id: 'tool-call-a', input: { query: '青年' } }],
    ['tool_finished', { tool: 'search_knowledge', call_id: 'tool-call-a', detail: '找到 2 条证据' }],
    ['tool_started', { tool: 'search_knowledge', call_id: 'tool-call-b', input: { query: '孤独' } }],
    ['tool_finished', { tool: 'search_knowledge', call_id: 'tool-call-b', detail: '找到 1 条证据' }],
    ['assistant_delta', { delta: conversation.turns[0].assistant.content }],
    ['turn_completed', { conversation, knowledge_release_id: 'release-a' }],
  ]
    .map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}`)
    .join('\n\n')
  return new Response(`${events}\n\n`, {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

describe('App routes', () => {
  it('hosts every route inside one shared motion surface', () => {
    renderRoute('/welcome')

    expect(screen.getByTestId('route-motion-surface')).toContainElement(
      screen.getByRole('main'),
    )
  })

  it('uses one task-oriented navigation model across desktop and mobile', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [], next_cursor: null })))
    renderRoute('/app', { status: 'authenticated' })

    const desktopNavigation = await screen.findByRole('navigation', { name: '桌面主导航' })
    const desktopRail = screen.getByRole('complementary', { name: '群学致知功能栏' })


    expect(desktopNavigation).toBeInTheDocument()
    expect(within(desktopRail).getByRole('link', { name: '群学致知工作台' })).toHaveAttribute('href', '/app')
    expect(
      within(desktopNavigation).getAllByRole('link').every((link) => Boolean(link.querySelector('svg'))),
    ).toBe(true)
    expect(within(desktopNavigation).getAllByRole('link').map((link) => link.textContent)).toEqual([
      '工作台',
      '研究 Agent',
      '新建研究',
      '研究工具',
      '我的研究',
      '课程',
      '知识图谱',
    ])
    expect(within(desktopNavigation).getByRole('button', { name: '知识库' })).toHaveAttribute('aria-expanded', 'false')
    expect(within(desktopNavigation).getByRole('link', { name: '研究 Agent' })).toHaveAttribute(
      'href',
      '/agent',
    )
    expect(within(desktopNavigation).queryByRole('link', { name: '首页' })).not.toBeInTheDocument()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    fireEvent(window, new Event('resize'))
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const mobileDrawer = screen.getByRole('dialog', { name: '群学致知功能栏' })
    const mobileNavigation = within(mobileDrawer).getByRole('navigation', { name: '移动主导航' })
    expect(within(mobileNavigation).getByRole('link', { name: '研究工具' })).toHaveAttribute('href', '/research/tools')
    expect(within(mobileNavigation).getByRole('link', { name: '知识图谱' })).toHaveAttribute('href', '/knowledge/graph')
    expect(within(mobileNavigation).getByRole('link', { name: '课程' })).toHaveAttribute('href', '/courses')
    expect(within(mobileNavigation).getAllByRole('link')).toHaveLength(7)
    expect(document.querySelector('.mobile-navigation')).not.toBeInTheDocument()
    fireEvent.click(within(mobileDrawer).getByRole('button', { name: '关闭导航菜单' }))
    expect(screen.queryByRole('dialog', { name: '群学致知功能栏' })).not.toBeInTheDocument()
  })

  it('opens a compact research tools catalog from the primary navigation', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [], next_cursor: null })))
    renderRoute('/app', { status: 'authenticated' })

    const desktopNavigation = await screen.findByRole('navigation', { name: '桌面主导航' })
    fireEvent.click(within(desktopNavigation).getByRole('link', { name: '研究工具' }))

    expect(screen.getByTestId('route-location')).toHaveTextContent('/research/tools')
    expect(await screen.findByRole('heading', { level: 1, name: '研究工具' })).toBeVisible()
    const catalog = screen.getByRole('region', { name: '研究工具列表' })
    expect(within(catalog).getAllByRole('article')).toHaveLength(4)
    expect(within(catalog).getByRole('heading', { name: '质性编码' })).toBeVisible()
    expect(within(catalog).getByRole('heading', { name: '数据清洗' })).toBeVisible()
    expect(within(catalog).getByRole('heading', { name: '问卷分析' })).toBeVisible()
    expect(within(catalog).getByRole('heading', { name: '访谈整理' })).toBeVisible()
    expect(within(catalog).getByRole('link', { name: '打开质性编码' })).toHaveAttribute(
      'href',
      '/research/materials?entry=batch-coding',
    )
  })

  it('keeps the sidebar stationary and preserves its user-selected width across routes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [], next_cursor: null })))
    renderRoute('/app', { status: 'authenticated' })

    fireEvent.click(await screen.findByRole('button', { name: '收起侧栏' }))
    expect(screen.getByRole('button', { name: '展开侧栏' })).toBeVisible()

    fireEvent.click(screen.getByRole('link', { name: '研究 Agent' }))

    expect(await screen.findByRole('button', { name: '展开侧栏' })).toBeVisible()
  })

  it('renders the work home as a focused research library instead of a dashboard card grid', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [], next_cursor: null })))

    renderRoute('/app', { status: 'authenticated' })

    expect(await screen.findByRole('heading', { level: 1, name: '工作台' })).toBeVisible()
    expect(screen.getByRole('navigation', { name: '研究视图' })).toBeVisible()
    expect(screen.getByRole('region', { name: '最近研究' })).toBeVisible()
    expect(await screen.findByRole('heading', { level: 2, name: '还没有研究任务' })).toBeVisible()
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: '新建研究' }),
    ).toHaveAttribute('href', '/research/new')
    expect(screen.queryByRole('region', { name: '研究资料' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '从现象到框架' })).not.toBeInTheDocument()
  })

  it('uses the same empty research guidance in recent and complete views', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [], next_cursor: null })))

    renderRoute('/app', { status: 'authenticated' })
    const guidance = '从一个具体的社会现象开始。研究阶段、依据和下一步会保存在这里。'

    expect(await screen.findByText(guidance)).toBeVisible()
    expect(screen.getByRole('link', { name: '开始第一项研究' })).toBeVisible()
    fireEvent.click(screen.getByRole('link', { name: '查看全部' }))

    expect(await screen.findByRole('region', { name: '全部研究' })).toBeVisible()
    expect(screen.getByText(guidance)).toBeVisible()
    expect(screen.getByRole('link', { name: '开始第一项研究' })).toHaveAttribute(
      'href',
      '/research/new',
    )
    expect(screen.queryByText('从一个具体的社会现象开始，研究过程会持续保存在这里。')).not.toBeInTheDocument()
  })

  it('switches the workbench right column to complete research management', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({
      items: [{
        adopted_theory_count: 2,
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
        phenomenon_summary: {
          phenomenon: '同一社区中的互助为何逐渐减少？',
          research_intent: '比较关系持续性与制度规范的解释',
        },
        seed_theory_id: null,
        seed_theory_name: null,
        resume_path: '/research/task-1/phenomenon',
        retry: null,
        stage_label: '现象待确认',
        status: 'active',
        task_id: 'task-1',
        updated_at: '2026-08-09T08:00:00Z',
        version: 1,
      }],
      next_cursor: null,
    })))

    renderRoute('/app', { status: 'authenticated' })
    fireEvent.click(await screen.findByRole('link', { name: '查看全部' }))

    const researchColumn = await screen.findByRole('region', { name: '全部研究' })
    expect(screen.getByRole('heading', { level: 1, name: '工作台' })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: '全部研究' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '最近研究' })).not.toBeInTheDocument()
    expect(within(researchColumn).getByText('2 个理论')).toBeVisible()
    fireEvent.click(within(researchColumn).getByRole('button', { name: /打开研究操作/ }))
    expect(within(researchColumn).getByRole('menuitem', { name: '删除研究' })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/app?research=all')

    fireEvent.click(screen.getByRole('link', { name: '最近' }))
    expect(await screen.findByRole('region', { name: '最近研究' })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/app')
  })

  it('resumes a task-only research entry inside the unified project workspace', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      return researchWorkspaceResponse(input, '/research/task-1/match')
    }))

    renderRoute('/research/task-1', { status: 'authenticated' })

    expect(await screen.findByRole('region', { name: '研究论证地图' })).toBeVisible()
    expect(document.querySelector('main.research-document-workbench[data-stage="match"]')).toBeInTheDocument()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/research/task-1/workspace/theory')
    expect(screen.getAllByRole('complementary', { name: '研究 Agent 对话栏' })).toHaveLength(1)
  })

  it('restores the legacy M4 deep link inside the unified project workspace', async () => {
    const path = '/research/task-1/match'
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      return researchWorkspaceResponse(input, path)
    }))
    renderRoute(path, { status: 'authenticated' })

    expect(await screen.findByRole('region', { name: '研究论证地图' })).toBeVisible()
    expect(document.querySelector('main.research-document-workbench[data-stage="match"]')).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '研究章节' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('complementary', { name: '研究 Agent 对话栏' })).toHaveLength(1)
    expect(screen.getByTestId('route-location')).toHaveTextContent('/research/task-1/workspace/theory')
  })

  it('restores the legacy M5 deep link inside the unified project workspace', async () => {
    const path = '/research/task-1/framework'
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      return researchWorkspaceResponse(input, path)
    }))
    renderRoute(path, { status: 'authenticated' })

    expect(await screen.findByRole('region', { name: '研究论证地图' })).toBeVisible()
    expect(document.querySelector('main.research-document-workbench[data-stage="framework"]')).toBeInTheDocument()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/research/task-1/workspace/writing')
  })

  it('opens a project folder in file management through the real app route', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = requestUrl(input).pathname
      if (path === '/api/research-tasks') {
        const task = await researchWorkspaceResponse('http://localhost/api/research-tasks/task-1', '/research/task-1/match').json()
        return json({ items: [{ ...task, stage_label: '理论分析' }], next_cursor: null })
      }
      if (path.endsWith('/materials')) return json({ task_id: 'task-1', items: [] })
      return json({}, 404)
    }))
    renderRoute('/research/materials', { status: 'authenticated' })
    fireEvent.click(await screen.findByRole('link', { name: '打开研究 社区互助研究' }))
    expect(await screen.findByRole('heading', { name: '社区互助研究' })).toBeVisible()
    expect(screen.getByTestId('route-location').textContent).toBe('/research/materials?task_id=task-1')
    expect(screen.getByRole('button', { name: '添加材料' })).toBeVisible()
    expect(screen.queryByRole('region', { name: '研究论证地图' })).not.toBeInTheDocument()
  })

  it('preserves a material position while upgrading the legacy material deep link', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      return researchWorkspaceResponse(input, '/research/task-1/match')
    }))

    renderRoute('/research/materials?task_id=task-1&material_id=material-1&segment_id=segment-2', { status: 'authenticated' })

    await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent(
      '/research/task-1/workspace/materials?material_id=material-1&segment_id=segment-2',
    ))
  })

  it('switches from materials to analysis without bouncing between workspace routes', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      return researchWorkspaceResponse(input, '/research/task-1/match')
    }))

    renderRoute('/research/task-1/workspace/materials', { status: 'authenticated' })

    expect(await screen.findByRole('heading', { name: '社区互助研究' })).toBeVisible()
    fireEvent.click(screen.getByRole('link', { name: '分析' }))

    await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent(
      '/research/task-1/workspace/analysis',
    ))
    expect(screen.getAllByRole('complementary', { name: '研究 Agent 对话栏' })).toHaveLength(1)
    expect(screen.queryByRole('heading', { name: '页面没有安全地完成渲染。' })).not.toBeInTheDocument()
  })

  it('opens the work-home complete research column from the legacy /my address', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [], next_cursor: null })))
    renderRoute('/my', { status: 'authenticated' })

    expect(await screen.findByRole('heading', { level: 1, name: '工作台' })).toBeVisible()
    expect(screen.getByRole('region', { name: '全部研究' })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: '全部研究' })).not.toBeInTheDocument()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/app?research=all')
  })

  it('renders the graph workspace from its independent route', async () => {
    renderRoute('/knowledge/graph?knowledge_release_id=release-a')

    expect(await screen.findByRole('heading', { name: '知识图谱' })).toBeVisible()
    expect(screen.getByRole('region', { name: '全屏知识图谱工作台' })).toBeVisible()
  })

  it('opens the knowledge library with the product rail expanded until the user collapses it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => knowledgeResponse(input)))

    renderRoute('/knowledge?knowledge_release_id=release-a')

    expect(await screen.findByRole('heading', { name: '本体论' })).toBeVisible()
    const collapseRail = screen.getByRole('button', { name: '收起侧栏' })
    expect(collapseRail).toBeVisible()
    fireEvent.click(collapseRail)
    expect(screen.getByRole('button', { name: '展开侧栏' })).toBeVisible()
  })

  it('keeps a knowledge entry in its own scrollable workspace', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(knowledgeDetail())))

    renderRoute('/knowledge/D1%3AC001?knowledge_release_id=release-a')

    expect(await screen.findByRole('heading', { name: '概念' })).toBeVisible()
    expect(screen.getByRole('button', { name: '收起侧栏' })).toBeVisible()
    expect(screen.getByRole('main')).toHaveClass('page-shell--workspace')
    expect(screen.getByRole('region', { name: '知识条目正文' })).toBeVisible()
  })

  it.each([
    ['/app', '工作台'],
    ['/agent', '你想研究什么？'],
    ['/research/new', '从一个社会学问题开始'],
    ['/research/task-1/phenomenon', '理论判断文档'],
    ['/research/task-1/match', '理论判断文档'],
    ['/research/task-1/framework', '研究框架文档'],
  ])('renders %s from a direct entry for an authenticated visitor', async (path, title) => {
    if (path.startsWith('/research/task-1/')) {
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        return researchWorkspaceResponse(input, path)
      }))
    }
    renderRoute(path, { status: 'authenticated' })

    expect(
      await screen.findByRole('heading', { name: title }),
    ).toBeVisible()
  })

  it('opens New Research as a conversation-led workspace with an honest empty canvas', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [] })))
    renderRoute('/research/new', { status: 'authenticated' })

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    expect(screen.getByRole('button', { name: '收起侧栏' })).toBeVisible()
    expect(within(workspace).getByRole('heading', { name: '从一个社会学问题开始' })).toBeVisible()
    expect(within(workspace).getByLabelText('空白研究画布')).toBeVisible()
    expect(within(workspace).queryByText('让问题在这里形成结构')).not.toBeInTheDocument()
    expect(within(workspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })).toBeVisible()
    expect(within(workspace).queryByText('研究工作区')).not.toBeInTheDocument()
    expect(within(workspace).queryByText('不是聊天摘要。这里仅保留 Agent 明确建立的问题、理论、主张、证据与缺口。')).not.toBeInTheDocument()
    expect(within(workspace).queryByText(/0 个节点/)).not.toBeInTheDocument()
  })

  it('projects a real Agent turn into research map nodes and traceable evidence', async () => {
    const conversation = {
      ...agentConversationFixture('为什么同一社区里的互助正在减少？'),
      turns: [{
        ...agentConversationFixture().turns[0],
        assistant: {
          ...agentConversationFixture().turns[0].assistant,
          citations: [{
            citation_id: 'knowledge:mutual-aid',
            label: '互惠规范与社区互助',
            kind: 'entry',
            excerpt: '互惠规范会影响持续互助的机会。',
            knowledge_id: 'D1:C009',
          }],
        },
      }],
      research_map: {
        schema_version: 1,
        nodes: [{
          id: 'synthesis-mutual-aid',
          kind: 'synthesis',
          title: '互助关系的结构性变化',
          summary: '把社区互助放回信任与互动机会的变化中理解。',
          status: 'grounded',
          citation_ids: ['knowledge:mutual-aid'],
        }],
        relations: [],
      },
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      if (request.pathname === '/api/agent/turns') return agentStreamResponse(conversation)
      return json({ items: [] })
    }))
    renderRoute('/research/new', { status: 'authenticated' })

    const workspace = await screen.findByRole('region', { name: '新建研究工作区' })
    const textbox = within(workspace).getByRole('textbox', { name: '和 Agent 讨论你的研究' })
    fireEvent.change(textbox, { target: { value: '为什么同一社区里的互助正在减少？' } })
    fireEvent.submit(textbox.closest('form') as HTMLFormElement)

    expect(await within(workspace).findByText('互惠规范与社区互助')).toBeVisible()
    expect(within(workspace).queryByText('研究论证地图')).not.toBeInTheDocument()
    await waitFor(() => expect(within(workspace).getByText('互助关系的结构性变化')).toBeInTheDocument())
    expect(within(workspace).getByRole('button', { name: /查看证据/ })).toBeVisible()
  })

  it('opens an independent Agent conversation page from the product rail', async () => {
    const conversation = agentConversationFixture()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      if (request.pathname === '/api/agent/turns') return agentStreamResponse(conversation)
      if (request.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderRoute('/agent', { status: 'authenticated' })

    const desktopNavigation = await screen.findByRole('navigation', { name: '桌面主导航' })
    expect(within(desktopNavigation).getByRole('link', { name: '研究 Agent' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(screen.getByRole('button', { name: '收起侧栏' })).toBeVisible()

    const agentConversation = screen.getByRole('region', { name: '社会学 Agent 对话' })
    expect(within(agentConversation).queryByText('从知识库出发，和你的学科 Agent 直接聊。')).not.toBeInTheDocument()
    expect(within(agentConversation).getByRole('heading', { name: '你想研究什么？' })).toBeVisible()
    const textbox = within(agentConversation).getByRole('textbox', { name: '问社会学 Agent' })
    const sendButton = within(agentConversation).getByRole('button', {
      name: '发送给社会学 Agent',
    })

    expect(textbox).toBeVisible()
    expect(sendButton).toBeDisabled()
    expect(within(agentConversation).queryByText('交互预览 · 未连接模型')).not.toBeInTheDocument()
    expect(within(agentConversation).queryByText(/^Agent$/)).not.toBeInTheDocument()

    fireEvent.change(textbox, { target: { value: '为什么同一社区里的互助正在减少？' } })
    expect(textbox).toHaveValue('为什么同一社区里的互助正在减少？')
    expect(sendButton).toBeEnabled()

    fireEvent.keyDown(textbox, { key: 'Enter', code: 'Enter' })

    const conversationPreview = within(agentConversation).getByRole('log', { name: '对话内容' })
    expect(within(conversationPreview).getByText('为什么同一社区里的互助正在减少？')).toBeInTheDocument()
    const toolSummary = await within(conversationPreview).findByRole('button', { name: /Agent 已完成工具调用/ })
    expect(toolSummary).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toolSummary)
    expect(within(conversationPreview).getByText('检索知识库')).toBeVisible()
    expect(within(conversationPreview).getByText(/社区互助减少/)).toBeVisible()
    expect(within(conversationPreview).getByText(/找到 1 条可引用证据/)).toBeVisible()
    expect(within(conversationPreview).queryByText(/^Agent$/)).not.toBeInTheDocument()
    expect(textbox).toHaveValue('')
    expect(within(agentConversation).getByRole('button', { name: '发送给社会学 Agent' })).toBeVisible()
  })

  it('keeps the complete research conversation surface on the independent Agent page', async () => {
    const conversation = agentConversationFixture('平台算法如何改变年轻人的职业选择？')
    conversation.turns[0].assistant.content = [
      '可以先比较可见性与风险分配。',
      '',
      '| 机制 | 观察线索 |',
      '| --- | --- |',
      '| 推荐排序 | 职业可见性变化 |',
    ].join('\n')
    conversation.turns[0].assistant.citations = [{
      citation_id: 'citation-agent-surface',
      label: '平台劳动与职业选择',
      kind: 'entry',
      excerpt: '平台排序会改变青年看见职业机会与评估风险的方式。',
      knowledge_id: 'D1:C213',
      source_id: null,
    }]
    conversation.turns[0].tool_traces = [{
      tool: 'search_knowledge',
      phase: 'finished',
      call_id: 'tool-agent-surface',
      input: { query: '平台算法 青年 职业选择' },
      output: {
        items: [{
          knowledge_id: 'D1:C213',
          title: '平台劳动与职业选择',
          excerpt: '平台排序改变职业机会的可见性。',
        }],
      },
      detail: '找到 1 条知识库条目',
      error: null,
    }]
    Object.assign(conversation.turns[0], { knowledge_release_id: 'release-a' })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      if (request.pathname === '/api/agent/conversations') {
        return json({
          items: [{
            conversation_id: conversation.conversation_id,
            title: conversation.title,
            updated_at: conversation.updated_at,
            turn_count: conversation.turn_count,
          }],
        })
      }
      if (request.pathname === `/api/agent/conversations/${conversation.conversation_id}`) {
        return json(conversation)
      }
      return json({}, 404)
    }))
    renderRoute('/agent', { status: 'authenticated' })

    const history = await screen.findByRole('region', { name: 'Agent 对话记录' })
    fireEvent.click(within(history).getAllByRole('button', { name: /平台算法如何改变年轻人的职业选择/ })[0])
    const agentConversation = await screen.findByRole('region', { name: '社会学 Agent 对话' })
    expect(agentConversation.querySelector('[data-role="user-message"]')).toHaveTextContent(
      '平台算法如何改变年轻人的职业选择？',
    )
    expect(agentConversation.querySelector('[data-role="assistant-response"]')).toContainElement(
      within(agentConversation).getByRole('table'),
    )

    const activityButtons = within(agentConversation).getAllByRole('button', { name: '查看活动' })
    expect(activityButtons[0]).toBeVisible()
    // 独立 Agent 页右上角只留研究面板一个开关，来源、活动、研究记录都不再各占一个按钮。
    expect(within(agentConversation).getByRole('button', { name: '研究面板' })).toBeVisible()
    expect(within(agentConversation).queryByRole('button', { name: '查看来源' })).not.toBeInTheDocument()
    expect(within(agentConversation).getByRole('button', { name: '打开研究记录' })).toHaveClass('mobile-only')
    expect(await within(agentConversation).findByText('Agent 已完成工具调用')).toBeVisible()
    expect(within(agentConversation).getByRole('table')).toBeVisible()
    expect(within(agentConversation).getByRole('button', { name: '复制回答' })).toBeVisible()
    expect(within(agentConversation).getByRole('button', { name: '重新生成' })).toBeVisible()

    fireEvent.click(activityButtons[0])
    const activity = await screen.findByRole('region', { name: '研究面板' })
    expect(activity).toHaveTextContent('检索知识库')
    expect(activity).toHaveTextContent('找到 1 条知识库条目')

    fireEvent.click(within(agentConversation).getByRole('button', { name: /查看证据：平台劳动与职业选择/ }))
    const sources = await screen.findByRole('region', { name: '研究面板' })
    fireEvent.click(within(within(sources).getByRole('group', { name: '知识库' })).getByRole('button', { name: /平台劳动与职业选择/ }))
    const basis = await screen.findByRole('region', { name: '依据' })
    expect(basis).toHaveTextContent('平台排序会改变青年看见职业机会与评估风险的方式。')
    expect(within(basis).getByRole('link', { name: /打开知识条目/ })).toHaveAttribute(
      'href',
      '/knowledge/D1%3AC213?knowledge_release_id=release-a&return_to=%2Fagent%3Fconversation_id%3Dagent-conversation-1%26knowledge_release_id%3Drelease-a',
    )
  })

  it('keeps a failed tool call visible while the Agent continues with a useful answer', async () => {
    const conversation = agentConversationFixture('怎么理解年轻人越来越孤独？')
    conversation.turns[0].assistant.content = '知识库暂时不可用，我先基于通用社会学知识回答。'
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      if (request.pathname === '/api/agent/turns') return failedToolStreamResponse(conversation)
      if (request.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderRoute('/agent', { status: 'authenticated' })

    const agentConversation = await screen.findByRole('region', { name: '社会学 Agent 对话' })
    const textbox = within(agentConversation).getByRole('textbox', { name: '问社会学 Agent' })
    fireEvent.change(textbox, { target: { value: conversation.title } })
    fireEvent.keyDown(textbox, { key: 'Enter', code: 'Enter' })

    const failedToolSummary = await within(agentConversation).findByRole('button', { name: /工具调用未完成/ })
    expect(failedToolSummary).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(failedToolSummary)
    // 研究面板同步列出这次失败调用，正文断言限定在对话内容里。
    const failedTranscript = within(agentConversation).getByRole('log', { name: '对话内容' })
    expect(within(failedTranscript).getByText('知识库暂时不可用')).toBeVisible()
    expect(within(agentConversation).getByText(conversation.turns[0].assistant.content)).toBeVisible()
  })

  it('keeps repeated tool calls separate while replayed events with the same call id stay idempotent', async () => {
    const conversation = agentConversationFixture('怎么理解青年孤独？')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      if (request.pathname === '/api/agent/turns') return repeatedToolStreamResponse(conversation)
      if (request.pathname === '/api/agent/conversations') return json({ items: [] })
      return json({}, 404)
    }))
    renderRoute('/agent', { status: 'authenticated' })

    const agentConversation = await screen.findByRole('region', { name: '社会学 Agent 对话' })
    const textbox = within(agentConversation).getByRole('textbox', { name: '问社会学 Agent' })
    fireEvent.change(textbox, { target: { value: conversation.title } })
    fireEvent.keyDown(textbox, { key: 'Enter', code: 'Enter' })

    const repeatedToolSummary = await within(agentConversation).findByRole('button', { name: /Agent 已完成工具调用/ })
    expect(repeatedToolSummary).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(repeatedToolSummary)
    const repeatedTranscript = within(agentConversation).getByRole('log', { name: '对话内容' })
    expect(within(repeatedTranscript).getAllByText('检索知识库')).toHaveLength(2)
    expect(within(repeatedTranscript).getByText(/query: 青年/)).toBeVisible()
    expect(within(repeatedTranscript).getByText(/query: 孤独/)).toBeVisible()
  })

  it('reveals citation context through Sources and Basis before opening a knowledge entry', async () => {
    const conversation = agentConversationFixture()
    conversation.turns[0].assistant.citations = [{
      citation_id: 'citation-1',
      label: '互惠规范',
      kind: 'entry',
      excerpt: '互惠规范描述了持续互动中信任与回报的关系。',
      knowledge_id: 'D1:C001',
    }]
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      if (request.pathname === '/api/agent/conversations') {
        return json({
          items: [{
            conversation_id: conversation.conversation_id,
            title: conversation.title,
            updated_at: conversation.updated_at,
            turn_count: conversation.turn_count,
          }],
        })
      }
      if (request.pathname === `/api/agent/conversations/${conversation.conversation_id}`) {
        return json(conversation)
      }
      return json({}, 404)
    }))
    renderRoute('/agent', { status: 'authenticated' })

    const history = await screen.findByRole('region', { name: 'Agent 对话记录' })
    fireEvent.click(within(history).getByRole('button', { name: /为什么同一社区里的互助正在减少/ }))

    const citation = await screen.findByRole('button', { name: '查看证据：互惠规范' })
    expect(screen.queryByRole('region', { name: '依据' })).not.toBeInTheDocument()
    fireEvent.click(citation)

    const sources = await screen.findByRole('region', { name: '研究面板' })
    fireEvent.click(within(within(sources).getByRole('group', { name: '知识库' })).getByRole('button', { name: /互惠规范/ }))
    const basis = await screen.findByRole('region', { name: '依据' })
    expect(within(basis).getByText('互惠规范描述了持续互动中信任与回报的关系。')).toBeVisible()
  })

  it('hides internal citation ids from rendered Agent prose', async () => {
    const conversation = agentConversationFixture()
    conversation.turns[0].assistant.content = '回答依据 [knowledge:D1:C065]。'
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      if (request.pathname === '/api/agent/conversations') {
        return json({
          items: [{
            conversation_id: conversation.conversation_id,
            title: conversation.title,
            updated_at: conversation.updated_at,
            turn_count: conversation.turn_count,
          }],
        })
      }
      if (request.pathname === `/api/agent/conversations/${conversation.conversation_id}`) {
        return json(conversation)
      }
      return json({}, 404)
    }))
    renderRoute('/agent', { status: 'authenticated' })

    const history = await screen.findByRole('region', { name: 'Agent 对话记录' })
    fireEvent.click(within(history).getByRole('button', { name: /为什么同一社区里的互助正在减少/ }))

    const transcript = await screen.findByRole('log', { name: '对话内容' })
    expect(transcript).toHaveTextContent('回答依据 。')
    expect(transcript).not.toHaveTextContent('knowledge:D1:C065')
  })

  it('keeps Agent conversation history after the page is reopened', async () => {
    const conversation = agentConversationFixture('县城青年为什么重新组织熟人关系？')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      if (request.pathname === '/api/agent/turns') {
        return agentStreamResponse(conversation)
      }
      if (request.pathname === '/api/agent/conversations/agent-conversation-1') {
        return json(conversation)
      }
      if (request.pathname === '/api/agent/conversations') {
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
    renderRoute('/agent', { status: 'authenticated' })

    const history = await screen.findByRole('region', { name: 'Agent 对话记录' })
    await within(history).findByRole('button', {
      name: /县城青年为什么重新组织熟人关系？/,
    })
    cleanup()
    renderRoute('/agent', { status: 'authenticated' })

    const reopenedHistory = await screen.findByRole('region', { name: 'Agent 对话记录' })
    fireEvent.click(within(reopenedHistory).getByRole('button', {
      name: /县城青年为什么重新组织熟人关系？/,
    }))

    expect(
      await within(screen.getByRole('log', { name: '对话内容' })).findByText(
        '县城青年为什么重新组织熟人关系？',
      ),
    ).toBeVisible()
  })

  it('restores the real tool trace when a saved Agent conversation is reopened', async () => {
    const conversation = agentConversationFixture('请检索知识库解释社会行动四类型')
    conversation.turns[0].tool_traces = [
      {
        tool: 'search_knowledge',
        phase: 'started',
        call_id: 'tool-search-1',
        input: { query: '社会行动四类型' },
        output: null,
        detail: '正在检索知识库',
        error: null,
      },
      {
        tool: 'search_knowledge',
        phase: 'finished',
        call_id: 'tool-search-1',
        input: { query: '社会行动四类型' },
        output: {
          result_count: 1,
          items: [{
            knowledge_id: 'D1:C029',
            title: '社会行动四类型',
            excerpt: '韦伯将社会行动区分为目的理性、价值理性、情感和传统四类。',
          }],
        },
        detail: '找到 1 条知识库预览内容（未审核）：社会行动四类型：韦伯将社会行动区分为目的理性、价值理性、情感和传统四类。',
        error: null,
      },
    ]
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      if (request.pathname === '/api/agent/conversations') {
        return json({
          items: [{
            conversation_id: conversation.conversation_id,
            title: conversation.title,
            updated_at: conversation.updated_at,
            turn_count: conversation.turn_count,
          }],
        })
      }
      if (request.pathname === `/api/agent/conversations/${conversation.conversation_id}`) {
        return json(conversation)
      }
      return json({}, 404)
    }))
    renderRoute('/agent', { status: 'authenticated' })

    const history = await screen.findByRole('region', { name: 'Agent 对话记录' })
    fireEvent.click(within(history).getByRole('button', { name: /社会行动四类型/ }))
    const transcript = await screen.findByRole('log', { name: '对话内容' })
    const restoredToolSummary = await within(transcript).findByRole('button', { name: /Agent 已完成工具调用/ })
    expect(restoredToolSummary).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(restoredToolSummary)
    expect(within(transcript).getByText(/韦伯将社会行动区分为目的理性/)).toBeVisible()
  })

  it('keeps Shift+Enter available for a new line on the Agent page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [] })))
    renderRoute('/agent', { status: 'authenticated' })

    const agentConversation = await screen.findByRole('region', { name: '社会学 Agent 对话' })
    const textbox = within(agentConversation).getByRole('textbox', { name: '问社会学 Agent' })

    fireEvent.change(textbox, { target: { value: '第一行' } })
    expect(fireEvent.keyDown(textbox, {
      key: 'Enter',
      code: 'Enter',
      shiftKey: true,
    })).toBe(true)
    fireEvent.change(textbox, { target: { value: '第一行\n第二行' } })

    expect(textbox).toHaveValue('第一行\n第二行')
    expect(
      within(agentConversation).queryByText('当前只演示对话界面，尚未连接研究模型。'),
    ).not.toBeInTheDocument()
  })

  it('shows the public product home at root for an anonymous visitor', async () => {
    renderRoute('/')

    expect(
      await screen.findByRole('heading', {
        name: /从真实困惑.*找到可研究的问题。/,
      }),
    ).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/')
  })

  it('sends an authenticated root visit straight to the work home', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [], next_cursor: null })))
    renderRoute('/', { status: 'authenticated' })

    expect(await screen.findByRole('heading', { name: '工作台' })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/app')
  })

  it('shows the latest research and its next action on the work home', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({
      items: [{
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
        phenomenon_summary: {
          phenomenon: '同一社区中的互助为何逐渐减少？',
          research_intent: '比较关系持续性与制度规范的解释',
        },
        seed_theory_id: null,
        seed_theory_name: null,
        resume_path: '/research/task-1/phenomenon',
        retry: null,
        stage_label: '现象待确认',
        status: 'active',
        task_id: 'task-1',
        updated_at: '2026-08-09T08:00:00Z',
        version: 1,
      }],
      next_cursor: null,
    })))

    renderRoute('/app', { status: 'authenticated' })

    expect(await screen.findByText('同一社区中的互助为何逐渐减少？')).toBeVisible()
    expect(screen.getByText('下一步：确认现象')).toBeVisible()
    expect(screen.getByRole('link', { name: /现象待确认.*同一社区中的互助为何逐渐减少/ })).toHaveAttribute(
      'href',
      '/research/task-1/phenomenon',
    )
  })

  it('offers a real starting path when the work home has no research', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: [], next_cursor: null })))

    renderRoute('/app', { status: 'authenticated' })

    expect(await screen.findByText('还没有研究任务')).toBeVisible()
    expect(screen.getAllByRole('link', { name: '新建研究' })).toHaveLength(2)
    expect(screen.queryByRole('link', { name: /内置案例/ })).not.toBeInTheDocument()
  })

  it('lets the user retry when the work home cannot load research', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: 'offline' } }, 503)))

    renderRoute('/app', { status: 'authenticated' })

    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法读取最近研究')
    expect(screen.getByRole('button', { name: '重新加载研究' })).toBeVisible()
  })

  it.each([
    ['anonymous' as const, '体验研究流程'],
    ['authenticated' as const, '进入工作台'],
  ])('keeps /welcome public for a %s visitor', async (status, action) => {
    renderRoute('/welcome', { status })

    expect(
      await screen.findByRole('heading', {
        name: /从真实困惑.*找到可研究的问题。/,
      }),
    ).toBeVisible()
    expect(screen.getByRole('link', { name: action })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/welcome')
  })

  it.each([
    ['/login', '登录'],
    ['/register', '注册'],
    ['/password-reset/reset-token-value', '重设密码'],
    ['/password-reset#token=fragment-reset-token', '重设密码'],
    ['/forgot-password', '找回密码'],
  ])('renders the public account route %s for an anonymous visitor', async (path, title) => {
    renderRoute(path)

    expect(await screen.findByRole('heading', { name: title })).toBeVisible()
  })

  it.each([
    '/app',
    '/agent',
    '/research/new?source=home',
    '/research/task-1/phenomenon',
    '/research/task-1/match',
    '/research/task-1/framework',
    '/my',
    '/settings',
    '/admin/users',
  ])('sends anonymous visitors to login while preserving %s', async (path) => {
    renderRoute(path)

    expect(await screen.findByRole('heading', { name: '登录' })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent(
      `/login?redirect=${encodeURIComponent(path)}`,
    )
  })

  it('keeps an authenticated visitor on a protected route', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      return researchWorkspaceResponse(input, '/research/task-1/phenomenon')
    }))
    renderRoute('/research/task-1/phenomenon', { status: 'authenticated' })

    expect(
      await screen.findByRole('heading', { name: '理论判断文档' }),
    ).toBeVisible()
    expect(screen.queryByRole('heading', { name: '登录' })).not.toBeInTheDocument()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/research/task-1/workspace/map')
  })

  it('waits for the session boundary before deciding on a protected route', async () => {
    renderRoute('/my', { status: 'loading' })

    expect(await screen.findByRole('status')).toHaveTextContent('正在确认登录状态')
    expect(screen.queryByRole('heading', { name: '登录' })).not.toBeInTheDocument()
  })

  it('uses a same-origin redirect after login', async () => {
    renderRoute('/login?redirect=%2Fresearch%2Ftask-1%2Fframework')

    expect(await screen.findByRole('button', { name: '登录并继续' })).toBeVisible()
    expect(screen.getByRole('link', { name: '创建账号' })).toHaveAttribute(
      'href',
      `/register?redirect=${encodeURIComponent('/research/task-1/framework')}`,
    )
  })

  it('rejects an external login redirect', async () => {
    renderRoute('/login?redirect=https%3A%2F%2Fevil.example%2Ftakeover')

    expect(await screen.findByRole('link', { name: '创建账号' })).toHaveAttribute(
      'href',
      `/register?redirect=${encodeURIComponent('/app')}`,
    )
  })

  it('rejects a malformed login redirect without crashing the page', async () => {
    renderRoute('/login?redirect=%2F%2F%5B')

    expect(await screen.findByRole('heading', { name: '登录' })).toBeVisible()
    expect(screen.getByRole('link', { name: '创建账号' })).toHaveAttribute(
      'href',
      `/register?redirect=${encodeURIComponent('/app')}`,
    )
  })

  it('preserves a protected route hash through login', async () => {
    const destination = '/research/task-1/phenomenon?source=home#evidence'
    renderRoute(destination)

    expect(await screen.findByRole('heading', { name: '登录' })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent(
      `/login?redirect=${encodeURIComponent(destination)}`,
    )
    expect(screen.getByRole('link', { name: '创建账号' })).toHaveAttribute(
      'href',
      `/register?redirect=${encodeURIComponent(destination)}`,
    )
  })

  it('returns to the protected deep link after a real login response', async () => {
    const destination = '/research/task-1/framework?from=my#methods'
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = input instanceof Request ? input : new Request(String(input))
      const url = requestUrl(input)
      if (request.method === 'GET' && url.pathname === '/api/session') {
        return new Response(
          JSON.stringify({ error: { code: 'unauthenticated', message: '请先登录。', trace_id: 'trace-1' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (request.method === 'GET') {
        return researchWorkspaceResponse(input, '/research/task-1/framework')
      }
      return new Response(JSON.stringify({
        session_id: '25b191bb-2d85-4a88-8863-2cabf506a7a8',
        status: 'active',
        version: 1,
        allowed_actions: ['logout'],
        user: { user_id: '95306bf9-194d-4677-be2d-eef4f6aa86d1', email: 'researcher@example.com', display_name: null },
        expires_at: '2026-08-14T00:00:00Z',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <MemoryRouter initialEntries={[`/login?redirect=${encodeURIComponent(destination)}`]}>
        <QueryClientProvider client={queryClient}>
          <AccountProvider>
            <AppRoutes />
            <RouteLocation />
          </AccountProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )

    fireEvent.change(await screen.findByLabelText('邮箱'), { target: { value: 'researcher@example.com' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'research-passphrase' } })
    fireEvent.click(screen.getByRole('button', { name: '登录并继续' }))

    expect(await screen.findByRole('heading', { name: '研究框架文档' })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/research/task-1/workspace/writing?from=my#methods')
  })

  it.each([1024, 390])('returns home after logging out from my research at %spx', async (width) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request
      if (request.method === 'GET' && request.url.endsWith('/api/session')) {
        return new Response(JSON.stringify({
          session_id: '25b191bb-2d85-4a88-8863-2cabf506a7a8',
          status: 'active',
          version: 1,
          allowed_actions: ['logout'],
          user: {
            user_id: '95306bf9-194d-4677-be2d-eef4f6aa86d1',
            email: 'researcher@example.com',
            display_name: null,
          },
          expires_at: '2026-08-14T00:00:00Z',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (request.method === 'GET' && request.url.endsWith('/api/account')) {
        return json({
          user_id: '95306bf9-194d-4677-be2d-eef4f6aa86d1',
          email: 'researcher@example.com',
          display_name: null,
          role: 'member',
          status: 'active',
          version: 1,
          created_at: '2026-08-01T00:00:00Z',
          is_protected_admin: false,
          preferences: {
            locale: 'zh-CN',
            timezone: 'Asia/Shanghai',
            research_updates_enabled: false,
            model_improvement_allowed: false,
            consent_policy_version: '2026-08-secondary-use-v1',
            consent_updated_at: null,
            version: 1,
          },
        })
      }
      if (request.method === 'GET' && new URL(request.url).pathname === '/api/account/credits') {
        return json({
          balance: 0, credit_limit: 0, grant_amount: 0, is_unlimited: false,
          entries: [], total_entries: 0, next_cursor: null,
        })
      }
      if (request.method === 'GET') {
        return new Response(JSON.stringify({ items: [], next_cursor: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({
        status: 'logged_out',
        version: 1,
        allowed_actions: [],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <MemoryRouter initialEntries={['/my']} useTransitions={false}>
        <QueryClientProvider client={queryClient}>
          <AccountProvider>
            <AppRoutes />
            <RouteLocation />
          </AccountProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    )

    if (width === 390) {
      fireEvent.click(await screen.findByRole('button', { name: '打开导航菜单' }))
      const drawer = screen.getByRole('dialog', { name: '群学致知功能栏' })
      fireEvent.click(await within(drawer).findByRole('button', { name: '退出登录' }))
    } else {
      fireEvent.click(await screen.findByRole('link', { name: '账户 研究者' }))
      fireEvent.click(await screen.findByRole('button', { name: '退出登录' }))
    }

    // Logout replaces the session-scoped page tree; inspect the current DOM after navigation settles.
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /从真实困惑.*找到可研究的问题。/ })).toBeVisible()
      expect(screen.getByTestId('route-location')).toHaveTextContent(/^\/$/)
    })
  })

  it('resolves a first knowledge visit to one fixed release before loading its directory', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      return request.pathname === '/api/knowledge/releases/current'
        ? json({
            content_hash: 'sha256:release-a',
            knowledge_release_id: 'release-a',
            level: 'preview',
          })
        : knowledgeResponse(input)
    })
    vi.stubGlobal('fetch', fetch)

    renderRoute('/knowledge')

    expect(await screen.findByRole('heading', { name: '本体论' })).toBeVisible()
    await waitFor(() => {
      expect(screen.getByTestId('route-location')).toHaveTextContent(
        '/knowledge?knowledge_release_id=release-a',
      )
    })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps the selected release and filters while opening an independent detail route', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => knowledgeResponse(input)))
    renderRoute('/knowledge?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5&dimension_id=D1&category_id=C001')

    const results = (await screen.findByRole('heading', { name: '条目' })).closest('section')
    if (!results) throw new Error('知识结果区域缺失')
    fireEvent.click(await within(results).findByRole('button', { name: '打开 概念' }))

    expect(screen.getByTestId('route-location')).toHaveTextContent(
      '/knowledge/D1%3AC001?knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5&dimension_id=D1&category_id=C001',
    )
  })

  it('opens a release-pinned detail and returns to the supplied research task', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      if (request.pathname === '/api/agent/conversations') return json({ items: [] })
      if (request.pathname.startsWith('/api/research-tasks/')) {
        return researchWorkspaceResponse(input, '/research/task-1/match')
      }
      return json(knowledgeDetail())
    }))
    renderRoute(
      '/knowledge/D1%3AC001?knowledge_release_id=release-a&return_to=%2Fresearch%2Ftask-1%2Fmatch',
      { status: 'authenticated' },
    )

    expect(await screen.findByText('一段真实条目正文。')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '返回研究任务' }))

    expect(await screen.findByRole('heading', { name: '理论判断文档' })).toBeVisible()
    expect(screen.getByTestId('route-location')).toHaveTextContent('/research/task-1/workspace/theory')
  })

  it('returns from a detail to a safe graph workspace context', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(knowledgeDetail())))
    const graphContext = '/knowledge/graph?knowledge_release_id=release-a&query=%E7%A4%BE%E4%BC%9A&center=D1%3AC001&pending=1'
    renderRoute(
      `/knowledge/D1%3AC001?knowledge_release_id=release-a&return_to=${encodeURIComponent(graphContext)}`,
    )

    expect(await screen.findByText('一段真实条目正文。')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '返回知识图谱' }))

    expect(screen.getByTestId('route-location')).toHaveTextContent(graphContext)
  })

  it('exposes the structural graph on the knowledge page without eagerly requesting edges', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => knowledgeResponse(input))
    vi.stubGlobal('fetch', fetch)
    renderRoute('/knowledge?knowledge_release_id=release-a')

    expect(await screen.findByRole('button', { name: '打开知识图谱' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: '知识关系图' })).not.toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('keeps reviewed relation details factual without a second graph request', async () => {
    const fetch = vi.fn(async () => json(knowledgeDetailWithRelation()))
    vi.stubGlobal('fetch', fetch)
    renderRoute('/knowledge/D1%3AC001?knowledge_release_id=release-a')

    expect(await screen.findByText('真实已审核关系。')).toBeVisible()
    expect(screen.getByRole('button', { name: '返回知识库' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: '知识关系图' })).not.toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('keeps only the theory ID in the URL when starting research from knowledge', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      if (request.pathname === '/api/knowledge/entries/D1%3AC001') {
        return json(knowledgeDetailWithTheoryProfile())
      }
      if (request.pathname === '/api/agent/conversations') return json({ items: [] })
      if (request.pathname === '/api/phenomenon-examples') return json({ items: [] })
      return json(knowledgeDetailWithTheoryProfile())
    }))
    renderRoute('/knowledge/D1%3AC001?knowledge_release_id=release-a', { status: 'authenticated' })

    fireEvent.click(await screen.findByRole('button', { name: '以此理论开始研究' }))

    await waitFor(() => {
      expect(screen.getByTestId('route-location')).toHaveTextContent(
        /^\/research\/new\?seed_theory_id=theory-social-capital$/,
      )
    })
    expect(screen.queryByText('围绕「社会资本理论」展开研究')).not.toBeInTheDocument()
  })

  it('resolves a deep knowledge entry to one fixed release before reading its detail', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const request = requestUrl(input)
      return request.pathname === '/api/knowledge/releases/current'
        ? json({
            content_hash: 'sha256:release-a',
            knowledge_release_id: 'release-a',
            level: 'preview',
          })
        : json(knowledgeDetail())
    })
    vi.stubGlobal('fetch', fetch)

    renderRoute('/knowledge/D1%3AC001')

    expect(await screen.findByText('一段真实条目正文。')).toBeVisible()
    await waitFor(() => {
      expect(screen.getByTestId('route-location')).toHaveTextContent(
        '/knowledge/D1%3AC001?knowledge_release_id=release-a',
      )
    })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

it('opens course knowledge in the library and links each topic to its original segment', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (url.pathname === '/api/shared-knowledge-bases/kb-course') return json({
      id: 'kb-course', name: '访谈方法', viewer_access: 'reader', sharing_enabled: true,
      documents: [{ id: 'doc-course', filename: '访谈.pptx', status: 'ready', size_bytes: 100,
        media_type: 'text/plain', parse_id: 'parse-course', created_at: '2026-09-08',
        knowledge_status: 'ready', index_status: 'ready', knowledge: {
          summary: '访谈方法课程', topics: [{ title: '追问', summary: '追问具体经历。', segment_ids: ['segment-course'] }], relations: [],
        } }],
    })
    if (url.pathname === '/api/shared-knowledge-bases') return json({ items: [{ id: 'kb-course', name: '访谈方法', viewer_access: 'reader', documents: [] }] })
    return knowledgeResponse(input)
  })
  renderRoute('/knowledge?scope=courses&kb_id=kb-course', { status: 'authenticated' })
  fireEvent.click(await screen.findByRole('button', { name: '查看知识点 追问' }))
  expect(await screen.findByText('追问具体经历。')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /阅读原文.*访谈.pptx/ })).toHaveAttribute('href', '/courses?kb_id=kb-course&document_id=doc-course&segment_id=segment-course')
})

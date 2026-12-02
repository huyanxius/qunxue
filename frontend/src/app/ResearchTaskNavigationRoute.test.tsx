import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ResearchTaskNavigationRoute } from './ResearchTaskNavigationRoute'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function navigation(resumePath: string) {
  return {
    adopted_theory_count: 0,
    allowed_actions: ['review_theory_candidates'],
    blocker: null,
    conversation_id: 'conversation-1',
    created_at: '2026-08-21T08:00:00Z',
    current_framework_id: null,
    current_match_run_id: 'match-1',
    current_material_intake_run_id: null,
    current_phenomenon_candidate_id: null,
    current_stage: 'theory_matching',
    current_theory_plan_id: null,
    entry_type: 'direct_input',
    knowledge_release_id: 'release-formal-1',
    next_action_label: '查看候选理论',
    phenomenon_summary: null,
    resume_path: resumePath,
    retry: null,
    seed_theory_id: null,
    seed_theory_name: null,
    source_run_id: 'run-1',
    source_turn_id: 'turn-1',
    stage_label: '匹配生成中',
    status: 'in_progress',
    task_id: 'task-1',
    updated_at: '2026-08-21T09:00:00Z',
    version: 3,
  }
}

function LocationProbe() {
  const location = useLocation()
  return <output aria-label="当前地址">{location.pathname}{location.search}</output>
}

function StageProbe() {
  const { stage } = useParams<{ stage?: string }>()
  return <h1>{stage ?? 'canonical'}</h1>
}

function NavigationControls() {
  const navigate = useNavigate()
  return (
    <>
      <button type="button" onClick={() => navigate(-1)}>返回上一页</button>
      <button type="button" onClick={() => navigate('/app?research=all')}>打开全部研究</button>
      <button type="button" onClick={() => navigate('/research/task-1/match')}>重新打开研究</button>
    </>
  )
}

function renderNavigationRoute(path: string, initialEntries = [path], stageRequiresNavigation = true) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter initialEntries={initialEntries} initialIndex={initialEntries.length - 1}>
      <QueryClientProvider client={queryClient}>
        <Routes>
          <Route path="/app" element={<h1>工作台</h1>} />
          <Route path="/research/new" element={<h1>Agent 工作区</h1>} />
          <Route path="/research/materials" element={<h1>材料工作区</h1>} />
          <Route
            path="/research/:task_id"
            element={<ResearchTaskNavigationRoute><StageProbe /></ResearchTaskNavigationRoute>}
          />
          <Route
            path="/research/:task_id/:stage"
            element={stageRequiresNavigation ? <ResearchTaskNavigationRoute><StageProbe /></ResearchTaskNavigationRoute> : <StageProbe />}
          />
        </Routes>
        <LocationProbe />
        <NavigationControls />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe('ResearchTaskNavigationRoute', () => {

  const taskId = 'aaaaaaaa-1000-4000-8000-000000000001'
  const otherTask = 'aaaaaaaa-1000-4000-8000-000000000002'
  const conversation = 'bbbbbbbb-9000-4000-8000-000000000001'
  const otherConversation = 'bbbbbbbb-9000-4000-8000-000000000002'
  const entry = `/research/${taskId}`
  const agentPath = `/research/new?conversation_id=${conversation}`
  const materialsPath = `/research/materials?task_id=${taskId}`

  function mockResume(resumePath: string, identity: {
    task_id?: string
    conversation_id?: string | null
    last_central_tool?: string
  } = {}) {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(
      JSON.stringify({ ...navigation(resumePath), task_id: taskId, conversation_id: conversation, ...identity }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  function expectSingleNavigationRead(fetchMock: ReturnType<typeof mockResume>) {
    expect(fetchMock).toHaveBeenCalledOnce()
    const request = fetchMock.mock.calls[0][0]
    expect(request).toBeInstanceOf(Request)
    expect((request as Request).method).toBe('GET')
    expect(new URL((request as Request).url).pathname).toBe(`/api/research-tasks/${taskId}/navigation`)
  }

  it.each([
    { destination: `${entry}/phenomenon`, tool: 'phenomenon', heading: 'phenomenon' },
    { destination: `${entry}/match`, tool: 'theory_matching', heading: 'match' },
    { destination: `${entry}/framework`, tool: 'framework', heading: 'framework' },
    { destination: `${entry}/method`, tool: 'method', heading: 'method' },
    { destination: agentPath, tool: 'agent', heading: 'Agent 工作区' },
    { destination: agentPath, tool: 'research_map', heading: 'Agent 工作区' },
    { destination: materialsPath, tool: 'materials', heading: '材料工作区' },
  ])('resumes $tool through its authorized destination', async ({ destination, tool, heading }) => {
    const fetchMock = mockResume(destination, { last_central_tool: tool })
    renderNavigationRoute(entry, [entry], false)

    expect(await screen.findByRole('heading', { name: heading })).toBeVisible()
    expect(screen.getByLabelText('当前地址').textContent).toBe(destination)
    expectSingleNavigationRead(fetchMock)
  })

  it.each([
    { label: 'external host', path: 'https://example.invalid/research/new', tool: 'agent' },
    { label: 'network-path host', path: '//example.invalid/research/materials', tool: 'materials' },
    { label: 'login path', path: '/login', tool: 'agent' },
    { label: 'another task legacy route', path: `/research/${otherTask}/match`, tool: 'theory_matching' },
    { label: 'another task materials', path: `/research/materials?task_id=${otherTask}`, tool: 'materials' },
    { label: 'another conversation', path: `/research/new?conversation_id=${otherConversation}`, tool: 'agent' },
    { label: 'mismatched response task', path: agentPath, task: otherTask, tool: 'agent' },
    { label: 'no conversation context', path: agentPath, conversation: null, tool: 'agent' },
    { label: 'wrong context tool', path: agentPath, tool: 'materials' },
    { label: 'unexpected extra query', path: `${agentPath}&unexpected=1`, tool: 'agent' },
    { label: 'duplicate query field', path: `${agentPath}&conversation_id=${conversation}`, tool: 'agent' },
    { label: 'trailing fragment', path: `${materialsPath}#section`, tool: 'materials' },
    { label: 'malformed conversation id', path: '/research/new?conversation_id=not-a-uuid', conversation: 'not-a-uuid', tool: 'agent' },
  ])('preserves recovery for $label', async ({ path, task, conversation: supplied, tool }) => {
    const fetchMock = mockResume(path, {
      task_id: task ?? taskId,
      conversation_id: supplied === undefined ? conversation : supplied,
      last_central_tool: tool,
    })
    renderNavigationRoute(entry, [entry], false)

    expect(await screen.findByRole('alert')).toHaveTextContent('研究进度暂时无法恢复')
    expect(screen.getByLabelText('当前地址').textContent).toBe(entry)
    expectSingleNavigationRead(fetchMock)
  })

  it('loads server navigation before rendering a canonical stage route', async () => {
    let resolveNavigation!: (response: Response) => void
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => {
      resolveNavigation = resolve
    }))
    vi.stubGlobal('fetch', fetchMock)

    renderNavigationRoute('/research/task-1/match')

    expect(screen.queryByRole('heading', { name: 'match' })).not.toBeInTheDocument()
    expect(screen.getByText('正在恢复研究进度')).toBeVisible()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())

    resolveNavigation(new Response(JSON.stringify(navigation('/research/task-1/match')), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    expect(await screen.findByRole('heading', { name: 'match' })).toBeVisible()
  })

  it('keeps an explicit stage route stable instead of jumping to the server resume path', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify(navigation('/research/task-1/match')),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )))

    renderNavigationRoute(
      '/research/task-1/framework',
      ['/app?research=all', '/research/task-1/framework'],
    )

    expect(await screen.findByRole('heading', { name: 'framework' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'match' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('当前地址')).toHaveTextContent('/research/task-1/framework')

    fireEvent.click(screen.getByRole('button', { name: '返回上一页' }))
    expect(await screen.findByRole('heading', { name: '工作台' })).toBeVisible()
  })

  it('resolves the task-only entry through the same server resume path', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify(navigation('/research/task-1/match')),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )))

    renderNavigationRoute('/research/task-1')

    expect(await screen.findByRole('heading', { name: 'match' })).toBeVisible()
    expect(screen.getByLabelText('当前地址')).toHaveTextContent('/research/task-1/match')
  })

  it('keeps retry and return actions available when navigation cannot be loaded', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'offline' } }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify(navigation('/research/task-1/match')), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    renderNavigationRoute('/research/task-1/match')

    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent('研究进度暂时无法恢复')
    expect(screen.getByRole('link', { name: '返回工作台' })).toHaveAttribute('href', '/app?research=all')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    await waitFor(() => expect(screen.getByRole('heading', { name: 'match' })).toBeVisible())
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('refuses a resume path that escapes the requested research task', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify(navigation('/research/another-task/match')),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )))

    renderNavigationRoute('/research/task-1')

    expect(await screen.findByRole('alert')).toHaveTextContent('研究进度暂时无法恢复')
    expect(screen.getByLabelText('当前地址')).toHaveTextContent('/research/task-1')
    expect(screen.queryByRole('heading', { name: 'match' })).not.toBeInTheDocument()
  })

  it('waits for fresh server navigation when a cached task is reopened from the workbench archive', async () => {
    let resolveReopenedNavigation!: (response: Response) => void
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(navigation('/research/task-1/match')), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => {
        resolveReopenedNavigation = resolve
      }))
    vi.stubGlobal('fetch', fetchMock)

    renderNavigationRoute('/research/task-1/match')
    expect(await screen.findByRole('heading', { name: 'match' })).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: '打开全部研究' }))
    expect(await screen.findByRole('heading', { name: '工作台' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '重新打开研究' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('heading', { name: 'match' })).not.toBeInTheDocument()
    expect(screen.getByText('正在恢复研究进度')).toBeVisible()

    resolveReopenedNavigation(new Response(JSON.stringify(navigation('/research/task-1/match')), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    expect(await screen.findByRole('heading', { name: 'match' })).toBeVisible()
  })
})

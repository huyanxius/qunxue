import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AgentConversation } from '../../modules/research-agent'
import { ResearchAgentConversationPage } from './ResearchAgentConversationPage'

const FIRST = 'attachment-fixture-conversation'
const COURSE = 'attachment-fixture-course'
const OLD = '先前列表里的访谈.txt'
const NEW = '刚更新的访谈.txt'
const OLD_FAILURE = '先前的列表请求失败'
type Surface = 'personal' | 'course'

function conversation(answer = '一段用于选择材料的合成对话。', surface: Surface = 'personal'): AgentConversation {
  return {
    conversation_id: FIRST,
    ...(surface === 'course' ? { reference_knowledge_base_id: COURSE } : {}),
    title: '文件选择测试',
    created_at: '2026-12-02T00:00:00Z',
    updated_at: '2026-12-02T00:00:00Z',
    turn_count: 1,
    turns: [{
      turn_id: 'fixture-turn',
      user: {
        message_id: 'fixture-user',
        role: 'user',
        content: '看看这份资料。',
        citations: [],
        sequence: 1,
        created_at: '2026-12-02T00:00:00Z',
      },
      assistant: {
        message_id: 'fixture-assistant',
        role: 'assistant',
        content: answer,
        citations: [],
        sequence: 2,
        created_at: '2026-12-02T00:00:00Z',
      },
      tool_traces: [],
      knowledge_release_id: 'fixture-release',
    }],
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function list(filename: string, materialId: string) {
  return json({
    items: [{
      material_id: materialId,
      task_id: 'attachment-fixture-task',
      filename,
      media_type: 'text/plain',
      size_bytes: 16,
      status: 'ready',
      version: 1,
      parse_version: 1,
      segment_count: 3,
      updated_at: '2026-12-02T00:00:00Z',
      error_code: null,
    }],
  })
}

interface DelayedList {
  signal: AbortSignal
  url: string
  respond: (response: Response) => void
}

function fakeTransport(surface: Surface = 'personal') {
  const pending: DelayedList[] = []
  const submitted: string[] = []
  const writes: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(new URL(String(input), 'http://localhost'), init)
    const url = new URL(request.url)
    if (request.method !== 'GET') writes.push(request.method + ' ' + url.pathname)
    if (url.pathname === '/api/agent/materials') {
      // The delayed adapter intentionally ignores abort, so stale-write safety
      // does not depend on the transport stopping a response already queued.
      return new Promise<Response>(respond => pending.push({ signal: request.signal, url: url.pathname + url.search, respond }))
    }
    if (url.pathname === '/api/agent/conversations') {
      const current = conversation(undefined, surface)
      return json({ items: [{ conversation_id: FIRST, title: current.title, updated_at: current.updated_at, turn_count: 1 }] })
    }
    if (url.pathname === '/api/agent/conversations/' + FIRST) return json(conversation(undefined, surface))
    if (url.pathname === '/api/agent/turns' && request.method === 'POST') {
      submitted.push(await request.text())
      const completed = { conversation: conversation('合成回答已收到附件。', surface), knowledge_release_id: 'fixture-release' }
      return new Response('event: turn_completed\ndata: ' + JSON.stringify(completed) + '\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }
    return json({ code: 'not_found' }, 404)
  }))
  return { pending, submitted, writes }
}

function mount(surface: Surface, userId = 'attachment-fixture-account') {
  const path = surface === 'course'
    ? '/courses?kb_id=' + COURSE + '&conversation_id=' + FIRST
    : '/agent?conversation_id=' + FIRST
  return render(<MemoryRouter initialEntries={[path]}>
    <ResearchAgentConversationPage
      userId={userId}
      embedded={surface === 'course'}
      conversationId={surface === 'course' ? FIRST : undefined}
      referenceKnowledgeBaseId={surface === 'course' ? COURSE : undefined}
      composerAriaLabel={surface === 'course' ? '结合课程资料提问' : undefined}
    />
  </MemoryRouter>)
}

async function openPicker() {
  fireEvent.click(await screen.findByRole('button', { name: '添加研究材料' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '从研究材料添加' }))
  return screen.findByRole('dialog', { name: '选择本轮材料' })
}

async function emit(request: DelayedList, response: Response) {
  await act(async () => request.respond(response))
}

function verifyFreshPicker() {
  const picker = screen.getByRole('dialog', { name: '选择本轮材料' })
  expect(within(picker).getByRole('checkbox', { name: NEW })).toBeVisible()
  expect(within(picker).queryByRole('checkbox', { name: OLD })).not.toBeInTheDocument()
  expect(screen.queryByText(OLD_FAILURE)).not.toBeInTheDocument()
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
  window.localStorage.clear()
})

describe('conversation attachment picker lifecycle', () => {
  it.each([
    ['personal', 'success'], ['personal', 'failure'],
    ['course', 'success'], ['course', 'failure'],
  ] as const)('keeps the current %s picker after a late %s for the closed one', async (surface, terminal) => {
    const { pending, writes } = fakeTransport(surface)
    mount(surface)
    await screen.findByText('一段用于选择材料的合成对话。')
    await openPicker()
    await waitFor(() => expect(pending).toHaveLength(1))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '选择本轮材料' })).not.toBeInTheDocument()
    await openPicker()
    await waitFor(() => expect(pending).toHaveLength(2))
    await emit(pending[1], list(NEW, 'fresh-material'))
    verifyFreshPicker()

    const oldResponse = terminal === 'success'
      ? list(OLD, 'old-material')
      : json({ code: 'service_unavailable', message: OLD_FAILURE }, 503)
    await emit(pending[0], oldResponse)
    verifyFreshPicker()
    expect(pending[0].signal.aborted).toBe(true)
    expect(pending[1].signal.aborted).toBe(false)
    expect(writes).toEqual([])
  })

  it('ignores an old picker failure after starting a new conversation', async () => {
    const { pending, writes } = fakeTransport()
    mount('personal')
    await screen.findByText('一段用于选择材料的合成对话。')
    await openPicker()
    await waitFor(() => expect(pending).toHaveLength(1))
    const historyRail = screen.getByRole('region', { name: 'Agent 对话记录' })
    fireEvent.click(within(historyRail).getByRole('button', { name: '开始新对话' }))
    expect(screen.queryByRole('dialog', { name: '选择本轮材料' })).not.toBeInTheDocument()
    await openPicker()
    await waitFor(() => expect(pending).toHaveLength(2))
    await emit(pending[1], list(NEW, 'fresh-material'))
    await emit(pending[0], json({ code: 'service_unavailable', message: OLD_FAILURE }, 503))
    verifyFreshPicker()
    expect(pending[0].signal.aborted).toBe(true)
    expect(writes).toEqual([])
  })

  it('cancels the old session read on unmount and leaves the next account view intact', async () => {
    const { pending } = fakeTransport()
    const signedIn = mount('personal')
    await screen.findByText('一段用于选择材料的合成对话。')
    await openPicker()
    await waitFor(() => expect(pending).toHaveLength(1))
    signedIn.unmount()

    mount('personal', 'attachment-fixture-next-account')
    await screen.findByText('一段用于选择材料的合成对话。')
    await openPicker()
    await waitFor(() => expect(pending).toHaveLength(2))
    await emit(pending[1], list(NEW, 'fresh-material'))
    await emit(pending[0], list(OLD, 'old-material'))
    verifyFreshPicker()
    expect(pending[0].signal.aborted).toBe(true)
  })

  it('does not end the new loading state when only the closed request has returned', async () => {
    const { pending } = fakeTransport()
    mount('personal')
    await screen.findByText('一段用于选择材料的合成对话。')
    await openPicker()
    await waitFor(() => expect(pending).toHaveLength(1))
    fireEvent.keyDown(document, { key: 'Escape' })
    const picker = await openPicker()
    await waitFor(() => expect(pending).toHaveLength(2))
    await emit(pending[0], list(OLD, 'old-material'))
    expect(within(picker).getByText('正在加载文件…')).toBeVisible()
    expect(within(picker).queryByRole('checkbox', { name: OLD })).not.toBeInTheDocument()
    await emit(pending[1], list(NEW, 'fresh-material'))
    verifyFreshPicker()
  })

  it('still shows an error and closes when the current request really fails', async () => {
    const { pending } = fakeTransport()
    mount('personal')
    await screen.findByText('一段用于选择材料的合成对话。')
    await openPicker()
    await waitFor(() => expect(pending).toHaveLength(1))
    await emit(pending[0], json({ code: 'service_unavailable', message: '当前列表加载失败' }, 503))
    expect(screen.queryByRole('dialog', { name: '选择本轮材料' })).not.toBeInTheDocument()
    expect(screen.getByText('当前列表加载失败')).toBeVisible()
  })

  it.each(['personal', 'course', 'new-conversation'] as const)('keeps ordinary %s selection and outgoing material ids', async (scope) => {
    const surface = scope === 'course' ? 'course' : 'personal'
    const { pending, submitted, writes } = fakeTransport(surface)
    mount(surface)
    await screen.findByText('一段用于选择材料的合成对话。')
    if (scope === 'new-conversation') {
      const historyRail = screen.getByRole('region', { name: 'Agent 对话记录' })
      fireEvent.click(within(historyRail).getByRole('button', { name: '开始新对话' }))
    }
    expect(writes).toEqual([])
    const picker = await openPicker()
    await waitFor(() => expect(pending).toHaveLength(1))
    await emit(pending[0], list(NEW, 'selected-material'))
    expect(pending[0].url).toBe('/api/agent/materials?offset=0&limit=100')
    fireEvent.click(within(picker).getByRole('checkbox', { name: NEW }))
    fireEvent.click(within(picker).getByRole('button', { name: '完成' }))
    const composer = screen.getByRole('textbox', { name: surface === 'course' ? '结合课程资料提问' : '问社会学 Agent' })
    fireEvent.change(composer, { target: { value: '请根据附件整理要点。' } })
    fireEvent.submit(composer.closest('form') as HTMLFormElement)
    await waitFor(() => expect(submitted).toHaveLength(1))
    const payload = JSON.parse(submitted[0])
    expect(payload).toMatchObject({ message: '请根据附件整理要点。', material_ids: ['selected-material'] })
    if (surface === 'course') expect(payload.reference_knowledge_base_id).toBe(COURSE)
    expect(payload.conversation_id).toBe(scope === 'new-conversation' ? null : FIRST)
    expect(writes).toEqual(['POST /api/agent/turns'])
  })
})

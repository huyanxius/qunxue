import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { ResearchAgentConversationPage } from './ResearchAgentConversationPage'

const conversationId = 'motion-fixture'
const stamp = '2026-12-02T00:00:00Z'
const question = '请继续比较两组材料。'
const originalAnswer = '这里保留以前读过的一段。'
const firstDelta = '第一段正常返回。'
const secondDelta = '第二段继续返回。'
const makeTurn = (n: number, input: string, output: string) => ({
  turn_id: String(n),
  user: { message_id: 'input-' + n, role: 'user', content: input, citations: [], sequence: 2 * n - 1, created_at: stamp },
  assistant: { message_id: 'reply-' + n, role: 'assistant', content: output, citations: [], sequence: 2 * n, created_at: stamp },
  tool_traces: [],
})
const conversation = {
  conversation_id: conversationId, title: '用于本地验证的会话', created_at: stamp, updated_at: stamp,
  turn_count: 1, turns: [makeTurn(1, '先前的问题', originalAnswer)], unfinished_runs: [],
}

const scrollDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')

function mount(initialReduced: boolean) {
  let reduced = initialReduced
  const motion = new EventTarget()
  Object.defineProperty(motion, 'matches', { get: () => reduced })
  vi.stubGlobal('matchMedia', (query: string) => query === '(prefers-reduced-motion: reduce)'
    ? motion : Object.assign(new EventTarget(), { matches: false }))
  const transcriptScroll = vi.fn<(options?: ScrollIntoViewOptions) => void>()
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true, value(this: Element, options?: ScrollIntoViewOptions) {
      if (this.parentElement?.classList.contains('new-research__transcript')
        && this === this.parentElement.lastElementChild) transcriptScroll(options)
    },
  })
  let writer!: ReadableStreamDefaultController<Uint8Array>
  let streamClosed = false
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => { writer = controller },
    cancel: () => { streamClosed = true },
  })
  const sends: { path: string; method: string; body: unknown; key: string | null }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(new URL(String(input), 'http://localhost'), init)
    const path = new URL(request.url).pathname
    if (path === '/api/agent/conversations/' + conversationId) return Response.json(conversation)
    if (path === '/api/agent/turns' && request.method === 'POST') {
      sends.push({ path, method: request.method, body: await request.json(), key: request.headers.get('idempotency-key') })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    return Response.json({ items: [] })
  }))
  render(
    <MemoryRouter initialEntries={['/agent?conversation_id=' + conversationId]}>
      <ResearchAgentConversationPage userId="local-motion-fixture" />
    </MemoryRouter>,
  )
  return {
    transcriptScroll, sends,
    setMotion: (value: boolean) => { reduced = value; motion.dispatchEvent(new Event('change')) },
    emit: (name: string, payload: Record<string, unknown>) => {
      writer.enqueue(new TextEncoder().encode('event: ' + name + '\ndata: ' + JSON.stringify(payload) + '\n\n'))
    },
    close: () => { if (!streamClosed) { streamClosed = true; writer.close() } },
  }
}

afterEach(() => {
  cleanup()
  if (scrollDescriptor) Object.defineProperty(Element.prototype, 'scrollIntoView', scrollDescriptor)
  else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
  window.localStorage.clear()
})

it.each([
  [false, 'smooth'],
  [true, 'instant'],
] as const)('opens the saved conversation using the current motion policy (%s)', async (reduced, behavior) => {
  const { transcriptScroll, sends, close } = mount(reduced)
  try {
    expect(await screen.findByText(originalAnswer)).toBeVisible()
    await waitFor(() => expect(transcriptScroll).toHaveBeenLastCalledWith({ behavior, block: 'nearest' }))
    expect(sends).toEqual([])
  } finally {
    close()
  }
})

it('uses the latest setting on the next streamed text without starting a follow when only the setting changes', async () => {
  const fixture = mount(false)
  const { transcriptScroll, sends } = fixture
  try {
    expect(await screen.findByText(originalAnswer)).toBeVisible()
    const surface = screen.getByRole('region', { name: '社会学 Agent 对话' })
    const field = within(surface).getByRole('textbox', { name: '问社会学 Agent' })
    fireEvent.change(field, { target: { value: question } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(sends).toHaveLength(1))
    expect(sends[0]).toMatchObject({
      method: 'POST', path: '/api/agent/turns',
      body: { conversation_id: conversationId, message: question, mode: 'standard' },
      key: expect.any(String),
    })
    await act(async () => fixture.emit('turn_started', { conversation_id: conversationId, run_id: 'local-motion-run' }))
    transcriptScroll.mockClear()
    await act(async () => fixture.setMotion(true))
    expect(transcriptScroll).not.toHaveBeenCalled()
    await act(async () => fixture.emit('assistant_delta', { delta: firstDelta + '\n\n' }))
    expect(await screen.findByText(firstDelta)).toBeVisible()
    expect(transcriptScroll).toHaveBeenLastCalledWith({ behavior: 'instant', block: 'nearest' })

    transcriptScroll.mockClear()
    await act(async () => fixture.setMotion(false))
    expect(transcriptScroll).not.toHaveBeenCalled()
    await act(async () => fixture.emit('assistant_delta', { delta: secondDelta }))
    expect(await screen.findByText(secondDelta)).toBeVisible()
    expect(transcriptScroll).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'nearest' })

    await act(async () => fixture.emit('turn_completed', { conversation: {
      ...conversation, turn_count: 2, turns: [...conversation.turns, makeTurn(2, question, firstDelta + '\n\n' + secondDelta)],
    } }))
    await waitFor(() => expect(field).toBeEnabled())
    expect(screen.getByText(secondDelta)).toBeVisible()
    expect(sends).toHaveLength(1)
  } finally {
    fixture.close()
  }
})


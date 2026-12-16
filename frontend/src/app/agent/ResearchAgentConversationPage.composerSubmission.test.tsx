import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { ResearchAgentConversationPage } from './ResearchAgentConversationPage'

const TASK = 'composer-fixture-task'
const CONVERSATION = 'composer-fixture-conversation'
const MATERIAL = 'composer-fixture-material'
const FILENAME = '课堂访谈.txt'
const QUESTION = '只根据选中的访谈回答。'
const ANSWER = '这是本地合成回答。'
const stamp = '2026-12-02T00:00:00Z'
type Surface = 'personal' | 'course'
type Send = { body: Record<string, unknown>; key: string | null }

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function latch() {
  let open!: () => void
  const wait = new Promise<void>((resolve) => { open = resolve })
  return { open, wait }
}

function transport({ holdUpload = false, holdTurn = false } = {}) {
  const upload = latch()
  const running = latch()
  const sent: Send[] = []
  let ready = false
  let uploads = 0
  function material() {
    return {
      material_id: MATERIAL, task_id: TASK, filename: FILENAME, media_type: 'text/plain', size_bytes: 21,
      status: ready ? 'ready' : 'processing', version: 1, parse_version: ready ? 1 : null,
      segment_count: ready ? 1 : 0, updated_at: stamp, error_code: null,
      ingestion_status: ready ? 'ready' : 'queued', ingestion_job_id: ready ? null : 'fixture-ingestion',
    }
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(new URL(String(input), 'http://localhost'), init)
    const path = new URL(request.url).pathname
    if (path === '/api/agent/material-context' && request.method === 'POST') {
      return json({ task_id: TASK, conversation_id: CONVERSATION })
    }
    if (path === '/api/research-tasks/' + TASK + '/materials' && request.method === 'POST') {
      uploads += 1
      if (holdUpload) await upload.wait
      return json(material(), 201)
    }
    if (path === '/api/research-tasks/' + TASK + '/materials/' + MATERIAL) return json(material())
    if (path !== '/api/agent/turns' || request.method !== 'POST') return json({ items: [] })
    const body = await request.json() as Record<string, unknown>
    sent.push({ body, key: request.headers.get('idempotency-key') })
    if (holdTurn) await running.wait
    const completed = {
      conversation: {
        conversation_id: CONVERSATION, title: QUESTION, created_at: stamp, updated_at: stamp, turn_count: 1,
        turns: [{
          turn_id: 'composer-turn',
          user: { message_id: 'composer-user', role: 'user', content: body.message, citations: [], sequence: 1, created_at: stamp },
          assistant: { message_id: 'composer-assistant', role: 'assistant', content: ANSWER, citations: [], sequence: 2, created_at: stamp },
          tool_traces: [],
        }],
      },
      knowledge_release_id: 'composer-fixture-release',
    }
    return new Response('event: turn_completed\ndata: ' + JSON.stringify(completed) + '\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }))
  return { sent, uploads: () => uploads, makeReady: () => { ready = true }, releaseUpload: upload.open, finishTurn: running.open }
}

async function page(surface: Surface) {
  const personal = surface === 'personal'
  const { container } = render(<MemoryRouter initialEntries={[personal ? '/agent' : '/courses?kb_id=composer-fixture-course']}>
    <ResearchAgentConversationPage userId="composer-fixture-user" embedded={!personal}
      referenceKnowledgeBaseId={personal ? undefined : 'composer-fixture-course'}
      composerAriaLabel={personal ? undefined : '结合课程资料提问'} />
  </MemoryRouter>)
  const agent = personal ? await screen.findByRole('region', { name: '社会学 Agent 对话' })
    : await screen.findByRole('complementary', { name: '研究 Agent 对话栏' })
  const field = within(agent).getByRole('textbox', { name: personal ? '问社会学 Agent' : '结合课程资料提问' })
  const send = () => within(agent).getByRole('button', { name: '发送给社会学 Agent' })
  const uploadFile = () => fireEvent.change(container.querySelector('input[type=file]')!, {
    target: { files: [new File(['本地合成访谈'], FILENAME, { type: 'text/plain' })] },
  })
  return { agent, field, send, uploadFile }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
  window.localStorage.clear()
})

it.each([['personal', 'keyboard'], ['course', 'mouse']] as const)(
  'preserves a queued attachment draft in the %s composer and sends once by %s when ready',
  async (surface, method) => {
    const net = transport()
    const { agent, field, send, uploadFile } = await page(surface)
    uploadFile()
    expect(await within(agent).findByText('等待解析')).toBeVisible()
    fireEvent.change(field, { target: { value: QUESTION } })
    expect(send()).toBeDisabled()
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    expect(net.sent).toEqual([])
    expect(field).toHaveValue(QUESTION)
    expect(within(agent).getByRole('button', { name: '移除附件 ' + FILENAME })).toBeVisible()

    net.makeReady()
    expect(await within(agent).findByText('已添加', {}, { timeout: 2600 })).toBeVisible()
    expect(send()).toBeEnabled()
    if (method === 'keyboard') fireEvent.keyDown(field, { key: 'Enter' })
    else fireEvent.click(send())
    expect(await within(agent).findByText(ANSWER)).toBeVisible()
    expect(net.sent).toHaveLength(1)
    expect(net.sent[0].body).toMatchObject({
      message: QUESTION, material_ids: [MATERIAL], mode: 'standard', conversation_id: CONVERSATION,
      reference_knowledge_base_id: surface === 'personal' ? null : 'composer-fixture-course',
    })
    expect(net.sent[0].key).toBeTruthy()
  },
)

it('holds a typed question while its selected file is still uploading', async () => {
  const net = transport({ holdUpload: true })
  const { agent, field, send, uploadFile } = await page('personal')
  fireEvent.change(field, { target: { value: QUESTION } })
  expect(send()).toBeEnabled()
  uploadFile()
  await waitFor(() => expect(net.uploads()).toBe(1))
  expect(send()).toBeDisabled()
  await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
  expect(net.sent).toEqual([])
  expect(field).toHaveValue(QUESTION)
  net.releaseUpload()
  expect(await within(agent).findByText('等待解析')).toBeVisible()
  expect(field).toHaveValue(QUESTION)
  expect(net.sent).toEqual([])
})

it('keeps composition and Shift+Enter local and does not duplicate an in-flight unbound question', async () => {
  const net = transport({ holdTurn: true })
  const { agent, field, send } = await page('personal')
  fireEvent.change(field, { target: { value: QUESTION } })
  expect(send()).toBeEnabled()
  expect(fireEvent.keyDown(field, { key: 'Enter', isComposing: true })).toBe(true)
  expect(fireEvent.keyDown(field, { key: 'Enter', shiftKey: true })).toBe(true)
  expect(field).toHaveValue(QUESTION)
  expect(net.sent).toEqual([])

  fireEvent.keyDown(field, { key: 'Enter' })
  await waitFor(() => expect(net.sent).toHaveLength(1))
  expect(field).toBeDisabled()
  await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
  expect(net.sent).toHaveLength(1)
  expect(net.sent[0].body).toMatchObject({ message: QUESTION, material_ids: [], conversation_id: null, mode: 'standard' })
  expect(net.sent[0].key).toBeTruthy()
  net.finishTurn()
  expect(await within(agent).findByText(ANSWER)).toBeVisible()
})

it.each(['personal', 'course'] as const)('never submits the restored draft on the same pre-header stop click in %s', async (surface) => {
  const net = transport({ holdTurn: true })
  const { agent, field, send } = await page(surface)
  fireEvent.change(field, { target: { value: QUESTION } })
  fireEvent.keyDown(field, { key: 'Enter' })
  await waitFor(() => expect(net.sent).toHaveLength(1))

  // The button can switch back to type=submit before native click activation ends.
  const stop = within(agent).getByRole('button', { name: '停止生成' })
  expect(fireEvent.click(stop)).toBe(false)
  expect(field).toBeEnabled()
  expect(field).toHaveValue(QUESTION)
  await act(async () => { net.finishTurn() })
  expect(net.sent).toHaveLength(1)
  expect(within(agent).queryByText(ANSWER)).not.toBeInTheDocument()
  expect(send()).toBeEnabled()

  fireEvent.click(send())
  expect(await within(agent).findByText(ANSWER)).toBeVisible()
  expect(net.sent).toHaveLength(2)
  expect(net.sent[1]).toEqual(net.sent[0])
})

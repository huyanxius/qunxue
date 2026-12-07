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

interface DelayedResponse {
  signal: AbortSignal
  url: string
  respond: (response: Response) => void
}

interface DelayedUpload extends DelayedResponse {
  body: string
  requestKey: string | null
}

const FIRST_TASK = 'attachment-task-original'
const NEXT_TASK = 'attachment-task-new'
const NEXT_CONVERSATION = 'attachment-conversation-new'
const UPLOAD_ERROR = '这份上传的材料为空'

function fakeTransport(surface: Surface = 'personal', deferOriginalContext = false) {
  const pending: DelayedResponse[] = []
  const pendingContexts: DelayedResponse[] = []
  const pendingUploads: DelayedUpload[] = []
  const pendingDetails: DelayedResponse[] = []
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
    if (url.pathname === '/api/agent/material-context' && request.method === 'POST') {
      const { conversation_id } = await request.json()
      if (conversation_id === FIRST && deferOriginalContext) {
        return new Promise<Response>(respond => pendingContexts.push({ signal: request.signal, url: url.pathname, respond }))
      }
      return json(conversation_id === FIRST
        ? { conversation_id: FIRST, task_id: FIRST_TASK }
        : { conversation_id: NEXT_CONVERSATION, task_id: NEXT_TASK })
    }
    if (url.pathname.startsWith('/api/research-tasks/') && url.pathname.endsWith('/materials') && request.method === 'POST') {
      const body = await request.text()
      const requestKey = request.headers.get('Idempotency-Key')
      return new Promise<Response>(respond => pendingUploads.push({ signal: request.signal, url: url.pathname, body, requestKey, respond }))
    }
    if (request.method === 'GET' && /^\/api\/research-tasks\/[^/]+\/materials\/[^/]+$/.test(url.pathname)) {
      return new Promise<Response>(respond => pendingDetails.push({ signal: request.signal, url: url.pathname, respond }))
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
  return { pending, pendingContexts, pendingUploads, pendingDetails, submitted, writes }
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

async function emit(request: DelayedResponse, response: Response) {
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

function uploadResult(filename: string, materialId: string, taskId: string) {
  return json({
    material_id: materialId,
    task_id: taskId,
    filename,
    media_type: 'text/plain',
    size_bytes: 16,
    status: 'ready',
    version: 1,
    parse_version: 1,
    segment_count: 1,
    updated_at: '2026-12-02T00:00:00Z',
    error_code: null,
    ingestion_status: 'ready',
  }, 201)
}

const addMaterial = () => screen.getByRole('button', { name: '添加研究材料' })
const sendQuestion = () => screen.getByRole('button', { name: '发送给社会学 Agent' })
const history = () => within(screen.getByRole('region', { name: 'Agent 对话记录' }))

async function chooseUpload(container: HTMLElement, ...names: string[]) {
  expect(addMaterial()).toBeEnabled()
  fireEvent.click(addMaterial())
  fireEvent.click(await screen.findByRole('menuitem', { name: '上传文件' }))
  const input = container.querySelector<HTMLInputElement>('.research-agent-composer__file-input')
  expect(input).not.toBeNull()
  fireEvent.change(input!, {
    target: { files: names.map(name => new File(['synthetic field notes'], name, { type: 'text/plain' })) },
  })
}

describe('conversation attachment upload lifecycle', () => {
  it.each(['success', 'failure'] as const)('lets the new conversation upload and send while discarding the old upload %s in its composer', async terminal => {
    const { pendingUploads, submitted, writes } = fakeTransport()
    const { container } = mount('personal')
    await screen.findByText('一段用于选择材料的合成对话。')
    await chooseUpload(container, 'old-upload.txt', 'old-not-started.txt')
    await waitFor(() => expect(pendingUploads).toHaveLength(1))
    expect(screen.getByText('正在上传…')).toBeVisible()
    expect(addMaterial()).toBeDisabled()

    fireEvent.click(history().getByRole('button', { name: '开始新对话' }))
    fireEvent.change(screen.getByRole('textbox', { name: '问社会学 Agent' }), {
      target: { value: '请根据新对话的附件整理要点。' },
    })
    expect(addMaterial()).toBeEnabled()
    expect(sendQuestion()).toBeEnabled()
    expect(screen.queryByText('正在上传…')).not.toBeInTheDocument()

    await chooseUpload(container, 'new-upload.txt')
    await waitFor(() => expect(pendingUploads).toHaveLength(2))
    const [original, current] = pendingUploads
    expect(original.body).toContain('old-upload.txt')
    expect(current.body).toContain('new-upload.txt')
    expect(original.signal.aborted).toBe(false)
    expect(original.requestKey).toBeTruthy()
    expect(current.requestKey).toBeTruthy()
    expect(current.requestKey).not.toBe(original.requestKey)
    await emit(original, terminal === 'success'
      ? uploadResult('old-upload.txt', 'old-upload', FIRST_TASK)
      : json({ code: 'no_extractable_text', message: UPLOAD_ERROR }, 422))

    expect(screen.getByText('正在上传…')).toBeVisible()
    expect(addMaterial()).toBeDisabled()
    expect(sendQuestion()).toBeDisabled()
    expect(screen.queryByText('old-upload.txt')).not.toBeInTheDocument()
    expect(screen.queryByText(UPLOAD_ERROR)).not.toBeInTheDocument()
    expect(pendingUploads).toHaveLength(2)

    await emit(current, uploadResult('new-upload.txt', 'only-new-upload', NEXT_TASK))
    expect(await screen.findByText('new-upload.txt')).toBeVisible()
    expect(sendQuestion()).toBeEnabled()
    fireEvent.click(sendQuestion())
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(JSON.parse(submitted[0])).toMatchObject({
      conversation_id: NEXT_CONVERSATION, material_ids: ['only-new-upload'],
    })
    expect(writes).toEqual([
      'POST /api/agent/material-context', 'POST /api/research-tasks/' + FIRST_TASK + '/materials',
      'POST /api/agent/material-context', 'POST /api/research-tasks/' + NEXT_TASK + '/materials',
      'POST /api/agent/turns',
    ])
  })

  it('does not accept an upload from a previous visit to the same saved conversation', async () => {
    const { pendingUploads } = fakeTransport()
    const { container } = mount('personal')
    await screen.findByText('一段用于选择材料的合成对话。')
    await chooseUpload(container, 'previous-visit.txt')
    await waitFor(() => expect(pendingUploads).toHaveLength(1))
    fireEvent.click(history().getByRole('button', { name: '开始新对话' }))
    fireEvent.click(history().getByRole('button', { name: '文件选择测试' }))
    await screen.findByText('一段用于选择材料的合成对话。')
    expect(addMaterial()).toBeEnabled()
    await emit(pendingUploads[0], uploadResult('previous-visit.txt', 'previous-visit', FIRST_TASK))
    expect(screen.queryByText('previous-visit.txt')).not.toBeInTheDocument()
    await chooseUpload(container, 'current-visit.txt')
    await waitFor(() => expect(pendingUploads).toHaveLength(2))
    await emit(pendingUploads[1], uploadResult('current-visit.txt', 'current-visit', FIRST_TASK))
    expect(await screen.findByText('current-visit.txt')).toBeVisible()
    expect(pendingUploads[0].url).toBe(pendingUploads[1].url)
  })

  it('does not start the old file upload when context preparation returns after the switch', async () => {
    const { pendingContexts, pendingUploads, writes } = fakeTransport('personal', true)
    const { container } = mount('personal')
    await screen.findByText('一段用于选择材料的合成对话。')
    await chooseUpload(container, 'old-not-started.txt')
    await waitFor(() => expect(pendingContexts).toHaveLength(1))
    expect(pendingUploads).toHaveLength(0)
    fireEvent.click(history().getByRole('button', { name: '开始新对话' }))
    await chooseUpload(container, 'new-upload.txt')
    await waitFor(() => expect(pendingUploads).toHaveLength(1))
    await emit(pendingContexts[0], json({ conversation_id: FIRST, task_id: FIRST_TASK }))
    expect(screen.getByText('正在上传…')).toBeVisible()
    expect(pendingContexts[0].signal.aborted).toBe(false)
    expect(writes).toEqual([
      'POST /api/agent/material-context',
      'POST /api/agent/material-context',
      'POST /api/research-tasks/' + NEXT_TASK + '/materials',
    ])
    await emit(pendingUploads[0], uploadResult('new-upload.txt', 'new-upload', NEXT_TASK))
    expect(await screen.findByText('new-upload.txt')).toBeVisible()
  })

  it('still shows a current upload error and permits an explicit same-file retry', async () => {
    const { pendingUploads, writes } = fakeTransport()
    const { container } = mount('personal')
    await screen.findByText('一段用于选择材料的合成对话。')
    await chooseUpload(container, 'retry-upload.txt')
    await waitFor(() => expect(pendingUploads).toHaveLength(1))
    await emit(pendingUploads[0], json({ code: 'no_extractable_text', message: UPLOAD_ERROR }, 422))
    expect(await screen.findByText(UPLOAD_ERROR)).toBeVisible()
    expect(addMaterial()).toBeEnabled()
    expect(pendingUploads).toHaveLength(1)
    await chooseUpload(container, 'retry-upload.txt')
    await waitFor(() => expect(pendingUploads).toHaveLength(2))
    await emit(pendingUploads[1], uploadResult('retry-upload.txt', 'retry-upload', FIRST_TASK))
    expect(await screen.findByText('retry-upload.txt')).toBeVisible()
    expect(screen.queryByText(UPLOAD_ERROR)).not.toBeInTheDocument()
    expect(writes).toEqual([
      'POST /api/agent/material-context',
      'POST /api/research-tasks/' + FIRST_TASK + '/materials',
      'POST /api/research-tasks/' + FIRST_TASK + '/materials',
    ])
  })
})

const WAITING_FILE = '同一份附件.txt'
const WAITING_ID = 'waiting-for-parse'
const FIRST_OBSERVATION = '2026-12-02T04:00:00Z'
const SETTLED_OBSERVATION = '2026-12-02T04:00:02Z'

function observedAttachment(
  phase: 'queued' | 'ready' | 'failed',
  updatedAt = phase === 'queued' ? FIRST_OBSERVATION : SETTLED_OBSERVATION,
  overrides: Record<string, unknown> = {},
) {
  return {
    material_id: WAITING_ID,
    task_id: FIRST_TASK,
    filename: WAITING_FILE,
    media_type: 'text/plain',
    size_bytes: 16,
    status: phase === 'queued' ? 'processing' : phase,
    version: 1,
    parse_version: phase === 'ready' ? 1 : null,
    segment_count: phase === 'ready' ? 2 : 0,
    updated_at: updatedAt,
    error_code: phase === 'failed' ? 'no_extractable_text' : null,
    ingestion_job_id: 'waiting-attachment-job',
    ingestion_status: phase,
    ...overrides,
  }
}

describe('the current picker and selected attachment share the same parsing observation', () => {
  async function showWaitingAttachment() {
    const transport = fakeTransport()
    const { container } = mount('personal')
    await screen.findByText('一段用于选择材料的合成对话。')
    await chooseUpload(container, WAITING_FILE)
    await waitFor(() => expect(transport.pendingUploads).toHaveLength(1))
    await emit(transport.pendingUploads[0], json(observedAttachment('queued'), 201))
    fireEvent.change(screen.getByRole('textbox', { name: '问社会学 Agent' }), { target: { value: '概括合成附件。' } })
    const picker = await openPicker()
    await waitFor(() => expect(transport.pending).toHaveLength(1))
    expect(sendQuestion()).toBeDisabled()
    return { ...transport, picker, container }
  }

  it.each([
    ['ready', '可检索', '已添加'],
    ['failed', '解析失败，请先在材料库重试', '解析失败'],
  ] as const)('updates the existing selector when parsing becomes %s without a re-open', async (phase, menuStatus, chipStatus) => {
    const { pending, pendingDetails, writes, picker, container } = await showWaitingAttachment()
    const another = { ...observedAttachment('ready'), material_id: 'other', filename: '其它正常的材料.txt' }
    await emit(pending[0], json({ items: [another, observedAttachment('queued')] }))
    const choices = within(picker)
    const row = choices.getByRole('checkbox', { name: /同一份附件/ })
    const search = choices.getByRole('searchbox', { name: '搜索文件' })
    act(() => search.focus())
    expect(row).toBeDisabled()
    expect(row).toBeChecked()
    expect(choices.getByText('等待解析，暂时不能附加')).toBeVisible()
    await waitFor(() => expect(pendingDetails).toHaveLength(1), { timeout: 3200 })
    await emit(pendingDetails[0], json(observedAttachment(phase, phase === 'failed' ? FIRST_OBSERVATION : undefined)))
    const attachment = within(container.querySelector('.research-agent-composer__attachments') as HTMLElement)
    expect(attachment.getByText(chipStatus)).toBeVisible()
    expect(within(row.closest('label')!).getByText(menuStatus)).toBeVisible()
    expect(choices.getAllByRole('checkbox')).toEqual([choices.getByRole('checkbox', { name: '其它正常的材料.txt' }), row])
    expect(search).toHaveFocus()
    expect(row).toBeChecked()
    if (phase === 'ready') {
      expect(row).toBeEnabled()
      expect(sendQuestion()).toBeEnabled()
      fireEvent.click(row)
      expect(row).not.toBeChecked()
      fireEvent.click(row)
      expect(row).toBeChecked()
    } else {
      expect(row).toBeDisabled()
      expect(sendQuestion()).toBeDisabled()
    }
    expect(pending).toHaveLength(1)
    expect(pendingDetails).toHaveLength(1)
    expect(writes).toEqual(['POST /api/agent/material-context', 'POST /api/research-tasks/' + FIRST_TASK + '/materials'])
  })

  it('keeps the new ready observation when the list fetched earlier responds last', async () => {
    const { pending, pendingDetails, writes, picker } = await showWaitingAttachment()
    await waitFor(() => expect(pendingDetails).toHaveLength(1), { timeout: 3200 })
    await emit(pendingDetails[0], json(observedAttachment('ready')))
    expect(sendQuestion()).toBeEnabled()
    const choices = within(picker)
    expect(choices.getByText('正在加载文件…')).toBeVisible()
    await emit(pending[0], json({ items: [observedAttachment('queued')] }))
    expect(choices.getByRole('checkbox', { name: WAITING_FILE })).toBeEnabled()
    expect(choices.getByText('可检索')).toBeVisible()
    expect(pending).toHaveLength(1)
    expect(pendingDetails).toHaveLength(1)
    expect(writes).toHaveLength(2)
  })

  it('preserves a newer unsuccessful parse exposed by the real-list contract over a late ready detail', async () => {
    const { pending, pendingDetails, writes, picker } = await showWaitingAttachment()
    await waitFor(() => expect(pendingDetails).toHaveLength(1), { timeout: 3200 })
    const laterAttempt = '2026-12-02T04:00:05Z'
    await emit(pending[0], json({ items: [observedAttachment('failed', laterAttempt, { ingestion_job_id: 'newer-job' })] }))
    await emit(pendingDetails[0], json(observedAttachment('ready')))
    const choices = within(picker)
    expect(choices.getByRole('checkbox', { name: /同一份附件/ })).toBeDisabled()
    expect(choices.getByText('解析失败，请先在材料库重试')).toBeVisible()
    expect(sendQuestion()).toBeDisabled()
    expect(writes).toHaveLength(2)
  })

  it('does not add the selected source back into a list that no longer returns it', async () => {
    const { pending, pendingDetails, picker } = await showWaitingAttachment()
    await waitFor(() => expect(pendingDetails).toHaveLength(1), { timeout: 3200 })
    await emit(pending[0], json({ items: [] }))
    await emit(pendingDetails[0], json(observedAttachment('ready')))
    const choices = within(picker)
    expect(choices.getByText('还没有文件，可以直接上传。')).toBeVisible()
    expect(choices.queryByRole('checkbox', { name: /同一份附件/ })).not.toBeInTheDocument()
    expect(pending).toHaveLength(1)
  })


  it('uses retained pending attachment results immediately after another attachment is removed', async () => {
    const { pendingUploads, pendingDetails, writes } = fakeTransport()
    const { container } = mount('personal')
    const keptFile = '仍选中的附件.txt'
    const keptId = 'still-selected'
    const kept = (phase: 'queued' | 'ready') => observedAttachment(phase, undefined, {
      material_id: keptId, filename: keptFile, ingestion_job_id: 'still-selected-job',
    })
    await screen.findByText('一段用于选择材料的合成对话。')
    await chooseUpload(container, WAITING_FILE, keptFile)
    await waitFor(() => expect(pendingUploads).toHaveLength(1))
    await emit(pendingUploads[0], json(observedAttachment('queued'), 201))
    await waitFor(() => expect(pendingUploads).toHaveLength(2))
    await emit(pendingUploads[1], json(kept('queued'), 201))
    fireEvent.change(screen.getByRole('textbox', { name: '问社会学 Agent' }), { target: { value: '概括还选中的附件。' } })
    await waitFor(() => expect(pendingDetails).toHaveLength(2), { timeout: 3200 })
    const firstA = pendingDetails.find(read => read.url.endsWith('/' + WAITING_ID))!
    const firstB = pendingDetails.find(read => read.url.endsWith('/' + keptId))!

    fireEvent.click(screen.getByRole('button', { name: '移除附件 ' + WAITING_FILE }))
    expect(screen.queryByText(WAITING_FILE, { exact: true })).not.toBeInTheDocument()
    expect(firstA.signal.aborted).toBe(true)
    expect(firstB.signal.aborted).toBe(false)
    await emit(firstB, json(kept('ready')))
    expect(sendQuestion()).toBeEnabled()
    expect(pendingDetails).toHaveLength(2)
    await emit(firstA, json(observedAttachment('ready')))
    expect(sendQuestion()).toBeEnabled()
    expect(pendingUploads.every(read => !read.signal.aborted)).toBe(true)
    expect(writes).toEqual([
      'POST /api/agent/material-context',
      'POST /api/research-tasks/' + FIRST_TASK + '/materials',
      'POST /api/research-tasks/' + FIRST_TASK + '/materials',
    ])
  })

  it.each([403, 404])('cancels only the detached polling read and preserves the %i current response and retry', async (denied) => {
    const { pendingUploads, pendingDetails, writes } = fakeTransport()
    const { container } = mount('personal')
    const keptFile = '仍选中的附件.txt'
    const keptId = 'still-selected'
    const kept = (phase: 'queued' | 'ready') => observedAttachment(phase, undefined, {
      material_id: keptId, filename: keptFile, ingestion_job_id: 'still-selected-job',
    })
    await screen.findByText('一段用于选择材料的合成对话。')
    await chooseUpload(container, WAITING_FILE, keptFile)
    await waitFor(() => expect(pendingUploads).toHaveLength(1))
    await emit(pendingUploads[0], json(observedAttachment('queued'), 201))
    await waitFor(() => expect(pendingUploads).toHaveLength(2))
    await emit(pendingUploads[1], json(kept('queued'), 201))
    fireEvent.change(screen.getByRole('textbox', { name: '问社会学 Agent' }), { target: { value: '概括还选中的附件。' } })
    await waitFor(() => expect(pendingDetails).toHaveLength(2), { timeout: 3200 })
    const firstA = pendingDetails.find(read => read.url.endsWith('/' + WAITING_ID))!
    const firstB = pendingDetails.find(read => read.url.endsWith('/' + keptId))!

    fireEvent.click(screen.getByRole('button', { name: '移除附件 ' + WAITING_FILE }))
    expect(screen.queryByText(WAITING_FILE, { exact: true })).not.toBeInTheDocument()
    expect(firstA.signal.aborted).toBe(true)
    expect(firstB.signal.aborted).toBe(false)
    await waitFor(() => expect(pendingDetails).toHaveLength(3), { timeout: 3200 })
    expect(pendingDetails[2].url).toBe(firstB.url)
    expect(pendingDetails[2].signal.aborted).toBe(false)

    // Even if an adapter returns an abandoned body, neither that body nor the
    // previous polling batch may replace the current selection.
    await emit(firstA, json(observedAttachment('ready')))
    await emit(pendingDetails[2], json({ error: { code: denied === 403 ? 'forbidden' : 'not_found', message: '当前读取被拒绝' } }, denied))
    expect(sendQuestion()).toBeDisabled()
    expect(screen.getByText('等待解析')).toBeVisible()
    expect(screen.queryByText('当前读取被拒绝')).not.toBeInTheDocument()
    await waitFor(() => expect(pendingDetails).toHaveLength(4), { timeout: 3200 })
    expect(pendingDetails.slice(1).map(read => read.url)).toEqual(Array(3).fill(firstB.url))
    expect(pendingDetails[3].signal.aborted).toBe(false)
    await emit(pendingDetails[3], json(kept('ready')))
    expect(sendQuestion()).toBeEnabled()
    expect(firstB.signal.aborted).toBe(false)
    await emit(firstB, json({ ...kept('queued'), updated_at: '2026-12-02T05:00:00Z' }))
    expect(sendQuestion()).toBeEnabled()
    expect(screen.queryByText(WAITING_FILE, { exact: true })).not.toBeInTheDocument()
    expect(pendingUploads.every(read => !read.signal.aborted)).toBe(true)
    expect(writes).toEqual([
      'POST /api/agent/material-context',
      'POST /api/research-tasks/' + FIRST_TASK + '/materials',
      'POST /api/research-tasks/' + FIRST_TASK + '/materials',
    ])
  })

  it.each([403, 404])('rejects a retained read after a newer %i and waits for the next valid result', async (denied) => {
    const { pendingUploads, pendingDetails, writes } = fakeTransport()
    const { container } = mount('personal')
    const keptFile = '仍选中的附件.txt'
    const keptId = 'still-selected'
    const kept = (phase: 'queued' | 'ready') => observedAttachment(phase, undefined, {
      material_id: keptId, filename: keptFile, ingestion_job_id: 'still-selected-job',
    })
    await screen.findByText('一段用于选择材料的合成对话。')
    await chooseUpload(container, WAITING_FILE, keptFile)
    await waitFor(() => expect(pendingUploads).toHaveLength(1))
    await emit(pendingUploads[0], json(observedAttachment('queued'), 201))
    await waitFor(() => expect(pendingUploads).toHaveLength(2))
    await emit(pendingUploads[1], json(kept('queued'), 201))
    fireEvent.change(screen.getByRole('textbox', { name: '问社会学 Agent' }), { target: { value: '概括还选中的附件。' } })
    await waitFor(() => expect(pendingDetails).toHaveLength(2), { timeout: 3200 })
    const firstA = pendingDetails.find(read => read.url.endsWith('/' + WAITING_ID))!
    const firstB = pendingDetails.find(read => read.url.endsWith('/' + keptId))!

    fireEvent.click(screen.getByRole('button', { name: '移除附件 ' + WAITING_FILE }))
    expect(screen.queryByText(WAITING_FILE, { exact: true })).not.toBeInTheDocument()
    expect(firstA.signal.aborted).toBe(true)
    expect(firstB.signal.aborted).toBe(false)
    await waitFor(() => expect(pendingDetails).toHaveLength(3), { timeout: 3200 })
    expect(pendingDetails[2].url).toBe(firstB.url)
    expect(pendingDetails[2].signal.aborted).toBe(false)

    // Even if an adapter returns an abandoned body, neither that body nor the
    // previous polling batch may replace the current selection.
    await emit(firstA, json(observedAttachment('ready')))
    await emit(pendingDetails[2], json({ error: { code: denied === 403 ? 'forbidden' : 'not_found', message: '当前读取被拒绝' } }, denied))
    expect(sendQuestion()).toBeDisabled()
    expect(screen.getByText('等待解析')).toBeVisible()
    expect(screen.queryByText('当前读取被拒绝')).not.toBeInTheDocument()
    // Earlier success may not supersede a newer denied read for the same key.
    await emit(firstB, json(kept('ready')))
    expect(sendQuestion()).toBeDisabled()
    expect(screen.getByText('等待解析')).toBeVisible()
    await waitFor(() => expect(pendingDetails).toHaveLength(4), { timeout: 3200 })
    expect(pendingDetails.slice(1).map(read => read.url)).toEqual(Array(3).fill(firstB.url))
    expect(pendingDetails[3].signal.aborted).toBe(false)
    await emit(pendingDetails[3], json(kept('ready')))
    expect(sendQuestion()).toBeEnabled()
    expect(firstB.signal.aborted).toBe(false)
    expect(screen.queryByText(WAITING_FILE, { exact: true })).not.toBeInTheDocument()
    expect(pendingUploads.every(read => !read.signal.aborted)).toBe(true)
    expect(writes).toEqual([
      'POST /api/agent/material-context',
      'POST /api/research-tasks/' + FIRST_TASK + '/materials',
      'POST /api/research-tasks/' + FIRST_TASK + '/materials',
    ])
  })

  it('cancels the polling transport on teardown without aborting the replacement session for the same user', async () => {
    const { pendingUploads, pendingDetails } = fakeTransport()
    const previous = mount('personal')
    await screen.findByText('一段用于选择材料的合成对话。')
    await chooseUpload(previous.container, WAITING_FILE)
    await waitFor(() => expect(pendingUploads).toHaveLength(1))
    await emit(pendingUploads[0], json(observedAttachment('queued'), 201))
    await waitFor(() => expect(pendingDetails).toHaveLength(1), { timeout: 3200 })
    previous.unmount()
    expect(pendingDetails[0].signal.aborted).toBe(true)

    const current = mount('personal')
    await screen.findByText('一段用于选择材料的合成对话。')
    await chooseUpload(current.container, WAITING_FILE)
    await waitFor(() => expect(pendingUploads).toHaveLength(2))
    await emit(pendingUploads[1], json(observedAttachment('queued'), 201))
    fireEvent.change(screen.getByRole('textbox', { name: '问社会学 Agent' }), { target: { value: '当前会话的附件。' } })
    await waitFor(() => expect(pendingDetails).toHaveLength(2), { timeout: 3200 })
    expect(pendingDetails[1].url).toBe(pendingDetails[0].url)
    expect(pendingDetails[1].signal.aborted).toBe(false)
    await emit(pendingDetails[0], json(observedAttachment('ready')))
    expect(sendQuestion()).toBeDisabled()
    await emit(pendingDetails[1], json(observedAttachment('ready')))
    expect(sendQuestion()).toBeEnabled()
    expect(pendingUploads.every(read => !read.signal.aborted)).toBe(true)
  })

  it('does not carry a prior visit detail into the current picker or its loading state', async () => {
    const { pending, pendingDetails, writes } = await showWaitingAttachment()
    await waitFor(() => expect(pendingDetails).toHaveLength(1), { timeout: 3200 })
    fireEvent.click(history().getByRole('button', { name: '开始新对话' }))
    expect(pending[0].signal.aborted).toBe(true)
    expect(pendingDetails[0].signal.aborted).toBe(true)
    const newerPicker = await openPicker()
    await waitFor(() => expect(pending).toHaveLength(2))
    await emit(pending[1], list(NEW, 'same-account-other-source'))
    await emit(pendingDetails[0], json(observedAttachment('ready')))
    await emit(pending[0], json({ items: [observedAttachment('queued')] }))
    expect(within(newerPicker).getByRole('checkbox', { name: NEW })).toBeEnabled()
    expect(screen.queryByText(WAITING_FILE, { exact: true })).not.toBeInTheDocument()
    expect(writes).toHaveLength(2)
  })
})

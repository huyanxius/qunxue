import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import type { AgentConversation, AgentResearchMapNode } from '../../modules/research-agent'
import { CanvasCardEditor } from './CanvasCardEditor'
import { canvasCardKey, useCanvasCardOwner } from './canvasCardSession'

const a: AgentResearchMapNode = {
  id: 'node-a', kind: 'claim', title: '原主张 A', summary: '原说明 A', status: 'developing', citation_ids: ['source-a'],
}
const b: AgentResearchMapNode = { ...a, id: 'node-b', title: '原主张 B', summary: null, citation_ids: [] }
const timestamp = '2026-08-19T00:00:00Z'

function snapshot(version: number, nodes = [a, b], id = 'one'): AgentConversation {
  return {
    task_id: 'task-' + id, conversation_id: 'conv-' + id, canvas_edit_version: version,
    title: '研究 ' + id, created_at: timestamp, updated_at: timestamp, turn_count: 0, turns: [],
    research_map: { schema_version: 1, nodes, relations: [] },
  }
}

// The graph keeps a single owner and replaces the inspector on selection.
// Exercise the actual generated PATCH/GET client, intercepting only fetch.
function workspace() {
  const calls: { request: Request; resolve: (response: Response) => void }[] = []
  vi.stubGlobal('fetch', (request: Request) => new Promise<Response>((resolve) => calls.push({ request, resolve })))
  const publish = vi.fn()
  function Inspector({ conversation, node, locale }: {
    conversation: AgentConversation; node: AgentResearchMapNode; locale: AppLocale
  }) {
    const owner = useCanvasCardOwner(conversation, publish)
    return (
      <AppLocaleContext.Provider value={{ locale, setLocale: () => undefined, text: (zh, en) => locale === 'en-US' ? en : zh }}>
        <CanvasCardEditor key={canvasCardKey(conversation, node)} {...owner} conversation={conversation} node={node} />
      </AppLocaleContext.Provider>
    )
  }
  const view = render(<Inspector conversation={snapshot(3)} node={a} locale="zh-CN" />)
  function select(node: AgentResearchMapNode, conversation = snapshot(3), locale: AppLocale = 'zh-CN') {
    view.rerender(<Inspector conversation={conversation} node={node} locale={locale} />)
  }
  async function request(index: number) {
    await waitFor(() => expect(calls).toHaveLength(index + 1))
    return calls[index].request
  }
  async function respond(index: number, result: AgentConversation | number) {
    // Earlier replies may be released after several newer requests.
    if (!calls[index]) await request(index)
    const response = typeof result === 'number' ? Response.json({}, { status: result }) : Response.json(result)
    await act(async () => { calls[index].resolve(response) })
  }
  return { select, calls, request, respond, publish }
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

function edit(title: string) {
  click('编辑卡片')
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: title } })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps the pending write, conflict and draft on A while the user edits B, then rebases only on manual reload', async () => {
  const { select, calls, request, respond, publish } = workspace()
  edit('我的主张 A')
  fireEvent.change(screen.getByLabelText('说明'), { target: { value: '保留这段原文。' } })
  click('保存修改')
  const first = await request(0)
  expect(first.method).toBe('PATCH')
  expect(new URL(first.url).pathname).toBe('/api/agent/conversations/conv-one/research-map/nodes/node-a')
  const body = {
    title: '我的主张 A', summary: '保留这段原文。',
    expected_title: a.title, expected_summary: a.summary, expected_version: 3,
  }
  expect(await first.clone().text()).toBe(JSON.stringify(body))
  select(b)
  edit('草稿 B')
  select(a, snapshot(3), 'en-US')
  const input = screen.getByLabelText('Title')
  expect(input).toHaveValue('我的主张 A')
  expect(input).toBeDisabled()
  fireEvent.submit(input.closest('form')!)
  await respond(0, 409)
  expect(screen.getByRole('alert')).toHaveTextContent('卡片已在另一处更新')
  click('Load latest and keep draft')
  const read = await request(1)
  expect(read.method).toBe('GET')
  expect(new URL(read.url).pathname).toBe('/api/agent/conversations/conv-one')
  select(b)
  const moved = { ...a, title: '另一窗口的主张', summary: '另一份说明' }
  const latest = snapshot(4, [moved, b])
  await respond(1, latest)
  expect(screen.getByLabelText('标题')).toHaveValue('草稿 B')
  expect(screen.queryByRole('status')).toBeNull()
  select(moved, latest)
  expect(screen.getByLabelText('说明')).toHaveValue('保留这段原文。')
  expect(screen.getByRole('status')).toHaveTextContent('已载入最新原文')
  expect(calls).toHaveLength(2)
  click('保存修改')
  const second = await request(2)
  expect(second.url).toBe(first.url)
  expect(second.headers.get('Idempotency-Key')).toBeTruthy()
  expect(second.headers.get('Idempotency-Key')).not.toBe(first.headers.get('Idempotency-Key'))
  expect(await second.clone().json()).toEqual({
    ...body, expected_title: moved.title, expected_summary: moved.summary, expected_version: 4,
  })
  await respond(2, snapshot(5, [{ ...moved, title: body.title, summary: body.summary }, b]))
  expect(publish).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('status')).toHaveTextContent('已保存')
  expect(calls).toHaveLength(3)
})

it('never rolls the map back when A commits first but its receipt arrives after B has reloaded and saved', async () => {
  const { select, calls, request, respond, publish } = workspace()
  edit('修改 A')
  click('保存修改')
  await request(0)
  select(b)
  edit('修改 B')
  click('保存修改')
  await respond(1, 409)
  click('载入最新版本，保留草稿')
  const savedA = { ...a, title: '修改 A' }
  const afterA = snapshot(4, [savedA, b])
  await respond(2, afterA)
  select(b, afterA)
  click('保存修改')
  const retry = await request(3)
  expect(await retry.clone().json()).toEqual({
    title: '修改 B', summary: '', expected_title: b.title, expected_summary: null, expected_version: 4,
  })
  const savedB = { ...b, title: '修改 B' }
  const afterB = snapshot(5, [savedA, savedB])
  await respond(3, afterB)
  select(savedB, afterB)
  edit('下一次的草稿 B')
  await respond(0, afterA)
  expect(publish.mock.calls.map(([value]) => value.canvas_edit_version)).toEqual([4, 5])
  expect(screen.getByLabelText('标题')).toHaveValue('下一次的草稿 B')
  expect(screen.queryByRole('status')).toBeNull()
  select(savedA, afterB)
  expect(screen.getByRole('status')).toHaveTextContent('已保存')
  expect(screen.queryByLabelText('标题')).toBeNull()
  expect(calls.map(({ request }) => request.method)).toEqual(['PATCH', 'PATCH', 'GET', 'PATCH'])
})

it('does not publish an old project result into the new project even if the node ID is reused', async () => {
  const { select, request, respond, publish } = workspace()
  edit('项目一的修改')
  click('保存修改')
  await request(0)
  select(a, snapshot(1, [a], 'two'))
  edit('项目二的新稿')
  await respond(0, snapshot(4, [{ ...a, title: '项目一的修改' }]))
  expect(publish).not.toHaveBeenCalled()
  expect(screen.getByLabelText('标题')).toHaveValue('项目二的新稿')
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByRole('button', { name: '保存修改' })).toBeEnabled()
})

it('keeps the draft when a reload fails or the target is absent, without claiming the baseline was refreshed', async () => {
  const { calls, respond, publish } = workspace()
  edit('待核对主张')
  click('保存修改')
  await respond(0, 409)
  click('载入最新版本，保留草稿')
  await respond(1, 503)
  expect(screen.getByRole('alert')).toHaveTextContent('载入失败，草稿仍保留。')
  click('载入最新版本，保留草稿')
  await respond(2, snapshot(4, [b]))
  expect(screen.getByRole('alert')).toHaveTextContent('无法核对这张卡片')
  expect(screen.getByLabelText('标题')).toHaveValue('待核对主张')
  expect(screen.queryByRole('status')).toBeNull()
  expect(publish).not.toHaveBeenCalled()
  expect(calls.map(({ request }) => request.method)).toEqual(['PATCH', 'GET', 'GET'])
})

it('rejects an older reload after a newer project snapshot arrives, keeping the unsaved text', async () => {
  const { calls, request, respond, select, publish } = workspace()
  edit('我的待核对说明')
  click('保存修改')
  await respond(0, 409)
  click('载入最新版本，保留草稿')
  await request(1)
  const changed = { ...a, title: '另一个窗口的新原文' }
  const recent = snapshot(5, [changed, b])
  select(b, recent)
  await respond(1, snapshot(4))
  select(changed, recent)
  expect(screen.getByRole('alert')).toHaveTextContent('载入失败，草稿仍保留。')
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByLabelText('标题')).toHaveValue('我的待核对说明')
  expect(publish).not.toHaveBeenCalled()
  click('载入最新版本，保留草稿')
  await respond(2, recent)
  expect(calls).toHaveLength(3)
  expect(screen.getByRole('status')).toHaveTextContent('已载入最新原文')
  click('保存修改')
  const retry = await request(3)
  expect(await retry.clone().json()).toMatchObject({
    title: '我的待核对说明', expected_title: changed.title, expected_version: 5,
  })
  await respond(3, snapshot(6, [{ ...a, title: '我的待核对说明' }, b]))
  expect(publish.mock.calls.map(([value]) => value.canvas_edit_version)).toEqual([5, 6])
})

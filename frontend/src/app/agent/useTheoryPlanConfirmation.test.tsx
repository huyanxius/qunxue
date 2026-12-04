import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentConversation, AgentTurn } from '../../modules/research-agent'
import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { useTheoryPlanConfirmation } from './useTheoryPlanConfirmation'

const userId = 'subject'
const taskId = 'task'
const conversationId = 'conversation'
const session = { sessionId: 'same-tab-session', user: { userId } }
const shown = {
  proposal_id: '5473d3e1-c23f-47ee-b1ae-c177653f21bb',
  proposal_hash: 'sha256:' + '3'.repeat(64),
  source_run_id: 'f6fded1b-a5fb-4dd7-b29c-55d593097d2e',
  source_turn_id: 'f60a7517-1d3d-455a-ab41-6e0237b8bc1f',
  match_run_id: 'e8a82efa-9bff-5010-a856-c6c6ef0385b3',
  match_snapshot_version: 1,
  knowledge_release_id: 'synthetic-release',
}
const receiptId = '285a23bd-fd0a-579f-a71a-d20c9dabb0cb'
const theoryPlanId = '24154437-9e48-4415-a466-90345006ef42'
const stamp = '2026-12-04T12:00:00Z'
const issued = { receipt_id: receiptId, confirmed_at: stamp, revoked_at: null }
const applied = { receipt_id: receiptId, theory_plan_id: theoryPlanId }
type Call = { path: string; key: string | null; body: unknown }

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
}

function latch() {
  let resolve!: (value: Response) => void
  const wait = new Promise<Response>(open => { resolve = open })
  return { wait, resolve }
}

function transport(
  capability: { enabled: boolean; apply_enabled?: boolean },
  issue: () => Response | Promise<Response> = () => json(issued, 201),
  apply: () => Response | Promise<Response> = () => json(applied, 201),
) {
  const writes: Call[] = []
  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/capability')) return json(capability)
    const write = { path, key: new Headers(init.headers).get('Idempotency-Key'), body: JSON.parse(String(init.body)) }
    writes.push(write)
    if (path.endsWith('/apply')) return apply()
    if (path.endsWith('/theory-plan-confirmation-receipts')) return issue()
    throw new Error('Unexpected request: ' + path)
  })
  vi.stubGlobal('fetch', fetch)
  return { fetch, writes }
}

function conversation(presentation: typeof shown): AgentConversation {
  const turn: AgentTurn = {
    turn_id: presentation.source_turn_id,
    user: { message_id: '1', role: 'user', content: '提出一版', citations: [], sequence: 1, created_at: stamp },
    assistant: { message_id: '2', role: 'assistant', content: '相同的合成方案正文', citations: [], sequence: 2, created_at: stamp },
    theory_plan_presentation: presentation,
  }
  return { conversation_id: conversationId, task_id: taskId, title: '测试研究', created_at: stamp, updated_at: stamp,
    turn_count: 1, turns: [turn] }
}

async function page(net: ReturnType<typeof transport>, presentation = shown) {
  const client = new QueryClient()
  client.setQueryData(['account', 'session'], session)
  const callbacks = { accepted: vi.fn(), blocked: vi.fn() }
  const data = conversation(presentation)
  let hook!: ReturnType<typeof useTheoryPlanConfirmation>
  function View({ inResearch }: { inResearch: boolean }) {
    hook = useTheoryPlanConfirmation({ conversation: data, requestedConversationId: conversationId, taskId, userId,
      researchStandardUnfocused: inResearch, localTurnPresent: false, localProposalTrace: false, locale: 'zh-CN' })
    return <div ref={hook.markdownRef}>相同的合成方案正文</div>
  }
  const before = net.fetch.mock.calls.length
  const tree = (inResearch: boolean) => <QueryClientProvider client={client}>
    <PrivateQuerySessionContext.Provider value={session}><View inResearch={inResearch} /></PrivateQuerySessionContext.Provider>
  </QueryClientProvider>
  const view = render(tree(true))
  Object.defineProperties(view.container.firstElementChild!, {
    getClientRects: { value: () => ({ length: 1 }) },
    checkVisibility: { value: () => true },
  })
  await waitFor(() => expect(net.fetch).toHaveBeenCalledTimes(before + 1))
  await act(async () => {})
  return {
    callbacks, unmount: view.unmount,
    notice: () => hook.notice,
    markText() { act(() => hook.trackEdit('确认', true)) },
    async changeToOrdinaryDiscussion() {
      let claimed = false
      await act(async () => { view.rerender(tree(false)) })
      act(() => {
        hook.trackEdit('确认', true)
        claimed = hook.intercept('确认', true, callbacks)
      })
      return claimed
    },
    async activate({ trusted = true, edit = true } = {}) {
      await act(async () => {
        if (edit) hook.trackEdit('确认', trusted)
        expect(hook.intercept('确认', trusted, callbacks)).toBe(true)
      })
    },
  }
}

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

describe('one manual confirmation and the formal plan boundary', () => {
  it('leaves older receipt-only capability unchanged and never invokes formal continuation', async () => {
    const net = transport({ enabled: true })
    const ui = await page(net)
    await ui.activate()
    expect(ui.notice()).toBe('已记录你对这版方案的确认。')
    expect(ui.callbacks.accepted.mock.calls).toEqual([[undefined]])
    expect(net.writes).toHaveLength(1)
    expect(net.writes[0].body).toEqual({ task_id: taskId, message: '确认', shown })
  })

  it('waits for the confirmed plan response on the same key and announces it only once', async () => {
    const awaitingPlan = latch()
    const net = transport({ enabled: true, apply_enabled: true }, undefined, () => awaitingPlan.wait)
    const ui = await page(net)
    await ui.activate()
    expect(net.writes).toHaveLength(2)
    const [record, apply] = net.writes
    expect(record.body).toEqual({ task_id: taskId, message: '确认', shown })
    expect(apply).toEqual({ path: record.path + '/' + receiptId + '/apply', key: record.key, body: { task_id: taskId } })
    expect(ui.notice()).toBeNull()
    expect(ui.callbacks.accepted).not.toHaveBeenCalled()
    await act(async () => { awaitingPlan.resolve(json(applied, 201)) })
    expect(ui.notice()).toBe('已正式确认这版理论方案。')
    expect(ui.callbacks.accepted.mock.calls).toEqual([[theoryPlanId]])
    await ui.activate()
    expect(net.writes).toHaveLength(2)
    expect(ui.callbacks.accepted.mock.calls.filter(([id]) => Boolean(id))).toEqual([[theoryPlanId]])
    expect(await ui.changeToOrdinaryDiscussion()).toBe(false)
  })

  it('does not clear a different pending key while suppressing duplicate feedback after acceptance', async () => {
    const net = transport({ enabled: true, apply_enabled: true })
    const ui = await page(net)
    await ui.activate()
    ui.markText()
    const name = sessionStorage.key(0)!
    const pending = JSON.stringify({ ...JSON.parse(sessionStorage.getItem(name)!), key: 'different-pending-key' })
    sessionStorage.setItem(name, pending)
    await ui.activate({ edit: false })
    expect(net.writes).toHaveLength(2)
    expect(sessionStorage.getItem(name)).toBe(pending)
    expect(ui.callbacks.accepted.mock.calls).toEqual([[theoryPlanId]])
  })

  it('can retry a lost application after refresh with the original key and receipt only by explicit activation', async () => {
    const net = transport({ enabled: true, apply_enabled: true }, undefined, vi.fn()
      .mockRejectedValueOnce(new TypeError('response lost')).mockResolvedValueOnce(json(applied)))
    const first = await page(net)
    await first.activate()
    expect(first.callbacks.accepted).not.toHaveBeenCalled()
    expect(first.notice()).toBeNull()
    expect(first.callbacks.blocked).toHaveBeenLastCalledWith(expect.stringContaining('已记录这次确认'))
    first.unmount()
    const reopened = await page(net)
    expect(net.writes).toHaveLength(2)
    await reopened.activate({ trusted: false, edit: false })
    expect(net.writes).toHaveLength(2)
    await reopened.activate({ edit: false })
    expect(net.writes).toHaveLength(3)
    expect(net.writes[2]).toEqual(net.writes[1])
    expect(reopened.callbacks.accepted.mock.calls).toEqual([[theoryPlanId]])
  })

  it('replays a lost issuance acknowledgement with the same key before the first formal application', async () => {
    const net = transport({ enabled: true, apply_enabled: true }, vi.fn()
      .mockRejectedValueOnce(new TypeError('receipt response lost')).mockResolvedValueOnce(json(issued)))
    const first = await page(net)
    await first.activate()
    expect(net.writes).toHaveLength(1)
    first.unmount()
    const reopened = await page(net)
    expect(net.writes).toHaveLength(1)
    await reopened.activate({ edit: false })
    expect(net.writes).toHaveLength(3)
    expect(net.writes[1]).toEqual(net.writes[0])
    expect(net.writes[2].key).toBe(net.writes[0].key)
    expect(reopened.callbacks.accepted.mock.calls).toEqual([[theoryPlanId]])
  })

  it('does not downgrade a pending application when the server becomes receipt-only, or rebind after a new presentation', async () => {
    const capability = { enabled: true, apply_enabled: true }
    const net = transport(capability, undefined, () => json({}, 404))
    const first = await page(net)
    await first.activate()
    expect(net.writes).toHaveLength(2)
    first.unmount()
    capability.apply_enabled = false
    const oldMode = await page(net)
    await oldMode.activate({ edit: false })
    expect(net.writes).toHaveLength(2)
    expect(oldMode.callbacks.accepted).not.toHaveBeenCalled()
    oldMode.unmount()
    capability.apply_enabled = true
    const otherGeneration = await page(net, { ...shown, proposal_id: '4513c47c-6cbd-4c59-b80f-919028e7b6f2' })
    await otherGeneration.activate({ edit: false })
    expect(net.writes).toHaveLength(2)
    expect(otherGeneration.callbacks.blocked).toHaveBeenLastCalledWith(expect.stringContaining('核对当前展示'))
  })

  it('cannot start formal application when its actual presentation is gone before the receipt response', async () => {
    const awaitingReceipt = latch()
    const net = transport({ enabled: true, apply_enabled: true }, () => awaitingReceipt.wait)
    const ui = await page(net)
    await ui.activate()
    expect(net.writes).toHaveLength(1)
    ui.unmount()
    await act(async () => { awaitingReceipt.resolve(json(issued, 201)) })
    expect(net.writes).toHaveLength(1)
    expect(ui.callbacks.accepted).not.toHaveBeenCalled()
  })
})

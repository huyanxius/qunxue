import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'

import type { AgentTheoryPlanPresentation } from './model'
import { getAgentConversation, parseAgentEventStream, saveCanvasNode } from './researchAgentApi'

const sourceTurn = '986ab11f-6d47-42a6-bc35-f9e1ca921db4'
const earlierTurn = '3f514642-573a-43d9-a008-bb8c8b08e9a1'
const conversationId = '6feb2f82-6f3b-4d50-9c26-c38e7b355bf3'
const presentation = {
  proposal_id: '2007b869-8082-45ce-9dc4-14b078df87c0',
  proposal_hash: 'sha256:' + 'a'.repeat(64),
  match_run_id: '313ffdf9-2f4c-4b9c-a701-43eaa2307ed5',
  match_snapshot_version: 4,
  source_run_id: '03c0df22-ddf7-423b-acb3-8ccf1e0f7976',
  source_turn_id: sourceTurn,
  knowledge_release_id: 'release-1',
} satisfies AgentTheoryPlanPresentation

const turn = {
  turn_id: sourceTurn,
  user: { role: 'user', content: '请展示一版合成方案' },
  assistant: { role: 'assistant', content: '已显示的回答', citations: [{ citation_id: 'example' }] },
  canvas_patches: [{ schema_version: 1, nodes: [], relations: [], remove_node_ids: [], remove_relation_ids: [] }],
  knowledge_release_id: 'release-1',
  // A plausible lower-level digest must not promote to the completed field.
  tool_traces: [{ call_id: 'trace', output: { theory_plan_presentation: presentation } }],
}
const history = {
  ...turn, turn_id: earlierTurn,
  theory_plan_presentation: { ...presentation, source_turn_id: earlierTurn, match_snapshot_version: 3 },
}
function conversation(last: unknown) {
  return {
    conversation_id: conversationId,
    title: '合成回归',
    turns: [history, last],
    research_map: { schema_version: 1, nodes: [], relations: [] },
    unfinished_runs: [{ run_id: 'previous', status: 'interrupted' }],
  }
}
function frame(name: string, payload: unknown) {
  return 'event: ' + name + '\ndata: ' + JSON.stringify(payload) + '\n\n'
}
async function fromBothReads(last: unknown) {
  const input = conversation(last)
  const frames = parseAgentEventStream(frame('turn_completed', { conversation: input, knowledge_release_id: 'release-1' }))
  const event = frames[0]
  if (event?.type !== 'turn_completed') throw new Error('Expected a completed turn event')
  const fetch = vi.fn(async () => new Response(JSON.stringify(input), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  }))
  vi.stubGlobal('fetch', fetch)
  const resource = await getAgentConversation(conversationId)
  expect(fetch).toHaveBeenCalledTimes(1)
  const request = (fetch.mock.calls[0] as unknown[])[0]
  expect(request).toBeInstanceOf(Request)
  expect((request as Request).method).toBe('GET')
  expect(new URL((request as Request).url).pathname).toBe('/api/agent/conversations/' + conversationId)
  expect(resource).toEqual(event.conversation)
  expect(resource.unfinished_runs).toEqual(input.unfinished_runs)
  return resource
}

afterEach(() => vi.unstubAllGlobals())

describe('completed Agent presentation reads', () => {
  it('retains the same typed seven-field identity on SSE and generated GET, with historical versions', async () => {
    const supplied = { ...presentation, unrelated_provider_detail: 'not a display identity' }
    const result = await fromBothReads({ ...turn, theory_plan_presentation: supplied })
    expectTypeOf(result.turns[1].theory_plan_presentation).toEqualTypeOf<AgentTheoryPlanPresentation | null | undefined>()
    expect(result.turns).toEqual([history, { ...turn, theory_plan_presentation: presentation }])
  })

  it('preserves absent and explicit null independently, without reading nested tools or changing the text', async () => {
    expect((await fromBothReads(turn)).turns[1]).toEqual(turn)
    const withNull = { ...turn, theory_plan_presentation: null }
    expect((await fromBothReads(withNull)).turns[1]).toEqual(withNull)
  })

  it.each([
    ['another turn', { ...presentation, source_turn_id: earlierTurn }],
    ['unusable proposal ID', { ...presentation, proposal_id: 'unavailable' }],
    ['unusable source run ID', { ...presentation, source_run_id: '' }],
    ['unusable match run ID', { ...presentation, match_run_id: null }],
    ['noncanonical digest', { ...presentation, proposal_hash: 'sha256:123' }],
    ['string snapshot version', { ...presentation, match_snapshot_version: '4' }],
    ['zero snapshot version', { ...presentation, match_snapshot_version: 0 }],
    ['ambiguous snapshot version', { ...presentation, match_snapshot_version: Number.MAX_SAFE_INTEGER + 1 }],
    ['empty release ID', { ...presentation, knowledge_release_id: '' }],
    ['not an object', [presentation]],
  ])('omits only the malformed optional identity (%s)', async (_reason, invalid) => {
    const result = await fromBothReads({ ...turn, theory_plan_presentation: invalid })
    expect(result.turns).toEqual([history, turn])
  })

  it('does not produce a completed reference from a local tool output or streaming text', () => {
    const output = { theory_plan_presentation: presentation }
    const events = parseAgentEventStream(
      frame('tool_finished', { tool: 'propose_theory_plan', call_id: 'synthetic', output })
      + frame('assistant_delta', { delta: '同意时请说“确认”' }),
    )
    expect(events).toEqual([
      { type: 'tool_finished', tool: 'propose_theory_plan', call_id: 'synthetic', detail: null, output },
      { type: 'assistant_delta', delta: '同意时请说“确认”' },
    ])
  })

  it('applies the same readback contract after a canvas PATCH without altering its request', async () => {
    const nodeId = 'claim-1'
    const body = { title: '已修改标题', summary: '说明', expected_title: '原标题', expected_summary: null, expected_version: 2 }
    const input = {
      ...conversation({ ...turn, theory_plan_presentation: { ...presentation, source_turn_id: earlierTurn } }),
      canvas_edit_version: 3,
      research_map: {
        schema_version: 1, nodes: [{ id: nodeId, kind: 'claim', status: 'developing', title: body.title, citation_ids: [] }],
        relations: [],
      },
    }
    const fetch = vi.fn(async (_request: Request) => new Response(JSON.stringify(input), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetch)
    await expect(saveCanvasNode(conversationId, nodeId, body)).resolves.toEqual({ ...input, turns: [history, turn] })
    expect(fetch).toHaveBeenCalledTimes(1)
    const [[request]] = fetch.mock.calls
    expect(request.method).toBe('PATCH')
    expect(request.credentials).toBe('include')
    expect(new URL(request.url).pathname).toBe('/api/agent/conversations/' + conversationId + '/research-map/nodes/' + nodeId)
    expect(request.headers.get('Idempotency-Key')).toBeTruthy()
    expect(await request.json()).toEqual(body)
  })
})


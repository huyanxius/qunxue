import { expect, it } from 'vitest'

import { canvasSuggestions } from './canvasEditing'
import type { AgentConversation, AgentResearchMapNode, AgentToolTrace } from './model'

const a: AgentResearchMapNode = {
  id: 'a', kind: 'claim', title: '原主张', summary: null, status: 'developing', citation_ids: ['e1'],
}
const b = { ...a, id: 'b', summary: '另一份原文' }
const proposed = { ...a, expected_title: a.title, expected_summary: '', title: '修订建议' }

function conversation(traces: AgentToolTrace[]): AgentConversation {
  const at = '2026-08-18T00:00:00Z'
  const common = { content: '资料', citations: [], created_at: at }
  return {
    conversation_id: 'one', created_at: at, updated_at: at, title: '项目', turn_count: 1,
    turns: [{
      turn_id: 'turn', tool_traces: traces,
      user: { ...common, sequence: 1, message_id: 'u', role: 'user' },
      assistant: { ...common, sequence: 2, message_id: 'a', role: 'assistant' },
    }],
  }
}

it('indexes only finished matching suggestions and preserves newest-first order without modifying the trace', () => {
  const trace: AgentToolTrace = {
    tool: 'update_research_map', phase: 'finished', call_id: 'first',
    output: { suggested_nodes: [proposed, { ...proposed, title: '第二个建议' }] },
  }
  const source = conversation([
    trace,
    { ...trace, call_id: 'other-tool', tool: 'read_material' },
    { ...trace, call_id: 'failed', phase: 'failed' },
    { ...trace, call_id: 'wrong', output: { suggested_nodes: [
      { ...proposed, expected_title: '更早的主张' },
      { ...proposed, expected_summary: '更早的说明' },
      { ...proposed, title: a.title },
    ] } },
    { ...trace, call_id: 'newest', output: { suggested_nodes: [
      { ...proposed, title: '第三个建议' },
      { ...proposed, id: b.id, expected_summary: b.summary, title: '单独的建议' },
    ] } },
  ])
  const original = JSON.stringify(source)
  const forCard = canvasSuggestions(source)
  expect(forCard(a).map((item) => item.title)).toEqual(['第三个建议', '第二个建议', '修订建议'])
  expect(forCard(a)).toEqual(canvasSuggestions(source, a))
  expect(forCard(b).map((item) => item.key)).toEqual(['newest:b'])
  expect(forCard({ ...a, title: '新的主张' })).toEqual([])
  expect(canvasSuggestions(null, a)).toEqual([])
  expect(JSON.stringify(source)).toBe(original)
})

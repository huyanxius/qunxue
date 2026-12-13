import type { AgentConversation, AgentResearchMapNode } from './model'

type ProposedNode = AgentResearchMapNode & { expected_title: string; expected_summary?: string | null }
type Suggestion = ProposedNode & { key: string }
type SuggestionsForNode = (node: AgentResearchMapNode) => Suggestion[]

// The graph and its inspector read the same snapshot. Build one history index
// for it; an edit still invalidates suggestions whose original text changed.
export function canvasSuggestions(conversation: AgentConversation | null): SuggestionsForNode
export function canvasSuggestions(conversation: AgentConversation | null, node: AgentResearchMapNode): Suggestion[]
export function canvasSuggestions(conversation: AgentConversation | null, node?: AgentResearchMapNode) {
  const byNode = new Map<string, Suggestion[]>()
  for (const turn of conversation?.turns ?? []) {
    for (const trace of turn.tool_traces ?? []) {
      if (trace.tool !== 'update_research_map' || trace.phase !== 'finished') continue
      const output = trace.output as { suggested_nodes?: ProposedNode[] } | null
      for (const item of output?.suggested_nodes ?? []) {
        const entries = byNode.get(item.id) ?? []
        entries.push({ ...item, key: `${trace.call_id}:${item.id}` })
        byNode.set(item.id, entries)
      }
    }
  }

  function forNode(current: AgentResearchMapNode) {
    return (byNode.get(current.id) ?? []).filter((item) =>
      item.expected_title === current.title
      && (item.expected_summary ?? '') === (current.summary ?? '')
      && (item.title !== current.title || (item.summary ?? '') !== (current.summary ?? '')),
    ).reverse()
  }

  return node ? forNode(node) : forNode
}

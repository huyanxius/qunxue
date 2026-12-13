import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  getAgentConversation,
  saveCanvasNode,
  type AgentConversation,
  type AgentResearchMapNode,
} from '../../modules/research-agent'

type Draft = {
  title: string
  summary: string
  original: AgentResearchMapNode
  version: number
}

type CardState = {
  draft: Draft | null
  pending: 'save' | 'reload' | null
  notice: 'saved' | 'reloaded' | null
  error: { kind: 'saveFailed' | 'reloadFailed' | 'missing'; detail?: string } | null
}

const idle: CardState = { draft: null, pending: null, notice: null, error: null }

// Only the selected inspector is mounted. A request and its outcome belong
// to the card, not to that short-lived instance of the inspector.
function createSessions() {
  const cards = new Map<string, CardState>()
  const versions = new Map<string, number>()
  const listeners = new Set<() => void>()
  return {
    read: (key: string) => cards.get(key) ?? idle,
    acceptVersion(conversation: AgentConversation) {
      const project = scope(conversation)
      const version = conversation.canvas_edit_version ?? 0
      if (version < (versions.get(project) ?? 0)) return false
      versions.set(project, version)
      return true
    },
    write(key: string, state: CardState) {
      if (state === idle) cards.delete(key)
      else cards.set(key, state)
      for (const notify of listeners) notify()
    },
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => { listeners.delete(notify) }
    },
  }
}

type Sessions = ReturnType<typeof createSessions>
type Publish = (updated: AgentConversation) => void

function scope(conversation: AgentConversation) {
  return JSON.stringify([conversation.task_id ?? null, conversation.conversation_id])
}

export function canvasCardKey(conversation: AgentConversation, node: AgentResearchMapNode) {
  return JSON.stringify([conversation.task_id ?? null, conversation.conversation_id, node.id])
}

export function useCanvasCardOwner(conversation: AgentConversation | null, onSaved?: Publish) {
  const [sessions] = useState(createSessions)
  const active = useRef<{ scope: string; publish: Publish } | null>(null)

  useLayoutEffect(() => {
    if (!conversation || !onSaved) return
    sessions.acceptVersion(conversation)
    active.current = { scope: scope(conversation), publish: onSaved }
    return () => { active.current = null }
  }, [conversation, onSaved, sessions])

  function publish(updated: AgentConversation) {
    const view = active.current
    // A late receipt can close its own draft, but must never navigate to a
    // previous project or replace a newer snapshot saved from another card.
    if (!view || scope(updated) !== view.scope || !sessions.acceptVersion(updated)) return
    view.publish(updated)
  }

  return { sessions, onSaved: publish }
}

export type CanvasCardEditorProps = {
  sessions?: Sessions
  conversation: AgentConversation
  node: AgentResearchMapNode
  onSaved: Publish
}

export function useCanvasCardSession({ conversation, node, sessions, onSaved }: CanvasCardEditorProps) {
  const [local] = useState(() => sessions ?? createSessions())
  const owner = sessions ?? local
  const key = canvasCardKey(conversation, node)
  const read = () => owner.read(key)
  const state = useSyncExternalStore(owner.subscribe, read, read)

  function begin(source: Pick<AgentResearchMapNode, 'title' | 'summary'>) {
    if (read().pending) return
    const draft = {
      title: source.title, summary: source.summary ?? '',
      original: node, version: conversation.canvas_edit_version ?? 0,
    }
    owner.write(key, { ...idle, draft })
  }

  function update(change: Partial<Pick<Draft, 'title' | 'summary'>>) {
    const current = read()
    if (!current.pending && current.draft) {
      owner.write(key, { ...current, draft: { ...current.draft, ...change } })
    }
  }

  function cancel() {
    if (!read().pending) owner.write(key, idle)
  }

  async function submit(action: 'save' | 'reload') {
    const { draft, pending } = read()
    if (!draft || pending || (action === 'save' && !draft.title.trim())) return
    owner.write(key, { ...idle, draft, pending: action })
    let updated: AgentConversation
    try {
      updated = action === 'save'
        ? await saveCanvasNode(conversation.conversation_id, node.id, {
          title: draft.title, summary: draft.summary, expected_title: draft.original.title,
          expected_summary: draft.original.summary, expected_version: draft.version,
        })
        : await getAgentConversation(conversation.conversation_id)
    } catch (cause) {
      const error: CardState['error'] = action === 'reload'
        ? { kind: 'reloadFailed' }
        : { kind: 'saveFailed', detail: cause instanceof Error ? cause.message : undefined }
      owner.write(key, { ...idle, draft, error })
      return
    }
    const original = updated.research_map?.nodes.find((entry) => entry.id === node.id)
    if (!original || scope(updated) !== scope(conversation)) {
      owner.write(key, { ...idle, draft, error: { kind: 'missing' } })
      return
    }
    if (action === 'reload') {
      // Another card may already have committed while this GET was in flight.
      // Do not present an older response as a fresh comparison baseline.
      if (!owner.acceptVersion(updated)) {
        owner.write(key, { ...idle, draft, error: { kind: 'reloadFailed' } })
        return
      }
      // Refresh only the comparison baseline. Another write always needs
      // an explicit save, even after a successful conflict resolution.
      const refreshed = { ...draft, original, version: updated.canvas_edit_version ?? 0 }
      owner.write(key, { ...idle, draft: refreshed, notice: 'reloaded' })
    } else {
      owner.write(key, { ...idle, notice: 'saved' })
    }
    onSaved(updated)
  }

  return { ...state, begin, update, cancel, submit }
}

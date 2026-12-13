import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'

import { endpointIds, endpointTitles, initialProjection, removeCandidateLayer } from './graphNeighborhood'
import {
  mergeGraphEntries, mergeRelationCandidates, mergeReviewedRelations, mergeStructuralConnections,
} from './knowledgeGraphAdapter'
import {
  readIncidentCandidatePage, readIncidentRelationPage, readKnowledgeGraphEntry, readStructuralConnectionPage,
} from './knowledgeGraphApi'
import type { KnowledgeGraphFocusEntry, KnowledgeGraphProjection } from './types'
import { useGraphRequests } from './useGraphRequests'

type View = {
  projection: KnowledgeGraphProjection
  cursors: Record<string, string | null>
  expanding: readonly string[]
  loadingFocus: boolean
  loadingCandidates: boolean
  relationTotal?: number
  candidateTotal?: number
  endpointCache?: ReadonlyMap<string, string>
  selectedEdgeId?: string
  missingTitle?: string
  error?: unknown
}

// Unlike the fullscreen graph, the inline graph restores the actual directory
// connections and exhausts relation pages. Both belong to this focus only.
export function useEmbeddedGraph(releaseId: string, focus?: KnowledgeGraphFocusEntry) {
  const initial = useMemo<View>(() => ({
    projection: focus ? mergeGraphEntries({ releaseId, nodes: [], edges: [] }, [focus]) : initialProjection(releaseId),
    cursors: {}, expanding: [], loadingFocus: Boolean(focus), loadingCandidates: false,
  }), [releaseId, focus])
  const requests = useGraphRequests(initial)
  const [view, set] = useState(initial)
  const { projection, cursors, expanding, candidateTotal, selectedEdgeId } = view
  useLayoutEffect(() => { set(initial) }, [initial])

  useEffect(() => {
    if (!focus) return
    void requests.run('focus', async (current) => {
      const path = [...focus.directoryPath, { nodeId: focus.knowledgeId, title: focus.title }]
      for (const [index, source] of focus.directoryPath.entries()) {
        const target = path[index + 1]
        if (!target) continue
        let cursor: string | undefined
        let found = false
        do {
          const page = await readStructuralConnectionPage({ releaseId, sourceNodeId: source.nodeId, cursor })
          if (!current()) return
          const connection = page.connections.find((item) => item.target_node_id === target.nodeId)
          if (connection) {
            set((state) => ({ ...state, projection: mergeStructuralConnections(state.projection, [connection]) }))
            found = true
            break
          }
          cursor = page.nextCursor
        } while (cursor)
        if (!found) return { missingTitle: target.title }
      }
      let cursor: string | undefined
      let relationTotal = 0
      do {
        const page = await readIncidentRelationPage({ releaseId, knowledgeId: focus.knowledgeId, cursor })
        if (!current()) return
        set((state) => ({ ...state, projection: mergeReviewedRelations(state.projection, page.relations) }))
        relationTotal = page.totalCount
        cursor = page.nextCursor
      } while (cursor)
      return { relationTotal }
    }, (result) => set((state) => ({ ...state, ...result, loadingFocus: false })),
    (error) => set((state) => ({ ...state, error, loadingFocus: false })))
  }, [focus, releaseId, requests])

  const expandNode = useCallback((nodeId: string) => {
    if (cursors[nodeId] === null) return
    void requests.run('directory:' + nodeId, () => {
      set((state) => ({ ...state, expanding: [...state.expanding, nodeId], error: undefined }))
      return readStructuralConnectionPage({ releaseId, sourceNodeId: nodeId, cursor: cursors[nodeId] ?? undefined })
    }, (page) => set((state) => ({
      ...state,
      projection: mergeStructuralConnections(state.projection, page.connections),
      cursors: { ...state.cursors, [nodeId]: page.nextCursor ?? null },
      expanding: state.expanding.filter((id) => id !== nodeId),
    })), (error) => set((state) => ({
      ...state, error, expanding: state.expanding.filter((id) => id !== nodeId),
    })))
  }, [cursors, releaseId, requests])

  const selectEdge = useCallback((id: string) => set((state) => ({ ...state, selectedEdgeId: id })), [])

  function toggleCandidates() {
    if (!focus) return
    if (candidateTotal !== undefined) {
      set((state) => ({
        ...state, candidateTotal: undefined, selectedEdgeId: undefined,
        projection: removeCandidateLayer(state.projection, focus.knowledgeId),
      }))
      return
    }
    void requests.run('candidates', async (current) => {
      set((state) => ({ ...state, loadingCandidates: true, error: undefined }))
      let cursor: string | undefined
      let total = 0
      const candidates: Awaited<ReturnType<typeof readIncidentCandidatePage>>['candidates'][number][] = []
      do {
        const page = await readIncidentCandidatePage({ releaseId, knowledgeId: focus.knowledgeId, cursor })
        if (!current()) return
        candidates.push(...page.candidates)
        cursor = page.nextCursor
        total = page.totalCount
      } while (cursor)
      const titles = endpointTitles(projection, [focus])
      // Reopening should not require another title read, nor leave candidate
      // nodes on the canvas while hidden. This cache dies with the focus.
      const ids = endpointIds(candidates)
      for (const [id, title] of view.endpointCache ?? []) {
        if (!titles.has(id) || titles.get(id) === id) titles.set(id, title)
      }
      const missing = ids.filter((id) => id !== focus.knowledgeId && (!titles.has(id) || titles.get(id) === id))
      const entries = await Promise.all(missing.map((knowledgeId) => readKnowledgeGraphEntry({ releaseId, knowledgeId })))
      entries.forEach((entry) => titles.set(entry.knowledgeId, entry.title))
      const endpointCache = new Map(ids.map((id) => [id, titles.get(id) ?? id]))
      return { candidates, total, titles, endpointCache }
    }, (result) => {
      if (!result) return
      set((state) => ({
        ...state,
        projection: mergeRelationCandidates(state.projection, result.candidates, result.titles),
        candidateTotal: result.total, loadingCandidates: false, endpointCache: result.endpointCache,
      }))
    }, (error) => set((state) => ({ ...state, error, loadingCandidates: false })))
  }

  return {
    ...view,
    loadingNodeId: expanding.at(-1),
    selectedEdge: projection.edges.find((edge) => edge.id === selectedEdgeId),
    selectEdge,
    expandNode,
    toggleCandidates,
  }
}

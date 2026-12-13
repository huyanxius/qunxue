import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  endpointIds, endpointTitles, hydrateEntries, initialProjection, readCenter, removeCandidateLayer,
} from './graphNeighborhood'
import {
  mergeGraphEntries, mergeRelationCandidates, mergeReviewedRelations, mergeStructuralConnections,
} from './knowledgeGraphAdapter'
import { readIncidentCandidatePage, readIncidentRelationPage, readStructuralConnectionPage } from './knowledgeGraphApi'
import { useGraphRequests } from './useGraphRequests'

type Center = Awaited<ReturnType<typeof readCenter>>
type StructureLayer = keyof Center['structureCursors']
type Neighborhood = Partial<Center> & {
  scope: string
  projection: Center['projection']
  loadingCenter: boolean
  directoryCursor?: { nodeId: string; cursor: string }
  candidateCursor?: string
  candidateTotal?: number
  selectedEdgeId?: string
  error?: unknown
  candidateError?: unknown
}

export function useGraphNeighborhood(
  releaseId: string, centerId: string, pendingEnabled: boolean, captureResults: () => () => void,
) {
  const scope = JSON.stringify([releaseId, centerId])
  const network = useGraphRequests(scope)
  const candidates = useGraphRequests(JSON.stringify([scope, pendingEnabled]))
  const initial = useMemo<Neighborhood>(() => ({
    scope, projection: initialProjection(releaseId || 'current'), loadingCenter: Boolean(releaseId && centerId),
  }), [scope, releaseId, centerId])
  const [snapshot, set] = useState(initial)
  const view = snapshot.scope === scope ? snapshot : initial
  const { focus, projection, structureCursors, relationCursor, selectedEdgeId } = view
  const latest = useRef(projection)
  useLayoutEffect(() => { latest.current = projection }, [projection])
  useLayoutEffect(() => { set(initial) }, [initial])

  useEffect(() => {
    if (!releaseId || !centerId) return
    const closeSearch = captureResults()
    void network.run('center', () => readCenter(releaseId, centerId), (result) => {
      set({ ...result, scope, loadingCenter: false })
      closeSearch()
    }, (error) => set((current) => ({ ...current, loadingCenter: false, error })))
  }, [centerId, captureResults, network, releaseId, scope])

  // A candidate page and its endpoint reads belong to the visible layer, not
  // just to a center ID. Closing the layer invalidates both stages immediately.
  const loadCandidates = useCallback((cursor?: string) => {
    if (!releaseId || !focus || !pendingEnabled) return
    void candidates.run('page', async (current) => {
      set((state) => ({ ...state, candidateError: undefined }))
      const page = await readIncidentCandidatePage({
        releaseId, knowledgeId: focus.knowledgeId, ...(cursor ? { cursor } : {}),
      })
      if (!current()) return
      const entries = await hydrateEntries({
        releaseId, projection: latest.current, knowledgeIds: endpointIds(page.candidates),
      })
      return { page, entries }
    }, (result) => {
      if (!result) return
      const { page, entries } = result
      set((state) => ({
        ...state,
        projection: mergeRelationCandidates(
          mergeGraphEntries(state.projection, entries), page.candidates, endpointTitles(state.projection, entries),
        ),
        candidateCursor: page.nextCursor,
        candidateTotal: page.totalCount,
      }))
    }, (candidateError) => set((state) => ({ ...state, candidateError })))
  }, [releaseId, focus, candidates, pendingEnabled])

  useLayoutEffect(() => {
    if (pendingEnabled) return
    set((state) => {
      const filtered = removeCandidateLayer(state.projection, state.focus?.knowledgeId)
      if (filtered === state.projection && !state.candidateError && state.candidateTotal === undefined) return state
      return {
        ...state, projection: filtered, candidateCursor: undefined, candidateTotal: undefined, candidateError: undefined,
        selectedEdgeId: filtered.edges.some((edge) => edge.id === state.selectedEdgeId) ? state.selectedEdgeId : undefined,
      }
    })
  }, [pendingEnabled])
  useEffect(() => { loadCandidates() }, [loadCandidates])

  function fail(error: unknown) {
    set((state) => ({ ...state, error }))
  }

  function expandDirectory(nodeId: string, cursor?: string) {
    void network.run('directory:' + nodeId, () => readStructuralConnectionPage({
      releaseId, sourceNodeId: nodeId, ...(cursor ? { cursor } : {}),
    }), (page) => set((state) => ({
      ...state, error: undefined,
      projection: mergeStructuralConnections(state.projection, page.connections),
      directoryCursor: page.nextCursor ? { nodeId, cursor: page.nextCursor } : undefined,
    })), fail)
  }

  function loadMoreStructure(layer: StructureLayer) {
    const cursor = structureCursors?.[layer]
    const sourceNodeId = layer === 'children' ? focus?.knowledgeId : focus?.directoryPath.at(-1)?.nodeId
    if (!sourceNodeId || !cursor || !structureCursors) return
    void network.run(layer, () => readStructuralConnectionPage({
      releaseId, sourceNodeId, cursor,
    }), (page) => set((state) => ({
      ...state, error: undefined,
      projection: mergeStructuralConnections(state.projection, page.connections),
      structureCursors: { ...(state.structureCursors ?? structureCursors), [layer]: page.nextCursor },
    })), fail)
  }

  function loadMoreRelations() {
    if (!focus || !relationCursor) return
    void network.run('relations', async (current) => {
      const page = await readIncidentRelationPage({ releaseId, knowledgeId: focus.knowledgeId, cursor: relationCursor })
      if (!current()) return
      const entries = await hydrateEntries({ releaseId, projection, knowledgeIds: endpointIds(page.relations) })
      return { page, entries }
    }, (result) => {
      if (!result) return
      const { page, entries } = result
      set((state) => ({
        ...state, error: undefined,
        projection: mergeGraphEntries(mergeReviewedRelations(state.projection, page.relations), entries),
        relationCursor: page.nextCursor,
        relationTotal: page.totalCount,
      }))
    }, fail)
  }

  return {
    ...view,
    error: view.candidateError ?? view.error,
    selectedEdge: projection.edges.find((edge) => edge.id === selectedEdgeId),
    selectEdge: (id: string) => set((state) => ({ ...state, selectedEdgeId: id })),
    expandDirectory,
    loadMoreStructure,
    loadMoreRelations,
    loadMoreCandidates: () => { if (view.candidateCursor) loadCandidates(view.candidateCursor) },
  }
}

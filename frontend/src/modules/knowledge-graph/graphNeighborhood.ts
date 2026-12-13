import {
  mergeDirectoryPath,
  mergeGraphEntries,
  mergeReviewedRelations,
  mergeStructuralConnections,
} from './knowledgeGraphAdapter'
import {
  readIncidentRelationPage,
  readKnowledgeGraphFocusEntry,
  readStructuralConnectionPage,
} from './knowledgeGraphApi'
import type {
  KnowledgeGraphFocusEntry,
  KnowledgeGraphProjection,
} from './types'

const dimensions = [
  ['D1', '本体论'],
  ['D2', '实践论'],
  ['D3', '方法论'],
  ['D4', '价值论'],
  ['D5', '认识论'],
  ['D6', '学派传统'],
  ['D7', '学科史'],
] as const


export function initialProjection(releaseId: string): KnowledgeGraphProjection {
  return {
    releaseId,
    nodes: dimensions.map(([id, label]) => ({ id, label, nodeType: 'dimension' })),
    edges: [],
  }
}

function focusProjection(
  releaseId: string,
  focus: KnowledgeGraphFocusEntry,
): KnowledgeGraphProjection {
  return mergeGraphEntries({ releaseId, nodes: [], edges: [] }, [focus])
}

export function removeCandidateLayer(
  projection: KnowledgeGraphProjection,
  focusNodeId?: string,
) {
  const candidateEdges = projection.edges.filter((edge) => edge.layer === 'candidate')
  if (candidateEdges.length === 0) return projection
  const candidateNodeIds = new Set(candidateEdges.flatMap((edge) => [edge.source, edge.target]))
  const edges = projection.edges.filter((edge) => edge.layer !== 'candidate')
  const retainedNodeIds = new Set(edges.flatMap((edge) => [edge.source, edge.target]))
  if (focusNodeId) retainedNodeIds.add(focusNodeId)
  return {
    ...projection,
    nodes: projection.nodes.filter(
      (node) => !candidateNodeIds.has(node.id) || retainedNodeIds.has(node.id),
    ),
    edges,
  }
}

export function endpointIds(input: readonly { source_knowledge_id: string; target_knowledge_id: string }[]) {
  return [...new Set(input.flatMap((item) => [
    item.source_knowledge_id,
    item.target_knowledge_id,
  ]))]
}

export async function hydrateEntries(input: {
  releaseId: string
  projection: KnowledgeGraphProjection
  knowledgeIds: readonly string[]
}) {
  const knownTitles = new Set(
    input.projection.nodes
      .filter((node) => node.label !== node.id)
      .map((node) => node.id),
  )
  return Promise.all(
    input.knowledgeIds
      .filter((knowledgeId) => !knownTitles.has(knowledgeId))
      .map((knowledgeId) => readKnowledgeGraphFocusEntry({
        releaseId: input.releaseId,
        knowledgeId,
      })),
  )
}

export function endpointTitles(
  projection: KnowledgeGraphProjection,
  entries: readonly KnowledgeGraphFocusEntry[],
) {
  return new Map([
    ...projection.nodes.map((node) => [node.id, node.label] as const),
    ...entries.map((entry) => [entry.knowledgeId, entry.title] as const),
  ])
}

export async function readCenter(releaseId: string, centerId: string) {
  const nextFocus = await readKnowledgeGraphFocusEntry({
    releaseId,
    knowledgeId: centerId,
  })
  let nextProjection = mergeDirectoryPath(
    focusProjection(releaseId, nextFocus),
    nextFocus,
  )

  const parentNodeId = nextFocus.directoryPath.at(-1)?.nodeId
  const [children, siblings, relations] = await Promise.all([
    readStructuralConnectionPage({
      releaseId,
      sourceNodeId: nextFocus.knowledgeId,
    }),
    parentNodeId ? readStructuralConnectionPage({
      releaseId,
      sourceNodeId: parentNodeId,
    }) : Promise.resolve<Awaited<ReturnType<typeof readStructuralConnectionPage>>>({ connections: [], nextCursor: undefined }),
    readIncidentRelationPage({
      releaseId,
      knowledgeId: nextFocus.knowledgeId,
    }),
  ])
  nextProjection = mergeStructuralConnections(nextProjection, children.connections)
  nextProjection = mergeStructuralConnections(
    nextProjection,
    siblings.connections.filter(
      (connection) => connection.target_node_id !== nextFocus.knowledgeId,
    ),
  )
  nextProjection = mergeReviewedRelations(nextProjection, relations.relations)
  const relatedEntries = await hydrateEntries({
    releaseId,
    projection: nextProjection,
    knowledgeIds: endpointIds(relations.relations),
  })
  nextProjection = mergeGraphEntries(nextProjection, relatedEntries)

  return {
    projection: nextProjection,
    focus: nextFocus,
    structureCursors: { children: children.nextCursor, siblings: siblings.nextCursor },
    relationCursor: relations.nextCursor,
    relationTotal: relations.totalCount,
  }
}

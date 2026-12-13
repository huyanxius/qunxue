import { useAppLocale } from '../../i18n/appLocale'
import { prefersReducedMotion } from '../../styles/appearanceSubscriptions'
import { BrandLoading } from '../../ui/BrandLoading'
import {
  ArrowUpRightIcon,
  CrosshairIcon,
  ListBulletsIcon,
  GraphIcon,
  QuestionIcon, EyeIcon, BooksIcon, TargetIcon, WarningCircleIcon, IntersectIcon, FileTextIcon,
  ArrowsClockwiseIcon, ArrowsOutIcon,
  QuotesIcon,
  XIcon,
} from '@phosphor-icons/react'
import {
  BaseEdge, EdgeLabelRenderer, getBezierPath, applyNodeChanges,
  type EdgeProps,
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  NodeToolbar,
  Position,
  ReactFlow,
  type Edge,
  type FitViewOptions,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
  type XYPosition,
} from '@xyflow/react'
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'

import type {
  ResearchCanvasEdge,
  ResearchCanvasNode,
  ResearchCanvasNodeKind,
  ResearchCanvasProjection,
} from '../../modules/research-workspace'
import { arrangeResearchCanvas, researchCanvasStages, CANVAS_CARD_SIZE, CANVAS_COLUMN_GAP } from '../../modules/research-workspace'
import { canvasSuggestions } from '../../modules/research-agent'
import { CanvasCardEditor } from './CanvasCardEditor'
import { canvasCardKey, useCanvasCardOwner } from './canvasCardSession'
import type { ResearchMapCanvasProps } from './ResearchMapFrame'
import { getResearchMapCopy } from './researchMapCopy'

type ArgumentNodeData = {
  node: ResearchCanvasNode
  stage?: number
  hasSuggestion?: boolean
  onFocus: (node: ResearchCanvasNode) => void
  onContinue: (node: ResearchCanvasNode) => void
  sourcePosition?: Position
  targetPosition?: Position
}

type ArgumentFlowNode = Node<ArgumentNodeData, 'argument'>
type FocusDepth = 1 | 2 | 'all'

function fitCanvasView(flow: ReactFlowInstance<ArgumentFlowNode, Edge> | null, options: FitViewOptions<ArgumentFlowNode>) {
  void flow?.fitView(prefersReducedMotion() ? { ...options, duration: 0 } : options)
}

const EMPTY_EXPANDED_NODE_CONTENT: Readonly<Record<string, ReactNode>> = {}
const ExpandedNodeContentContext = createContext<Readonly<Record<string, ReactNode>>>(EMPTY_EXPANDED_NODE_CONTENT)

const kindIcons = { question: QuestionIcon, phenomenon: EyeIcon, theory: BooksIcon, claim: TargetIcon,
  evidence: QuotesIcon, gap: WarningCircleIcon, synthesis: IntersectIcon, document: FileTextIcon }

const nodeKinds = Object.keys(kindIcons) as ResearchCanvasNodeKind[]

function CardHandles() {
  return <>{[Position.Left, Position.Right, Position.Top, Position.Bottom].map(position => <span key={position}>
    <Handle id={`in-${position}`} type="target" position={position} className="research-argument-node__handle" />
    <Handle id={`out-${position}`} type="source" position={position} className="research-argument-node__handle" />
  </span>)}</>
}

function ArgumentNode({ data, selected }: NodeProps<ArgumentFlowNode>) {
  const copy = getResearchMapCopy(useAppLocale().locale)
  const { node } = data
  const expandedContent = useContext(ExpandedNodeContentContext)[node.id]
  const Icon = kindIcons[node.kind]
  if (data.stage !== undefined) {
    const stage = copy.stage(researchCanvasStages[data.stage])
    return <div className="research-map__stage"><span>0{data.stage + 1}</span><div><h2>{stage.title}</h2><p>{stage.description}</p></div></div>
  }
  if (expandedContent) {
    return (
      <article className="research-document-map-node is-expanded nodrag nowheel">
        <CardHandles />
        {expandedContent}

      </article>
    )
  }
  const activity = data.hasSuggestion ? copy.node.suggestion
    : node.userEdited ? copy.node.edited
      : node.citationIds.length ? copy.node.evidenceCount(node.citationIds.length)
        : node.kind === 'gap' ? copy.node.missingEvidence
          : node.kind === 'document' ? copy.node.openDocument : copy.node.inProgress
  return (
    <article className={`research-argument-node is-${node.kind} ${selected ? 'is-selected' : ''}`}>
      <CardHandles />
      <NodeToolbar isVisible={selected} position={Position.Top} offset={10}>
        <div className="research-argument-node__toolbar">
          <button type="button" className="nodrag" onClick={() => data.onFocus(node)}><CrosshairIcon size={13} />{copy.node.focus}</button>
          <button type="button" className="nodrag" onClick={() => data.onContinue(node)}>{copy.node.continue}<ArrowUpRightIcon size={13} /></button>
        </div>
      </NodeToolbar>
      <div className="research-argument-node__meta"><span><Icon size={16} />{copy.node.kinds[node.kind]}</span></div>
      <h3>{node.title}</h3>
      {node.summary ? <p>{node.summary}</p> : null}
      <footer><span>{copy.node.statuses[node.status]}</span><span>{activity}</span></footer>


    </article>
  )
}

const nodeTypes = { argument: ArgumentNode }

export function ResearchMapGraph({
  projection,
  conversation = null,
  onConversationChange,
  selectedNodeId = null,
  onSelectNode,
  onClearSelection,
  onContinueNode,
  onOpenCitation,
  expandedNodeContent = EMPTY_EXPANDED_NODE_CONTENT,
  canvasRef,
  visible,
}: ResearchMapCanvasProps & { canvasRef: RefObject<HTMLElement | null>; visible: boolean }) {
  const copy = getResearchMapCopy(useAppLocale().locale)
  const editor = useCanvasCardOwner(conversation, onConversationChange)
  const suggestions = useMemo(() => {
    const forNode = canvasSuggestions(conversation)
    const matching = new Set<string>()
    for (const node of conversation?.research_map?.nodes ?? []) {
      if (forNode(node).length) matching.add(node.id)
    }
    return { matching, forNode }
  }, [conversation])
  const [flowNodes, setFlowNodes] = useState<ArgumentFlowNode[]>([])
  const [flowEdges, setFlowEdges] = useState<Edge[]>([])
  const [listOpen, setListOpen] = useState(false)
  const [focusDepth, setFocusDepth] = useState<FocusDepth>('all')
  const [allRelations, setAllRelations] = useState(false)
  const [layoutRevision, setLayoutRevision] = useState(0)
  const positionsRef = useRef(new Map<string, XYPosition>())
  const hasFitted = useRef(false)
  const flowRef = useRef<ReactFlowInstance<ArgumentFlowNode, Edge> | null>(null)
  const onSelectNodeRef = useRef(onSelectNode)
  const onContinueNodeRef = useRef(onContinueNode)
  onSelectNodeRef.current = onSelectNode
  onContinueNodeRef.current = onContinueNode

  const selectedNode = projection.nodes.find((node) => node.id === selectedNodeId) ?? null
  const editable = selectedNode && conversation?.research_map?.nodes.find((node) => node.id === selectedNode.id)
  const hasDocumentNodes = projection.nodes.some((node) => node.kind === 'document')
  const visibleProjection = useMemo(
    () => filterProjection(projection, selectedNodeId, focusDepth),
    [focusDepth, projection, selectedNodeId],
  )
  useEffect(() => {
    positionsRef.current.clear(); hasFitted.current = false
    setLayoutRevision(value => value + 1)
  }, [conversation?.conversation_id])
  useEffect(() => {
    positionsRef.current = arrangeResearchCanvas(projection.nodes, positionsRef.current)
    if (!hasFitted.current && projection.nodes.length) {
      hasFitted.current = true
      requestAnimationFrame(() => fitCanvasView(flowRef.current, { padding: 0.15, maxZoom: 0.9, duration: 300 }))
    }
  }, [projection.nodes, layoutRevision])

  useEffect(() => {
    const positions = arrangeResearchCanvas(projection.nodes, positionsRef.current)
    positionsRef.current = positions
    const visibleIds = new Set(visibleProjection.nodes.map(node => node.id))
    const nodes: ArgumentFlowNode[] = projection.nodes.map(node => ({
      id: node.id, type: 'argument', position: positions.get(node.id)!, selected: node.id === selectedNodeId,
      hidden: !visibleIds.has(node.id), style: CANVAS_CARD_SIZE,
      data: { node, hasSuggestion: suggestions.matching.has(node.id), onFocus: value => { onSelectNodeRef.current?.(value); setFocusDepth(1) }, onContinue: value => onContinueNodeRef.current?.(value) },
      ariaLabel: copy.node.label(copy.node.kinds[node.kind], node.title),
    }))
    if (projection.nodes.length) researchCanvasStages.forEach((stage, index) => {
      if (!projection.nodes.some(node => (stage.kinds as readonly string[]).includes(node.kind))) return
      nodes.push({ id: `canvas-stage-${index}`, type: 'argument', position: { x: index * CANVAS_COLUMN_GAP, y: 0 },
        selectable: false, draggable: false, focusable: false, style: { width: CANVAS_CARD_SIZE.width, height: 60 },
        data: { node: projection.nodes[0], stage: index, onFocus: () => {}, onContinue: () => {} } })
    })
    setFlowNodes(nodes)
    setFlowEdges(visibleProjection.edges.filter(edge => positions.has(edge.source) && positions.has(edge.target)).map((edge, index) => {
      const from = positions.get(edge.source)!, to = positions.get(edge.target)!
      const sameColumn = Math.abs(from.x - to.x) < CANVAS_CARD_SIZE.width
      const backwards = from.x > to.x
      const sameNode = edge.source === edge.target
      const bypass = sameColumn && Math.abs(from.y - to.y) > 300
      const sourceSide = sameNode || bypass ? Position.Right : sameColumn ? (from.y < to.y ? Position.Bottom : Position.Top) : backwards ? Position.Left : Position.Right
      const targetSide = sameNode ? Position.Bottom : bypass ? Position.Right : sameColumn ? (from.y < to.y ? Position.Top : Position.Bottom) : backwards ? Position.Right : Position.Left
      const active = edge.source === selectedNodeId || edge.target === selectedNodeId
      return { id: edge.id, source: edge.source, target: edge.target, type: 'researchCurve',
        sourceHandle: `out-${sourceSide}`, targetHandle: `in-${targetSide}`,
        data: { label: edge.label === '' ? '' : edge.label || copy.relations[edge.relation], visible: allRelations || active, lane: index % 4, loop: edge.source === edge.target },
        markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12, color: relationColor(edge.relation) },
        style: { stroke: relationColor(edge.relation), strokeWidth: active ? 1.8 : 1.25, opacity: selectedNodeId && !active && !allRelations ? 0.12 : 0.55,
          strokeDasharray: edge.relation === 'challenges' ? '5 4' : undefined },
      }
    }))
  }, [projection, visibleProjection, selectedNodeId, allRelations, layoutRevision, suggestions, copy])

  useEffect(() => {
    if (!listOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setListOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [listOpen])

  const counts = useMemo(() => Object.fromEntries(
    nodeKinds.map((kind) => [kind, projection.nodes.filter((node) => node.kind === kind).length]),
  ) as Record<ResearchCanvasNodeKind, number>, [projection.nodes])

  function selectNode(node: ResearchCanvasNode) {
    onSelectNode?.(node)
  }

  function clearSelection() {
    setFocusDepth('all')
    onClearSelection?.()
  }

  if (!visible) return null

  return (
    <>
        <ExpandedNodeContentContext.Provider value={expandedNodeContent}>
        <ReactFlow<ArgumentFlowNode, Edge>
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={changes => setFlowNodes(nodes => applyNodeChanges(changes, nodes))}
          onNodeDragStop={(_, node) => { positionsRef.current.set(node.id, node.position); setLayoutRevision(value => value + 1) }}
          onInit={(instance) => { flowRef.current = instance }}
          onNodeClick={(_, flowNode) => { if (flowNode.data.stage === undefined) selectNode(flowNode.data.node) }}
          onNodeDoubleClick={(_, flowNode) => { if (flowNode.data.stage === undefined) onContinueNode?.(flowNode.data.node) }}
          onPaneClick={clearSelection}
          nodesDraggable
          nodesConnectable={false}
          elementsSelectable
          fitView
          minZoom={0.08}
          maxZoom={1.7}
          proOptions={{ hideAttribution: true }}
          aria-label={projection.nodes.length ? copy.surface.interactive : copy.surface.emptyCanvas}
        >
          {projection.nodes.length ? <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#d8d6cf" /> : null}
          {projection.nodes.length ? <Controls position="bottom-left" showInteractive={false} /> : null}
          {!hasDocumentNodes && projection.nodes.length >= 16 ? (
            <MiniMap
              position="bottom-left"
              pannable
              zoomable
              nodeColor={(node) => minimapColor((node.data as ArgumentNodeData).node.kind)}
              maskColor="rgb(247 247 244 / 72%)"
            />
          ) : null}
        </ReactFlow>
        </ExpandedNodeContentContext.Provider>
        {projection.nodes.length ? (
          <>
            {['thinking', 'retrieving', 'answering'].includes(projection.status) ? <div className="research-map__layout-status"><BrandLoading compact message={projection.status === 'retrieving' ? copy.surface.retrieving : copy.surface.working} />{selectedNode ? <span> · {selectedNode.title}</span> : null}</div> : null}

            <div className="research-map__toolbar">
              <nav className="research-map__depth" aria-label={copy.toolbar.focusLabel}>
                <span>{copy.toolbar.scope}</span>
                {([1, 2, 'all'] as const).map((depth) => (
                  <button
                    key={depth}
                    type="button"
                    className={focusDepth === depth ? 'is-active' : ''}
                    disabled={depth !== 'all' && !selectedNode}
                    aria-pressed={focusDepth === depth}
                    onClick={() => setFocusDepth(depth)}
                  >{copy.toolbar.depth[depth]}</button>
                ))}
              </nav>
              <button type="button" className="research-map__directory-toggle" aria-label={copy.toolbar.showRelations} title={copy.toolbar.relations === null ? copy.toolbar.showRelations : undefined} aria-pressed={allRelations} onClick={() => setAllRelations(value => !value)}>{copy.toolbar.relations ?? <GraphIcon size={16} aria-hidden="true" />}</button>
              <button type="button" className="research-map__directory-toggle" aria-label={copy.toolbar.fullscreen} onClick={() => { void canvasRef.current?.requestFullscreen?.().catch(() => undefined) }}><ArrowsOutIcon size={16} /></button>
              <button type="button" className="research-map__directory-toggle" aria-label={copy.toolbar.rearrange} onClick={() => { positionsRef.current.clear(); hasFitted.current = false; setLayoutRevision(value => value + 1) }}><ArrowsClockwiseIcon size={16} /></button>
              <button className="research-map__directory-toggle" type="button" title={copy.toolbar.directory} aria-label={copy.toolbar.openDirectory} aria-pressed={listOpen} onClick={() => setListOpen((value) => !value)}><ListBulletsIcon size={16} /></button>
            </div>

            {selectedNode && selectedNode.kind !== 'document' ? (
              <aside className="research-map__inspector" aria-label={copy.inspector.label}>
                <header><span>{copy.node.kinds[selectedNode.kind]}</span><button type="button" aria-label={copy.inspector.close} onClick={clearSelection}><XIcon size={15} /></button></header>
                <div className={`research-map__inspector-mark is-${selectedNode.kind}`}>{(() => { const Icon = kindIcons[selectedNode.kind]; return <Icon size={17} /> })()}</div>
                <h3>{selectedNode.title}</h3>
                <p>{selectedNode.summary || copy.inspector.noSummary}</p>
                <dl>
                  <div><dt>{copy.inspector.status}</dt><dd>{copy.node.statuses[selectedNode.status]}</dd></div>
                  <div><dt>{copy.inspector.connections}</dt><dd>{copy.inspector.connectionCount(connectionCount(projection.edges, selectedNode.id))}</dd></div>
                  <div><dt>{copy.inspector.evidence}</dt><dd>{selectedNode.citationIds.length ? copy.inspector.evidenceCount(selectedNode.citationIds.length) : copy.inspector.noEvidence}</dd></div>
                </dl>
                {selectedNode.citationIds.length ? (
                  <div className="research-map__inspector-citations">
                    {selectedNode.citationIds.map((id, index) => <button type="button" key={id} onClick={() => onOpenCitation?.(id)}>{copy.inspector.evidenceItem(index + 1)}<ArrowUpRightIcon size={12} /></button>)}
                  </div>
                ) : null}
                {conversation && onConversationChange && editable ? (
                  <CanvasCardEditor
                    key={canvasCardKey(conversation, editable)}
                    {...editor}
                    conversation={conversation}
                    node={editable}
                    suggestions={suggestions.forNode(editable)}
                  />
                ) : <p className="research-map__formal-note">{copy.inspector.formalRecord}</p>}
                <button type="button" className="research-map__inspector-primary" onClick={() => onContinueNode?.(selectedNode)}>{copy.inspector.continue}<ArrowUpRightIcon size={14} /></button>
              </aside>
            ) : null}

            {listOpen ? (
              <aside className="research-map__list" role="region" aria-label={copy.directory.label}>
                <div className="research-map__list-header"><div><span>{copy.directory.heading}</span><strong>{copy.directory.count(projection.nodes.length)}</strong></div><button type="button" aria-label={copy.directory.close} onClick={() => setListOpen(false)}><XIcon size={15} /></button></div>
                <div className="research-map__list-groups">
                  {nodeKinds.map((kind) => counts[kind] ? (
                    <section key={kind}>
                      <h3>{copy.node.kinds[kind]}<span>{counts[kind]}</span></h3>
                      {projection.nodes.filter((node) => node.kind === kind).map((node) => (
                        <button type="button" key={node.id} className={node.id === selectedNodeId ? 'is-selected' : ''} onClick={() => { selectNode(node); setListOpen(false); fitCanvasView(flowRef.current, { nodes: [{ id: node.id }], padding: .4, maxZoom: .95, duration: 250 }) }}><i className={`is-${kind}`} /><span>{node.title}</span></button>
                      ))}
                    </section>
                  ) : null)}
                </div>
              </aside>
            ) : null}
          </>
        ) : null}
    </>
  )
}

function ResearchCurve(props: EdgeProps) {
  const [hovered, setHovered] = useState(false)
  const data = props.data as { label: string; visible: boolean; lane: number; loop: boolean }
  let [path, x, y] = getBezierPath({ ...props, curvature: 0.4 })
  if (data.loop) {
    const right = props.sourceX + 90
    path = `M ${props.sourceX} ${props.sourceY} C ${right} ${props.sourceY}, ${right} ${props.targetY + 70}, ${props.targetX} ${props.targetY + 70} C ${props.targetX} ${props.targetY + 50}, ${props.targetX} ${props.targetY + 30}, ${props.targetX} ${props.targetY}`
    x = right; y = (props.sourceY + props.targetY) / 2
  } else if (Math.abs(props.sourceX - props.targetX) < 2 && props.sourcePosition !== props.targetPosition) {
    const direction = props.targetY > props.sourceY ? 1 : -1
    path = `M ${props.sourceX} ${props.sourceY} C ${props.sourceX + 26} ${props.sourceY + 20 * direction}, ${props.targetX + 26} ${props.targetY - 20 * direction}, ${props.targetX} ${props.targetY}`
    x = props.sourceX + 19; y = (props.sourceY + props.targetY) / 2
  } else if (Math.abs(props.sourceY - props.targetY) < 2) {
    const lift = data.loop ? 100 : 28 + data.lane * 12
    path = `M ${props.sourceX} ${props.sourceY} C ${props.sourceX + (props.targetX > props.sourceX ? 60 : -60)} ${props.sourceY - lift}, ${props.targetX + (props.targetX > props.sourceX ? -60 : 60)} ${props.targetY - lift}, ${props.targetX} ${props.targetY}`
    x = (props.sourceX + props.targetX) / 2; y = props.sourceY - lift * .75
  }
  return <g onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
    <BaseEdge {...props} path={path} />
    {(data.visible || hovered) && data.label ? <EdgeLabelRenderer><span className="research-map__relation-label" style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}>{data.label}</span></EdgeLabelRenderer> : null}
  </g>
}
const edgeTypes = { researchCurve: ResearchCurve }

function filterProjection(
  projection: ResearchCanvasProjection,
  selectedNodeId: string | null,
  depth: FocusDepth,
): ResearchCanvasProjection {
  if (!selectedNodeId || depth === 'all') return projection
  const visible = new Set([selectedNodeId])
  let frontier = new Set([selectedNodeId])
  for (let step = 0; step < depth; step += 1) {
    const next = new Set<string>()
    for (const edge of projection.edges) {
      if (frontier.has(edge.source)) next.add(edge.target)
      if (frontier.has(edge.target)) next.add(edge.source)
    }
    for (const id of next) visible.add(id)
    frontier = next
  }
  return {
    ...projection,
    nodes: projection.nodes.filter((node) => visible.has(node.id)),
    edges: projection.edges.filter((edge) => visible.has(edge.source) && visible.has(edge.target)),
  }
}

function connectionCount(edges: ResearchCanvasEdge[], nodeId: string) {
  return edges.filter((edge) => edge.source === nodeId || edge.target === nodeId).length
}

function relationColor(relation: ResearchCanvasEdge['relation']) {
  if (relation === 'supports') return '#5d7869'
  if (relation === 'challenges') return '#a75b49'
  if (relation === 'derives') return '#5c7184'
  if (relation === 'refines') return '#9a7742'
  return '#9a9a92'
}

function minimapColor(kind: ResearchCanvasNodeKind) {
  if (kind === 'question') return '#292d2a'
  if (kind === 'phenomenon') return '#9a7742'
  if (kind === 'theory') return '#6c7b89'
  if (kind === 'claim') return '#4f6f60'
  if (kind === 'evidence') return '#8b988e'
  if (kind === 'gap') return '#aa6755'
  if (kind === 'document') return '#2f312e'
  return '#765f84'
}

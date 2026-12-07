import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'

// Keep the library stylesheet ahead of the shared map skin even when graph JS is deferred.
import '@xyflow/react/dist/style.css'
import { ErrorState, LoadingState } from '../../ui/FeedbackStates'
import { FocusedMapDocument, ResearchMapFrame, type ResearchMapCanvasProps } from './ResearchMapFrame'

function EmptyMapSurface() {
  return <div className="absolute inset-0" aria-label="空白研究画布" />
}

function UnavailableGraph({ visible, projection }: Pick<ResearchMapCanvasProps, 'projection'> & { visible: boolean }) {
  if (!visible) return null
  if (!projection.nodes.length) return <EmptyMapSurface />
  return <ErrorState title="研究地图暂时无法加载" detail="对话和研究资料仍可使用。保存编辑后，再刷新页面重试。" />
}

const LazyResearchMapGraph = lazy(() => import('./ResearchMapGraph').then(
  ({ ResearchMapGraph }) => ({ default: ResearchMapGraph }),
  () => ({ default: UnavailableGraph }),
))

export function ResearchMapCanvas(props: ResearchMapCanvasProps) {
  const canvasRef = useRef<HTMLElement>(null)
  const empty = props.projection.nodes.length === 0
  const focusedDocument = Object.values(props.expandedNodeContent ?? {})[0]
  const needsGraph = !empty && !focusedDocument
  const [openedGraph, setOpenedGraph] = useState(needsGraph)

  useLayoutEffect(() => {
    // Keep the state of a visited graph while a document is in focus.
    if (needsGraph) setOpenedGraph(true)
  }, [needsGraph])

  const graphLoading = needsGraph ? <LoadingState message="正在打开研究地图…" /> : null
  return (
    <ResearchMapFrame canvasRef={canvasRef} empty={empty} idleActions={props.idleActions}>
      {focusedDocument ? <FocusedMapDocument>{focusedDocument}</FocusedMapDocument> : null}
      {empty && !focusedDocument && !openedGraph ? <EmptyMapSurface /> : null}
      {openedGraph ? (
        <Suspense fallback={graphLoading}>
          <LazyResearchMapGraph {...props} canvasRef={canvasRef} visible={!focusedDocument} />
        </Suspense>
      ) : graphLoading}
    </ResearchMapFrame>
  )
}

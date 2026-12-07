import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'

// Keep the library stylesheet ahead of the shared map skin even when graph JS is deferred.
import '@xyflow/react/dist/style.css'
import { useAppLocale } from '../../i18n/appLocale'
import { ErrorState, LoadingState } from '../../ui/FeedbackStates'
import { FocusedMapDocument, ResearchMapFrame, type ResearchMapCanvasProps } from './ResearchMapFrame'

import { getResearchMapCopy } from './researchMapCopy'

function EmptyMapSurface({ label }: { label: string }) {
  return <div className="absolute inset-0" aria-label={label} />
}

function UnavailableGraph({ visible, projection }: Pick<ResearchMapCanvasProps, 'projection'> & { visible: boolean }) {
  const { surface } = getResearchMapCopy(useAppLocale().locale)
  if (!visible) return null
  if (!projection.nodes.length) return <EmptyMapSurface label={surface.emptyCanvas} />
  return <ErrorState title={surface.loadFailed} detail={surface.recover} />
}

const LazyResearchMapGraph = lazy(() => import('./ResearchMapGraph').then(
  ({ ResearchMapGraph }) => ({ default: ResearchMapGraph }),
  () => ({ default: UnavailableGraph }),
))

export function ResearchMapCanvas(props: ResearchMapCanvasProps) {
  const { surface } = getResearchMapCopy(useAppLocale().locale)
  const canvasRef = useRef<HTMLElement>(null)
  const empty = props.projection.nodes.length === 0
  const focusedDocument = Object.values(props.expandedNodeContent ?? {})[0]
  const needsGraph = !empty && !focusedDocument
  const [openedGraph, setOpenedGraph] = useState(needsGraph)

  useLayoutEffect(() => {
    // Keep the state of a visited graph while a document is in focus.
    if (needsGraph) setOpenedGraph(true)
  }, [needsGraph])

  const graphLoading = needsGraph ? <LoadingState message={surface.opening} /> : null
  return (
    <ResearchMapFrame canvasRef={canvasRef} empty={empty} idleActions={props.idleActions}>
      {focusedDocument ? <FocusedMapDocument>{focusedDocument}</FocusedMapDocument> : null}
      {empty && !focusedDocument && !openedGraph ? <EmptyMapSurface label={surface.emptyCanvas} /> : null}
      {openedGraph ? (
        <Suspense fallback={graphLoading}>
          <LazyResearchMapGraph {...props} canvasRef={canvasRef} visible={!focusedDocument} />
        </Suspense>
      ) : graphLoading}
    </ResearchMapFrame>
  )
}

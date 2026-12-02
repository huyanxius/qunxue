import { lazy, Suspense, type ComponentProps, type PropsWithChildren } from 'react'
import { BrandLoading } from '../../ui/BrandLoading'
import { ErrorState } from '../../ui/FeedbackStates'
import { RecoveryBoundary } from '../../ui/RecoveryBoundary'

// The workspace toolbar uses these styles before the graph renderer mounts.
import './KnowledgeGraph.css'

const LazyKnowledgeGraph = lazy(() =>
  import('./KnowledgeGraph').then(({ KnowledgeGraph }) => ({ default: KnowledgeGraph })),
)
const LazyObsidianKnowledgeGraph = lazy(() =>
  import('./ObsidianKnowledgeGraph').then(({ ObsidianKnowledgeGraph }) => ({ default: ObsidianKnowledgeGraph })),
)

function GraphRendererBoundary({ children }: PropsWithChildren) {
  return (
    <RecoveryBoundary renderFallback={() => (
      <ErrorState
        title="图谱画布暂时无法加载"
        detail="当前页面的其他功能仍可使用。请刷新浏览器后重试。"
      />
    )}>
      <Suspense fallback={<BrandLoading message="正在加载图谱画布…" />}>
        {children}
      </Suspense>
    </RecoveryBoundary>
  )
}

export function KnowledgeGraph(props: ComponentProps<typeof LazyKnowledgeGraph>) {
  return <GraphRendererBoundary><LazyKnowledgeGraph {...props} /></GraphRendererBoundary>
}

export function ObsidianKnowledgeGraph(props: ComponentProps<typeof LazyObsidianKnowledgeGraph>) {
  return <GraphRendererBoundary><LazyObsidianKnowledgeGraph {...props} /></GraphRendererBoundary>
}

import { lazy, Suspense, type ComponentProps } from 'react'
import { ErrorState, LoadingState } from '../../ui/FeedbackStates'
import type { ResearchDocumentWorkbench } from './ResearchDocumentWorkbench'

function UnavailableResearchDocument() {
  return (
    <ErrorState
      title="研究文稿暂时打不开"
      detail="已保存的文稿仍然保留。可以重新加载当前页面，或先使用其他研究工具。"
      retryLabel="重新加载页面"
      onRetry={() => window.location.reload()}
      focusRetry
    />
  )
}

// A failed chunk fetch can be cached by this tab. Only handle import failure
// here, so errors inside the loaded editor still use the existing recovery UI.
const DeferredDocumentWorkbench = lazy(() => import('./ResearchDocumentWorkbench').then(
  ({ ResearchDocumentWorkbench }) => ({ default: ResearchDocumentWorkbench }),
  () => ({ default: UnavailableResearchDocument }),
))

export function ResearchDocumentCenter(props: ComponentProps<typeof ResearchDocumentWorkbench>) {
  return (
    <Suspense fallback={<LoadingState message="正在打开研究文稿…" />}>
      <DeferredDocumentWorkbench {...props} />
    </Suspense>
  )
}

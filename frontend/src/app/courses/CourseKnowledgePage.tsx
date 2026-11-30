import { lazy, Suspense } from 'react'

import { BrandLoading } from '../../ui/BrandLoading'
import { PageContent, PageShell } from '../ui/PageShell'
import '../../modules/knowledge-explorer/knowledge-ui.css'
import '../../modules/knowledge-explorer/knowledge-library.css'

const CourseKnowledgePageView = lazy(() => import('./CourseKnowledgePageView'))

export function CourseKnowledgePage() {
  return (
    <Suspense fallback={
      <PageShell workspace defaultRailCollapsed>
        <PageContent><BrandLoading compact message="正在打开课程知识库…" /></PageContent>
      </PageShell>
    }>
      <CourseKnowledgePageView />
    </Suspense>
  )
}

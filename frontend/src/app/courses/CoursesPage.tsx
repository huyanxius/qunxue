import { lazy, Suspense } from 'react'

import { BrandLoading } from '../../ui/BrandLoading'
import { PageContent, PageShell } from '../ui/PageShell'

const CoursesPageView = lazy(() => import('./CoursesPageView'))

/** Keep the course UI out of startup without moving its auth and invitation gates. */
export function CoursesPage() {
  return (
    <Suspense fallback={
      <PageShell wide>
        <PageContent><BrandLoading compact message="正在打开课程…" /></PageContent>
      </PageShell>
    }>
      <CoursesPageView />
    </Suspense>
  )
}

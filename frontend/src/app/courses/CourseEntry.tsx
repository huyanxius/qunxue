import { lazy, Suspense, type ComponentType } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import { BrandLoading } from '../../ui/BrandLoading'
import { ErrorState } from '../../ui/FeedbackStates'
import { PageContent, PageShell } from '../ui/PageShell'

const entryCopy = {
  courses: {
    loading: ['正在打开课程…', 'Opening courses…'],
    unavailable: ['课程暂时无法打开', 'Couldn’t open courses'],
  },
  knowledge: {
    loading: ['正在打开课程知识库…', 'Opening the course library…'],
    unavailable: ['课程知识库暂时无法打开', 'Couldn’t open the course library'],
  },
} as const

export function createCourseEntry(
  loadView: () => Promise<{ default: ComponentType }>,
  entry: keyof typeof entryCopy,
) {
  const copy = entryCopy[entry]
  const knowledge = entry === 'knowledge'

  function EntryFeedback({ unavailable = false }: { unavailable?: boolean }) {
    const { text } = useAppLocale()
    return (
      <PageShell wide={!knowledge} workspace={knowledge} defaultRailCollapsed={knowledge}>
        <PageContent>
          {unavailable ? (
            <div style={{ paddingInline: 'var(--qx-space-4)' }}>
              <ErrorState
                title={text(copy.unavailable[0], copy.unavailable[1])}
                detail={text(
                  '页面程序未能加载。可以重新加载当前页面，也可以通过导航打开其他页面。',
                  'This page couldn’t load. Reload it or open another page from navigation.',
                )}
                retryLabel={text('重新加载当前页面', 'Reload this page')}
                onRetry={() => window.location.reload()}
                focusRetry
              />
            </div>
          ) : <BrandLoading compact message={text(copy.loading[0], copy.loading[1])} />}
        </PageContent>
      </PageShell>
    )
  }

  // The browser may cache the failed import for this tab. Only recover from
  // import rejection here; exceptions inside a loaded course view stay distinct.
  const View = lazy(() => loadView().then(
    (module) => module,
    () => ({ default: () => <EntryFeedback unavailable /> }),
  ))

  return function CourseEntry() {
    return <Suspense fallback={<EntryFeedback />}><View /></Suspense>
  }
}

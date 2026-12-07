import { Suspense } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import { BrandLoading } from '../../ui/BrandLoading'
import { ErrorState } from '../../ui/FeedbackStates'
import { createRecoverableLazy } from '../ui/createRecoverableLazy'
import { PageContent, PageShell } from '../ui/PageShell'

function MaterialsEntryFeedback({ unavailable = false }: { unavailable?: boolean }) {
  const { text } = useAppLocale()
  return (
    <PageShell wide>
      <PageContent>
        {unavailable ? (
          <ErrorState
            title={text('研究材料暂时无法打开', 'Couldn’t open research materials')}
            detail={text(
              '可以重新加载当前页面，也可以通过导航打开其他页面。',
              'Reload this page or open another page from navigation.',
            )}
            retryLabel={text('重新加载当前页面', 'Reload this page')}
            onRetry={() => window.location.reload()}
            focusRetry
          />
        ) : <BrandLoading compact message={text('正在打开研究材料…', 'Opening research materials…')} />}
      </PageContent>
    </PageShell>
  )
}

const View = createRecoverableLazy(
  () => import('./ResearchMaterialsPage').then(({ ResearchMaterialsPage }) => ({ default: ResearchMaterialsPage })),
  () => <MaterialsEntryFeedback unavailable />,
)

export function ResearchMaterialsEntry({ userId }: { userId: string | null }) {
  return <Suspense fallback={<MaterialsEntryFeedback />}><View userId={userId} /></Suspense>
}

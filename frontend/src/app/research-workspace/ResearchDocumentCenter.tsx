import { lazy, Suspense, type ComponentProps } from 'react'
import { useAppLocale } from '../../i18n/appLocale'
import { ErrorState, LoadingState } from '../../ui/FeedbackStates'
import type { ResearchDocumentWorkbench } from './ResearchDocumentWorkbench'
import { getResearchProjectWorkspaceCopy } from './researchProjectWorkspaceCopy'

function UnavailableResearchDocument() {
  const { documentEntry } = getResearchProjectWorkspaceCopy(useAppLocale().locale)
  return (
    <ErrorState
      title={documentEntry.unavailable}
      detail={documentEntry.recovery}
      retryLabel={documentEntry.reload}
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

type DocumentCenterProps = Omit<ComponentProps<typeof ResearchDocumentWorkbench>, 'renderPreparedBibliography'>

// The editor with a resolved-citations source may need the formatter before a
// native print click. Load it beside the existing route import, never between
// the existing export request and window.open. The ordinary workbench has no
// resolver and never needs to load this optional runtime.
const DeferredDocumentWithBibliography = lazy(() => Promise.all([
  import('./ResearchDocumentWorkbench'),
  import('../../modules/research-document')
    .then(({ loadDocumentBibliography }) => loadDocumentBibliography())
    .catch(() => null),
]).then(
  ([{ ResearchDocumentWorkbench }, bibliography]) => ({
    default: (props: DocumentCenterProps) => (
      <ResearchDocumentWorkbench {...props} renderPreparedBibliography={bibliography?.renderBibliography} />
    ),
  }),
  () => ({ default: UnavailableResearchDocument }),
))

export function ResearchDocumentCenter(props: DocumentCenterProps) {
  const { documentEntry } = getResearchProjectWorkspaceCopy(useAppLocale().locale)
  return (
    <Suspense fallback={<LoadingState message={documentEntry.loading} />}>
      {props.citationMetadataResolver
        ? <DeferredDocumentWithBibliography {...props} />
        : <DeferredDocumentWorkbench {...props} />}
    </Suspense>
  )
}

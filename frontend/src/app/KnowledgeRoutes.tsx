import { useCallback, useState } from 'react'
import {
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useSearchParams,
} from 'react-router'

import { FrontierPage, readFrontierState, writeFrontierState } from '../modules/frontier'
import {
  KnowledgeEntryPage,
  KnowledgeExplorerPage,
  type KnowledgeEntrySummary,
  type KnowledgeUrlState,
  readKnowledgeGraphReturnTo,
  readKnowledgeUrlState,
  writeKnowledgeUrlState,
} from '../modules/knowledge-explorer'
import {
  FullscreenKnowledgeGraphPage,
  type FullscreenKnowledgeGraphState,
} from '../modules/knowledge-graph'
import { KnowledgeGraphIntegration } from './KnowledgeGraphIntegration'
import { CourseKnowledgePage } from './courses/CourseKnowledgePage'
import { PageContent, PageShell } from './ui/PageShell'
import { ErrorState } from '../ui/FeedbackStates'

interface KnowledgeLocationState {
  restoreKnowledgeScroll?: boolean
}

function hasRestoreKnowledgeScrollFlag(locationState: unknown): boolean {
  return Boolean(
    locationState &&
    typeof locationState === 'object' &&
    (locationState as KnowledgeLocationState).restoreKnowledgeScroll === true,
  )
}

function knowledgeEntryPath(knowledgeId: string, state: KnowledgeUrlState) {
  const query = writeKnowledgeUrlState(state).toString()
  return `/knowledge/${encodeURIComponent(knowledgeId)}${query ? `?${query}` : ''}`
}

export function KnowledgeExplorerRoute() {
  const navigate = useNavigate()
  const location = useLocation()
  const navigationType = useNavigationType()
  const [searchParams, setSearchParams] = useSearchParams()
  const state = readKnowledgeUrlState(searchParams)
  const [graphOpen, setGraphOpen] = useState(false)
  const [focusEntry, setFocusEntry] = useState<KnowledgeEntrySummary>()

  const shouldRestoreScroll = navigationType === 'POP' ||
    hasRestoreKnowledgeScrollFlag(location.state)

  const updateState = useCallback(
    (nextState: KnowledgeUrlState, options?: { replace?: boolean }) => {
      setSearchParams(
        writeKnowledgeUrlState(nextState),
        options?.replace ? { replace: true } : undefined,
      )
    },
    [setSearchParams],
  )

  const resolveRelease = useCallback((releaseId: string) => {
    setSearchParams(
      (current) => writeKnowledgeUrlState({
        ...readKnowledgeUrlState(current),
        releaseId,
      }),
      { replace: true },
    )
  }, [setSearchParams])

  if (searchParams.get('scope') === 'courses') return <CourseKnowledgePage />
  if (searchParams.get('scope') === 'frontier') {
    return (
      <PageShell workspace defaultRailCollapsed>
        <PageContent>
          <FrontierPage
            state={readFrontierState(searchParams)}
            onStateChange={(next) => setSearchParams(writeFrontierState(next))}
            onOpenLibrary={() => navigate('/knowledge')}
          />
        </PageContent>
      </PageShell>
    )
  }

  return (
    <PageShell workspace defaultRailCollapsed>
      <PageContent>
        <KnowledgeExplorerPage
          state={state}
          locationKey={location.key}
          shouldRestoreScroll={shouldRestoreScroll}
          onStateChange={updateState}
          onReleaseResolved={resolveRelease}
          onOpenEntry={(knowledgeId) => {
            navigate(knowledgeEntryPath(knowledgeId, state))
          }}
          onLocateEntry={(entry) => {
            setFocusEntry(entry)
            setGraphOpen(true)
          }}
          onOpenGraph={() => setGraphOpen(true)}
        />
        {state.releaseId ? (
          <>
            {graphOpen ? (
              <KnowledgeGraphIntegration
                releaseId={state.releaseId}
                focusEntry={focusEntry}
                onSelectKnowledge={(knowledgeId) => {
                  navigate(knowledgeEntryPath(knowledgeId, state))
                }}
              />
            ) : null}
          </>
        ) : null}
      </PageContent>
    </PageShell>
  )
}

export function KnowledgeEntryRoute() {
  const { knowledge_id: knowledgeId } = useParams<{ knowledge_id: string }>()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const state = readKnowledgeUrlState(searchParams)
  const graphReturnTo = readKnowledgeGraphReturnTo(searchParams)

  const resolveRelease = useCallback((releaseId: string) => {
    setSearchParams(
      (current) => writeKnowledgeUrlState({
        ...readKnowledgeUrlState(current),
        releaseId,
      }),
      { replace: true },
    )
  }, [setSearchParams])

  if (!knowledgeId) {
    return (
      <PageShell>
        <PageContent><ErrorState detail="知识条目地址无效。" /></PageContent>
      </PageShell>
    )
  }

  return (
    <PageShell workspace defaultRailCollapsed>
      <PageContent>
        <KnowledgeEntryPage
          knowledgeId={knowledgeId}
          releaseId={state.releaseId}
          onReleaseResolved={resolveRelease}
          onReturnToResearch={state.returnTo ? () => navigate(state.returnTo!) : undefined}
          onReturnToKnowledge={() => {
            if (graphReturnTo) {
              navigate(graphReturnTo)
              return
            }
            const query = writeKnowledgeUrlState({
              ...state,
              returnTo: undefined,
            }).toString()
            navigate(
              `/knowledge${query ? `?${query}` : ''}`,
              { state: { restoreKnowledgeScroll: true } },
            )
          }}
          returnToKnowledgeLabel={graphReturnTo ? '返回知识图谱' : '返回知识库'}
          onStartResearch={({ theoryId, theoryName }) => {
            navigate(
              `/research/new?seed_theory_id=${encodeURIComponent(theoryId)}`,
              { state: { seedTheoryName: theoryName } },
            )
          }}
        />
      </PageContent>
    </PageShell>
  )
}

export function KnowledgeGraphRoute() {
  const [searchParams, setSearchParams] = useSearchParams()
  const state: FullscreenKnowledgeGraphState = {
    releaseId: searchParams.get('knowledge_release_id') ?? undefined,
    query: searchParams.get('query') ?? undefined,
    centerId: searchParams.get('center') ?? undefined,
    pendingEnabled: searchParams.get('pending') === '1',
  }
  const updateState = useCallback((changes: Partial<FullscreenKnowledgeGraphState>) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      const keys: Record<keyof FullscreenKnowledgeGraphState, string> = {
        releaseId: 'knowledge_release_id',
        query: 'query',
        centerId: 'center',
        pendingEnabled: 'pending',
      }
      for (const [stateKey, value] of Object.entries(changes)) {
        const queryKey = keys[stateKey as keyof FullscreenKnowledgeGraphState]
        if (stateKey === 'pendingEnabled') {
          if (value) next.set(queryKey, '1')
          else next.delete(queryKey)
        } else if (value) next.set(queryKey, String(value))
        else next.delete(queryKey)
      }
      return next
    })
  }, [setSearchParams])
  const entryHref = useCallback((knowledgeId: string) => {
    const returnTo = `/knowledge/graph?${searchParams.toString()}`
    const detailParams = new URLSearchParams({
      knowledge_release_id: state.releaseId ?? '',
      return_to: returnTo,
    })
    return `/knowledge/${encodeURIComponent(knowledgeId)}?${detailParams}`
  }, [searchParams, state.releaseId])

  return (
    <PageShell workspace>
      <FullscreenKnowledgeGraphPage
        state={state}
        onStateChange={updateState}
        entryHref={entryHref}
      />
    </PageShell>
  )
}

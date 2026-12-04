import { useEffect, useMemo, useRef, useState } from 'react'

import {
  buildKnowledgeDirectory,
  type KnowledgeDirectoryDimension,
} from './directoryTree'
import { KnowledgeLibraryView } from './KnowledgeLibraryView'
import {
  readCurrentKnowledgeRelease,
  readKnowledgeDirectory,
} from './knowledgeApi'
import type { KnowledgeEntrySummary } from './types'
import { useKnowledgeEntries } from './useKnowledgeEntries'
import { useListScroll } from './useListScroll'
import {
  clearKnowledgeFilters,
  knowledgeQueryKey,
  MAX_LOADED_PAGES,
  normalizeKnowledgeQuery,
  withKnowledgeCategory,
  withKnowledgeDimension,
  withKnowledgeLoadedPages,
  withKnowledgeQuery,
  type KnowledgeUrlState,
} from './urlState'

type ReleaseState = 'loading' | 'ready' | 'unavailable'

interface DirectoryState {
  releaseId?: string
  status: ReleaseState
  error: string
  directory: readonly KnowledgeDirectoryDimension[]
}

export interface KnowledgeExplorerPageProps {
  state: KnowledgeUrlState
  onStateChange: (
    state: KnowledgeUrlState,
    options?: { replace?: boolean },
  ) => void
  onReleaseResolved: (releaseId: string) => void
  onOpenEntry: (knowledgeId: string) => void
  onLocateEntry?: (entry: KnowledgeEntrySummary) => void
  onOpenGraph?: () => void
  locationKey?: string
  shouldRestoreScroll?: boolean
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '知识服务暂时不可用'
}

export function KnowledgeExplorerPage({
  state,
  onStateChange,
  onReleaseResolved,
  onOpenEntry,
  onLocateEntry,
  onOpenGraph,
  locationKey,
  shouldRestoreScroll,
}: KnowledgeExplorerPageProps) {
  const [queryInput, setQueryInput] = useState(state.query ?? '')
  const [directoryState, setDirectoryState] = useState<DirectoryState>({
    releaseId: state.releaseId,
    status: 'loading',
    error: '',
    directory: [],
  })
  const [directoryRetryKey, setDirectoryRetryKey] = useState(0)
  const [retryKey, setRetryKey] = useState(0)

  const latestStateRef = useRef(state)
  const onStateChangeRef = useRef(onStateChange)
  const onReleaseResolvedRef = useRef(onReleaseResolved)
  const isComposingRef = useRef(false)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)

  latestStateRef.current = state
  onStateChangeRef.current = onStateChange
  onReleaseResolvedRef.current = onReleaseResolved

  const directoryMatches = directoryState.releaseId === state.releaseId
  const releaseState: ReleaseState = directoryMatches
    ? directoryState.status
    : 'loading'
  const releaseError = directoryMatches ? directoryState.error : ''
  const directory = useMemo(
    () => directoryMatches ? directoryState.directory : [],
    [directoryMatches, directoryState.directory],
  )
  const loadedReleaseId = releaseState === 'ready'
    ? directoryState.releaseId
    : undefined

  const targetPages = withKnowledgeLoadedPages(
    state,
    state.loadedPages ?? 1,
  ).loadedPages ?? 1
  const showEntries = Boolean(
    normalizeKnowledgeQuery(state.query) || state.categoryId,
  )

  const entries = useKnowledgeEntries({
    releaseId: loadedReleaseId,
    query: state.query,
    dimensionId: state.dimensionId,
    categoryId: state.categoryId,
    targetPages: Math.min(targetPages, MAX_LOADED_PAGES),
    enabled: Boolean(
      loadedReleaseId &&
      releaseState === 'ready' &&
      showEntries,
    ),
    retryKey,
    onLoadedPagesChange(loadedPages, expectedQueryKey) {
      const latestState = latestStateRef.current
      if (knowledgeQueryKey(latestState) !== expectedQueryKey) return

      // 前提：详情页与列表页分属不同路由组件，进入详情会卸载本组件。
      // 若将来改为同页抽屉，需在此额外校验未处于详情态。
      onStateChangeRef.current(
        withKnowledgeLoadedPages(latestState, loadedPages),
        { replace: true },
      )
    },
  })

  const resultState = entries.status === 'idle'
    ? 'ready'
    : entries.status

  const readyToRestore = releaseState === 'ready' && (
    !showEntries ||
    (
      entries.status === 'ready' &&
      (
        entries.loadedPages >= targetPages ||
        !entries.nextCursor ||
        Boolean(entries.loadMoreError)
      )
    )
  )

  const { flushScroll } = useListScroll({
    state,
    locationKey,
    shouldRestore: shouldRestoreScroll,
    readyToRestore,
    containerRef: scrollContainerRef,
  })

  useEffect(() => {
    if (isComposingRef.current) return
    setQueryInput(state.query ?? '')
  }, [state.query])

  useEffect(() => {
    const controller = new AbortController()
    const requestedReleaseId = state.releaseId

    setDirectoryState({
      releaseId: requestedReleaseId,
      status: 'loading',
      error: '',
      directory: [],
    })

    async function loadDirectory() {
      try {
        if (!requestedReleaseId) {
          const currentRelease = await readCurrentKnowledgeRelease({
            signal: controller.signal,
          })
          if (
            !controller.signal.aborted &&
            latestStateRef.current.releaseId === requestedReleaseId
          ) {
            onReleaseResolvedRef.current(
              currentRelease.knowledgeReleaseId,
            )
          }
          return
        }

        const facets = await readKnowledgeDirectory(
          requestedReleaseId,
          { signal: controller.signal },
        )

        if (
          controller.signal.aborted ||
          latestStateRef.current.releaseId !== requestedReleaseId
        ) {
          return
        }

        setDirectoryState({
          releaseId: requestedReleaseId,
          status: 'ready',
          error: '',
          directory: buildKnowledgeDirectory(facets),
        })
      } catch (error) {
        if (
          controller.signal.aborted ||
          latestStateRef.current.releaseId !== requestedReleaseId
        ) {
          return
        }

        setDirectoryState({
          releaseId: requestedReleaseId,
          status: 'unavailable',
          error: errorMessage(error),
          directory: [],
        })
      }
    }

    void loadDirectory()
    return () => controller.abort()
  }, [directoryRetryKey, state.releaseId])

  const selectedDimension = useMemo(
    () => directory.find((item) => item.nodeId === state.dimensionId),
    [directory, state.dimensionId],
  )

  const selectedCategory = useMemo(() => {
    type Category = KnowledgeDirectoryDimension['categories'][number]

    function find(
      categories: readonly Category[],
      parentTitle?: string,
    ): string | undefined {
      for (const category of categories) {
        if (category.nodeId === state.categoryId) {
          return /^T\d+\s/.test(category.title) && parentTitle
            ? parentTitle
            : category.title
        }

        const nested = find(category.children, category.title)
        if (nested) return nested
      }
      return undefined
    }

    return selectedDimension
      ? find(selectedDimension.categories)
      : undefined
  }, [selectedDimension, state.categoryId])

  const catalogTotal = useMemo(
    () => directory.reduce(
      (total, dimension) => total + dimension.entryCount,
      0,
    ),
    [directory],
  )

  function selectDimension(dimensionId: string | undefined) {
    onStateChangeRef.current(
      withKnowledgeDimension(latestStateRef.current, dimensionId),
    )
  }

  function selectCategory(
    dimensionId: string,
    categoryId: string | undefined,
  ) {
    onStateChangeRef.current(
      withKnowledgeCategory(
        latestStateRef.current,
        dimensionId,
        categoryId,
      ),
    )
  }

  function clearQuery() {
    onStateChangeRef.current(
      withKnowledgeQuery(latestStateRef.current, undefined),
    )
  }

  function clearCategory() {
    const latestState = latestStateRef.current

    onStateChangeRef.current(
      latestState.dimensionId
        ? withKnowledgeCategory(
            latestState,
            latestState.dimensionId,
            undefined,
          )
        : withKnowledgeDimension(latestState, undefined),
    )
  }

  function backToDimension(dimensionId: string) {
    onStateChangeRef.current(
      withKnowledgeCategory(
        withKnowledgeQuery(latestStateRef.current, undefined),
        dimensionId,
        undefined,
      ),
    )
  }

  function clearFilters() {
    onStateChangeRef.current(
      clearKnowledgeFilters(latestStateRef.current),
    )
  }

  return (
    <KnowledgeLibraryView
      scrollContainerRef={scrollContainerRef}
      state={state}
      queryInput={queryInput}
      releaseState={releaseState}
      releaseError={releaseError}
      resultState={resultState}
      resultError={entries.error}
      loadMoreError={entries.loadMoreError}
      directory={directory}
      selectedDimension={selectedDimension}
      selectedCategoryTitle={selectedCategory}
      catalogTotal={catalogTotal}
      results={entries.entries}
      resultTotal={entries.totalCount}
      hasNextPage={Boolean(entries.nextCursor)}
      loadingMore={entries.loadingMore}
      onQueryInputChange={setQueryInput}
      onQueryCompositionStart={() => {
        isComposingRef.current = true
      }}
      onQueryCompositionEnd={(value) => {
        isComposingRef.current = false
        setQueryInput(value)
      }}
      onSearch={() => {
        if (isComposingRef.current) return

        onStateChangeRef.current(
          withKnowledgeQuery(latestStateRef.current, queryInput),
        )
      }}
      onSelectDimension={selectDimension}
      onSelectCategory={selectCategory}
      onClearQuery={clearQuery}
      onClearCategory={clearCategory}
      onBackToDimension={backToDimension}
      onClearFilters={clearFilters}
      onOpenEntry={(knowledgeId) => {
        flushScroll()
        onOpenEntry(knowledgeId)
      }}
      onLocateEntry={onLocateEntry
        ? (entry) => {
            flushScroll()
            onLocateEntry(entry)
          }
        : undefined}
      onOpenGraph={onOpenGraph
        ? () => {
            flushScroll()
            onOpenGraph()
          }
        : undefined}
      onLoadMore={() => void entries.loadMore()}
      onRetry={() => {
        if (releaseState === 'ready') {
          setRetryKey((value) => value + 1)
        } else {
          setDirectoryRetryKey((value) => value + 1)
        }
      }}
    />
  )
}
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
import { readKnowledgeListScroll } from './listContext'
import type { KnowledgeEntrySummary } from './types'
import { useKnowledgeEntries } from './useKnowledgeEntries'
import {
  knowledgeQueryKey,
  MAX_LOADED_PAGES,
  normalizeKnowledgeQuery,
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
  onStateChange: (state: KnowledgeUrlState) => void
  onReleaseResolved: (releaseId: string) => void
  onOpenEntry: (knowledgeId: string) => void
  onLocateEntry?: (entry: KnowledgeEntrySummary) => void
  onOpenGraph?: () => void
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
  const [restoredContext, setRestoredContext] = useState(false)

  const latestStateRef = useRef(state)
  const onStateChangeRef = useRef(onStateChange)
  const onReleaseResolvedRef = useRef(onReleaseResolved)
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

  const entries = useKnowledgeEntries({
    releaseId: loadedReleaseId,
    query: state.query,
    dimensionId: state.dimensionId,
    categoryId: state.categoryId,
    targetPages: Math.min(
      state.loadedPages ?? 1,
      MAX_LOADED_PAGES,
    ),
    enabled: Boolean(
      loadedReleaseId &&
      releaseState === 'ready' &&
      (normalizeKnowledgeQuery(state.query) || state.categoryId),
    ),
    retryKey,
    onLoadedPagesChange(loadedPages, expectedQueryKey) {
      const latestState = latestStateRef.current
      if (knowledgeQueryKey(latestState) !== expectedQueryKey) return

      onStateChangeRef.current(
        withKnowledgeLoadedPages(latestState, loadedPages),
      )
    },
  })

  const resultState = entries.status === 'idle'
    ? 'ready'
    : entries.status

  useEffect(() => {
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

  useEffect(() => {
    if (
      resultState !== 'ready' ||
      restoredContext ||
      typeof window.scrollTo !== 'function'
    ) {
      return
    }

    const scrollY = readKnowledgeListScroll(state)
    if (scrollY === undefined) return

    setRestoredContext(true)
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: scrollY, behavior: 'auto' })
    })
    return () => cancelAnimationFrame(frame)
  }, [restoredContext, resultState, state])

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

  return (
    <KnowledgeLibraryView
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
      onSearch={() => onStateChange(
        withKnowledgeQuery(latestStateRef.current, queryInput),
      )}
      onStateChange={onStateChange}
      onOpenEntry={onOpenEntry}
      onLocateEntry={onLocateEntry}
      onOpenGraph={onOpenGraph}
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

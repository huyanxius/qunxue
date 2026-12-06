import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
} from 'react'

import {
  createKnowledgeEntriesState,
  knowledgeEntriesReducer,
  type KnowledgeEntriesAction,
  type KnowledgeEntriesState,
} from './entriesState'
import { searchKnowledgeEntries } from './knowledgeApi'
import {
  knowledgeQueryKey,
  MAX_LOADED_PAGES,
  normalizeKnowledgeQuery,
} from './urlState'

export interface UseKnowledgeEntriesInput {
  releaseId?: string
  query?: string
  dimensionId?: string
  categoryId?: string
  targetPages: number
  enabled: boolean
  retryKey: number
  onLoadedPagesChange: (
    loadedPages: number,
    expectedQueryKey: string,
  ) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '知识服务暂时不可用'
}

function boundedTargetPages(value: number): number {
  if (Number.isNaN(value)) return 1
  return Math.min(MAX_LOADED_PAGES, Math.max(1, Math.trunc(value)))
}

export function useKnowledgeEntries({
  releaseId,
  query,
  dimensionId,
  categoryId,
  targetPages,
  enabled,
  retryKey,
  onLoadedPagesChange,
}: UseKnowledgeEntriesInput) {
  const normalizedQuery = normalizeKnowledgeQuery(query)
  const queryKey = knowledgeQueryKey({
    releaseId,
    query: normalizedQuery,
    dimensionId,
    categoryId,
  })
  const active = Boolean(enabled && releaseId)

  const [state, dispatch] = useReducer(
    knowledgeEntriesReducer,
    queryKey,
    createKnowledgeEntriesState,
  )

  const stateRef = useRef<KnowledgeEntriesState>(state)
  const mountedRef = useRef(false)
  const latestQueryKeyRef = useRef(queryKey)
  const generationRef = useRef(state.generation)
  const inFlightAppendRef = useRef(false)
  const controllerRef = useRef<AbortController | undefined>(undefined)
  const enabledRef = useRef(active)
  const retryKeyRef = useRef(retryKey)
  const targetPagesRef = useRef(boundedTargetPages(targetPages))
  const onLoadedPagesChangeRef = useRef(onLoadedPagesChange)
  const inputRef = useRef({
    releaseId,
    query: normalizedQuery,
    dimensionId,
    categoryId,
  })

  latestQueryKeyRef.current = queryKey
  enabledRef.current = active
  retryKeyRef.current = retryKey
  targetPagesRef.current = boundedTargetPages(targetPages)
  onLoadedPagesChangeRef.current = onLoadedPagesChange
  inputRef.current = {
    releaseId,
    query: normalizedQuery,
    dimensionId,
    categoryId,
  }

  // 同步镜像用于同 tick 防重入和串行恢复；React 中仍由同一纯 reducer
  // 按相同 action 顺序维护可渲染状态。
  const send = useCallback((action: KnowledgeEntriesAction) => {
    const next = knowledgeEntriesReducer(stateRef.current, action)
    stateRef.current = next
    generationRef.current = next.generation
    dispatch(action)
    return next
  }, [])

  const isCurrent = useCallback((
    generation: number,
    expectedQueryKey: string,
    expectedRetryKey: number,
    controller: AbortController,
  ) => (
    mountedRef.current &&
    enabledRef.current &&
    !controller.signal.aborted &&
    controllerRef.current === controller &&
    generation === generationRef.current &&
    expectedQueryKey === latestQueryKeyRef.current &&
    expectedRetryKey === retryKeyRef.current
  ), [])

  useLayoutEffect(() => {
    mountedRef.current = true
    controllerRef.current?.abort()
    inFlightAppendRef.current = false

    const controller = new AbortController()
    controllerRef.current = controller

    const current = send({
      type: active ? 'START_INITIAL' : 'RESET',
      queryKey,
    })
    const generation = current.generation
    const expectedRetryKey = retryKey
    const input = inputRef.current

    if (active && input.releaseId) {
      const requestedReleaseId = input.releaseId

      async function loadInitial() {
        try {
          const page = await searchKnowledgeEntries({
            ...input,
            releaseId: requestedReleaseId,
            limit: 20,
            signal: controller.signal,
          })

          if (!isCurrent(
            generation,
            queryKey,
            expectedRetryKey,
            controller,
          )) {
            return
          }

          send({
            type: 'INITIAL_SUCCESS',
            generation,
            queryKey,
            page,
          })
        } catch (error) {
          if (!isCurrent(
            generation,
            queryKey,
            expectedRetryKey,
            controller,
          )) {
            return
          }

          send({
            type: 'INITIAL_FAILURE',
            generation,
            queryKey,
            message: errorMessage(error),
          })
        }
      }

      void loadInitial()
    }

    return () => {
      mountedRef.current = false
      controller.abort()
      inFlightAppendRef.current = false
    }
  }, [active, queryKey, retryKey, isCurrent, send])

  const appendPages = useCallback(async (manual: boolean) => {
    const current = stateRef.current
    const controller = controllerRef.current
    const input = inputRef.current
    const expectedRetryKey = retryKeyRef.current

    if (
      inFlightAppendRef.current ||
      !controller ||
      !input.releaseId ||
      current.status !== 'ready' ||
      !current.nextCursor ||
      !isCurrent(
        current.generation,
        current.queryKey,
        expectedRetryKey,
        controller,
      ) ||
      (!manual && current.loadMoreError)
    ) {
      return
    }

    if (
      !manual &&
      targetPagesRef.current <= current.loadedPages
    ) {
      return
    }

    // 必须在第一次 await 之前加锁。
    inFlightAppendRef.current = true

    const generation = current.generation
    const expectedQueryKey = current.queryKey
    const requestedReleaseId = input.releaseId

    try {
      while (isCurrent(
        generation,
        expectedQueryKey,
        expectedRetryKey,
        controller,
      )) {
        const before = stateRef.current
        const cursor = before.nextCursor

        if (
          before.status !== 'ready' ||
          !cursor ||
          (!manual && (
            before.loadMoreError ||
            before.loadedPages >= targetPagesRef.current
          ))
        ) {
          break
        }

        const started = send({
          type: 'LOAD_MORE',
          generation,
          queryKey: expectedQueryKey,
          cursor,
        })
        if (started === before) break

        try {
          const page = await searchKnowledgeEntries({
            ...input,
            releaseId: requestedReleaseId,
            cursor,
            limit: 20,
            signal: controller.signal,
          })

          if (
            !isCurrent(
              generation,
              expectedQueryKey,
              expectedRetryKey,
              controller,
            ) ||
            stateRef.current.nextCursor !== cursor
          ) {
            return
          }

          const previous = stateRef.current
          const next = send({
            type: 'APPEND_SUCCESS',
            generation,
            queryKey: expectedQueryKey,
            cursor,
            page,
          })

          if (next === previous) return

          if (manual) {
            // 若当前仍低于 URL 目标页数（多页恢复中途失败后的原位重试），
            // 不降级 URL 的 loaded_pages，交由后续恢复循环继续补齐剩余页。
            if (next.loadedPages >= targetPagesRef.current) {
              // 该回写守卫依赖「详情页为独立路由组件，离开列表时会卸载」：
              // 若未来改为同页抽屉展示详情，需在此额外校验详情未打开或由路由层拦截。
              onLoadedPagesChangeRef.current(
                next.loadedPages,
                expectedQueryKey,
              )
            }
            return
          }
        } catch (error) {
          if (
            isCurrent(
              generation,
              expectedQueryKey,
              expectedRetryKey,
              controller,
            ) &&
            stateRef.current.nextCursor === cursor
          ) {
            send({
              type: 'APPEND_FAILURE',
              generation,
              queryKey: expectedQueryKey,
              cursor,
              message: errorMessage(error),
            })
          }
          return
        }
      }
    } finally {
      if (generation === generationRef.current) {
        inFlightAppendRef.current = false
      }
    }
  }, [isCurrent, send])

  useEffect(() => {
    if (!active) return
    void appendPages(false)
  }, [active, state, targetPages, appendPages])

  const loadMore = useCallback(
    () => appendPages(true),
    [appendPages],
  )

  // 在 effect 重置前也不暴露上一查询或上一版本的列表。
  const visibleState = !active || state.queryKey !== queryKey
    ? createKnowledgeEntriesState(queryKey, state.generation)
    : state

  return {
    ...visibleState,
    loadMore,
  }
}

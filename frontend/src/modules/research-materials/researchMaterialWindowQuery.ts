import { isCancelledError, skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useLayoutEffect, useMemo, useRef } from 'react'

import { usePrivateQueryKey } from '../../query/privateQueryKey'
import type { ResearchMaterialRow } from './researchMaterialsModel'

const EMPTY: ResearchMaterialRow[] = []
type Lane = 'head' | 'tail' | 'ingestion'

export function useResearchMaterialWindowKey(taskId: string, view: 'dialog' | 'workspace', keyset: boolean) {
  const [prefix, owner, session] = usePrivateQueryKey()
  const instance = useId()
  return useMemo(() => owner && session
    ? [prefix, owner, session, 'research-materials', view, keyset ? 'keyset' : 'legacy', taskId, instance] as const
    : null, [prefix, owner, session, view, keyset, taskId, instance])
}

export type ResearchMaterialWindowKey = NonNullable<ReturnType<typeof useResearchMaterialWindowKey>>

/** Query owns this one visible workbench slot. The window decides when to read and how to merge. */
export function useResearchMaterialWindowQuery(key: ResearchMaterialWindowKey) {
  const client = useQueryClient()
  const lifetime = useRef<AbortController | null>(null)
  const observed = useQuery<ResearchMaterialRow[]>({
    queryKey: key,
    queryFn: skipToken,
    gcTime: 0,
    // Local reader details follow row object identity, not cached source text.
    structuralSharing: false,
  })

  const reads = useMemo(() => {
    const requests = new Map<Lane, object>()
    const prefix = [...key, 'request']
    const laneKey = (lane: Lane) => [...prefix, lane]
    const isCurrent = () => lifetime.current !== null && !lifetime.current.signal.aborted
      && client.getQueryState(key) !== undefined

    function cancel(lane: Lane) {
      requests.delete(lane)
      void client.cancelQueries({ queryKey: laneKey(lane), exact: true })
    }

    function cancelAll() {
      requests.clear()
      void client.cancelQueries({ queryKey: prefix })
    }

    function begin(lane: Lane, replace = false) {
      if (!isCurrent()) return null
      if (requests.has(lane)) {
        if (!replace) return null
        cancel(lane)
      }
      const token = {}
      const scope = lifetime.current
      requests.set(lane, token)
      return {
        isCurrent: () => scope === lifetime.current && isCurrent() && requests.get(lane) === token,
        run<T>(operation: (signal: AbortSignal) => Promise<T>) {
          return client.fetchQuery({
            queryKey: laneKey(lane),
            queryFn: async ({ signal }) => {
              const result = await operation(signal)
              signal.throwIfAborted()
              return result
            },
            retry: false,
            gcTime: 0,
            networkMode: 'always',
          })
        },
        finish() {
          if (requests.get(lane) === token) requests.delete(lane)
        },
      }
    }

    return {
      begin,
      cancel,
      cancelAll,
      isCurrent,
      signal: () => lifetime.current?.signal,
      setRows(update: (rows: ResearchMaterialRow[]) => ResearchMaterialRow[]) {
        if (isCurrent()) client.setQueryData<ResearchMaterialRow[]>(key, (rows) => update(rows ?? EMPTY))
      },
    }
  }, [client, key])

  useLayoutEffect(() => {
    const owner = new AbortController()
    lifetime.current = owner
    return () => {
      owner.abort()
      reads.cancelAll()
    }
  }, [reads])

  return { materials: observed.data ?? EMPTY, reads }
}

export function isMaterialWindowCancellation(cause: unknown) {
  return isCancelledError(cause) || (cause as { name?: string } | null)?.name === 'AbortError'
}

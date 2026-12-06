import { isCancelledError, useQueryClient } from '@tanstack/react-query'
import { useCallback, useId, useRef } from 'react'

import { privateQueryPrefix } from '../../query/privateQueryKey'

type ReadKind = 'opening' | 'background' | 'history' | 'export'
type ReadScope = { signal: AbortSignal; isRetired: () => boolean }
type Read<T> = Pick<ReadScope, 'isRetired'> & { result: Promise<T>; cancel: () => void }

export type ResearchDocumentReadOwner = <T>(kind: ReadKind, read: (scope: ReadScope) => Promise<T>) => Read<T>

/** Give document reads an in-flight lease in the private session, not a data cache. */
export function useResearchDocumentReadOwner(userId: string | null, sessionId: string | null): ResearchDocumentReadOwner {
  const client = useQueryClient()
  const owner = useId()
  const sequence = useRef(0)

  return useCallback(<T,>(kind: ReadKind, read: (scope: ReadScope) => Promise<T>) => {
    const controller = new AbortController()
    const queryKey = [...privateQueryPrefix, userId, sessionId, 'research-document-read', owner, kind, ++sequence.current]
    const filter = { queryKey, exact: true }
    let retired = false
    let response: { data: T } | undefined
    const scope = { signal: controller.signal, isRetired: () => retired }
    function retire() {
      retired = true
      controller.abort()
    }

    const result = client.fetchQuery({
      queryKey, retry: false, networkMode: 'always', staleTime: 0, gcTime: 0,
      // Account replacement clears private reads before publishing the new session.
      queryFn: async ({ signal }) => {
        signal.addEventListener('abort', retire, { once: true })
        try {
          if (signal.aborted) retire()
          controller.signal.throwIfAborted()
          response = { data: await read(scope) }
          return null
        } catch (reason) {
          // Stop unfinished siblings on failure without treating it as retirement.
          controller.abort()
          throw reason
        } finally {
          signal.removeEventListener('abort', retire)
        }
      },
    }).then(() => {
      if (!response) throw new Error('Research document read finished without a response.')
      return response.data
    }, reason => {
      if (isCancelledError(reason)) retire()
      throw reason
    }).finally(() => client.removeQueries(filter))

    return {
      result,
      isRetired: scope.isRetired,
      cancel() {
        if (retired) return
        retire()
        void client.cancelQueries(filter)
      },
    }
  }, [client, owner, sessionId, userId])
}

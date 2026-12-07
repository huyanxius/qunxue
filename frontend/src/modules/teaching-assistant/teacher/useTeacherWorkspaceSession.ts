import { hashKey, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'

export type TeacherWorkspaceLease = { signal: AbortSignal; cancel: () => void; release: () => void }

function followWorkspace(workspace: AbortSignal, query?: AbortSignal): TeacherWorkspaceLease {
  const controller = new AbortController()
  function release() {
    workspace.removeEventListener('abort', cancel)
    query?.removeEventListener('abort', cancel)
  }
  function cancel() {
    release()
    controller.abort()
  }
  // The app's browser target predates AbortSignal.any. Release listeners on successful reads too.
  if (workspace.aborted || query?.aborted) cancel()
  else {
    workspace.addEventListener('abort', cancel, { once: true })
    query?.addEventListener('abort', cancel, { once: true })
  }
  return { signal: controller.signal, cancel, release }
}

export async function readWhileWorkspaceOpen<T>(
  workspace: AbortSignal, query: AbortSignal, read: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const lease = followWorkspace(workspace, query)
  try {
    lease.signal.throwIfAborted()
    return await read(lease.signal)
  } finally {
    lease.release()
  }
}

/** The overview entry is also the lifetime of every private operation in this mounted workspace. */
export function useTeacherWorkspaceSession(scope: QueryKey) {
  const queryClient = useQueryClient()
  const [key] = useState(() => [...scope, 'overview', crypto.randomUUID()])
  const [entryKey] = useState(() => [...key, 'entry'])
  const lifetime = useRef<AbortController | null>(null)

  useLayoutEffect(() => {
    const current = new AbortController()
    lifetime.current = current
    const entryHash = hashKey(entryKey)
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      // AccountProvider removes the entry synchronously, before React commits the new identity.
      if (event.type === 'removed' && event.query.queryHash === entryHash) current.abort()
    })
    return () => {
      current.abort()
      unsubscribe()
      const filters = { queryKey: key }
      void queryClient.cancelQueries(filters)
      queryClient.removeQueries(filters)
    }
  }, [entryKey, key, queryClient])

  const signal = useCallback(() => {
    const current = lifetime.current?.signal
    return current && !current.aborted ? current : null
  }, [])
  const lease = useCallback((): TeacherWorkspaceLease | null => {
    const workspace = signal()
    return workspace ? followWorkspace(workspace) : null
  }, [signal])

  return { queryClient, key, entryKey, signal, lease }
}

export function waitForAttachmentStatus(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, 1000)
    function cancel() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
}

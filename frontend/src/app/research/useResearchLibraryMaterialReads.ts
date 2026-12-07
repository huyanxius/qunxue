import { isCancelledError, QueryClient, QueryClientContext, skipToken, useQuery } from '@tanstack/react-query'
import { useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo } from 'react'

import type { MyResearchItem } from '../../modules/account'
import { listResearchLibraryMaterials, type ResearchMaterial } from '../../modules/research-materials'
import { usePrivateQueryKey } from '../../query/privateQueryKey'

type ReadStatus = 'loading' | 'ready' | 'error'
type ReadSlot = { status: ReadStatus; items: readonly ResearchMaterial[] }
type ReadTicket = {
  // Only changes acknowledged while this snapshot is being read, not a permanent overlay.
  afterRead: Map<string, ResearchMaterial | null>
}
type ReadSlots = Readonly<Record<string, ReadSlot>>

const EMPTY: ReadSlot = { status: 'loading', items: [] }
const EMPTY_SLOTS: ReadSlots = {}

function withAcknowledgedChanges(
  items: readonly ResearchMaterial[],
  changes: ReadTicket['afterRead'],
): readonly ResearchMaterial[] {
  if (!changes.size) return items
  const retained = items.filter((item) => !changes.has(item.materialId))
  return [...[...changes.values()].filter((item): item is ResearchMaterial => item !== null), ...retained]
}

/** Reads owned by this session's library page; project selection bounds its active requests. */
export function useResearchLibraryMaterialReads(
  research: readonly MyResearchItem[],
  selectedTaskId: string | null,
  loadingStudies: boolean,
) {
  const appClient = useContext(QueryClientContext)
  const [prefix, owner, session] = usePrivateQueryKey()
  // Unscoped, standalone mounts must not share a cache with signed-in routes.
  const client = useMemo(() => appClient && owner && session ? appClient : new QueryClient(), [appClient, owner, session])
  const instance = useId()
  const slotKey = useMemo(() => [prefix, owner, session, 'research-library-materials', instance] as const,
    [prefix, owner, session, instance])
  const { data: slots = EMPTY_SLOTS } = useQuery<ReadSlots>({
    queryKey: slotKey, queryFn: skipToken, gcTime: 0, structuralSharing: false,
  }, client)
  const targets = useMemo(() => loadingStudies ? [] : research.filter(
    (item) => !selectedTaskId || item.taskId === selectedTaskId,
  ), [loadingStudies, research, selectedTaskId])

  const reads = useMemo(() => {
    const active = new Map<string, ReadTicket>()
    const cache = client.getQueryCache()
    const slotHash = client.defaultQueryOptions({ queryKey: slotKey }).queryHash
    const requestKey = (taskId: string) => [...slotKey, 'read', taskId] as const
    let ownsSlots = () => false

    function update(taskId: string, slot: (current: ReadSlot) => ReadSlot) {
      if (ownsSlots()) client.setQueryData<ReadSlots>(slotKey, current => ({
        ...current, [taskId]: slot(current?.[taskId] ?? EMPTY),
      }))
    }

    function start(taskId: string) {
      if (!ownsSlots() || active.has(taskId)) return
      const ticket: ReadTicket = { afterRead: new Map() }
      active.set(taskId, ticket)
      const isCurrent = () => active.get(taskId) === ticket && ownsSlots()
      update(taskId, current => ({ ...current, status: 'loading' }))
      void client.fetchQuery({
        queryKey: requestKey(taskId),
        queryFn: async ({ signal }) => {
          const result = await listResearchLibraryMaterials(taskId, signal)
          signal.throwIfAborted()
          return result
        },
        staleTime: 0,
        retry: false,
        gcTime: 0,
        networkMode: 'always',
      }).then(({ items }) => {
        if (isCurrent()) update(taskId, () => ({ status: 'ready', items: withAcknowledgedChanges(items, ticket.afterRead) }))
      }).catch((cause) => {
        if (isCurrent() && !isCancelledError(cause)) update(taskId, current => ({ ...current, status: 'error' }))
      }).finally(() => {
        if (active.get(taskId) === ticket) active.delete(taskId)
      })
    }

    function cancelOutside(inScope?: ReadonlySet<string>) {
      for (const taskId of active.keys()) {
        if (inScope?.has(taskId)) continue
        active.delete(taskId)
        void client.cancelQueries({ queryKey: requestKey(taskId), exact: true })
      }
    }

    return {
      mount() {
        const entry = cache.get(slotHash)
        // An account change clears this cache before the old React tree unmounts.
        // Do not recreate its data if a read or an acknowledged write arrives in that window.
        ownsSlots = () => entry !== undefined && cache.get(slotHash) === entry
      },
      unmount() {
        ownsSlots = () => false
        cancelOutside()
      },
      start,
      cancelOutside,
      rememberWrite(taskId: string, materialId: string, material: ResearchMaterial | null) {
        if (!ownsSlots()) return
        active.get(taskId)?.afterRead.set(materialId, material)
        update(taskId, current => {
          const remaining = current.items.filter((item) => item.materialId !== materialId)
          return { ...current, items: material ? [material, ...remaining] : remaining }
        })
      },
    }
  }, [client, slotKey])

  useLayoutEffect(() => reads.unmount, [reads])
  useLayoutEffect(() => reads.cancelOutside(new Set(targets.map(({ taskId }) => taskId))), [reads, targets])
  // Bind after useQuery attaches its observer. A zero-GC entry created during a
  // concurrent render may already be gone by the layout phase.
  useEffect(() => { reads.mount() }, [reads])

  const readUnloaded = useEffectEvent(() => {
    for (const { taskId } of targets) {
      if (!slots[taskId] || slots[taskId].status === 'loading') reads.start(taskId)
    }
  })
  useEffect(() => { readUnloaded() }, [reads, targets])

  const libraryMaterials = useMemo(() => research.flatMap((study) =>
    (slots[study.taskId]?.items ?? []).map((material) => ({ material, research: study })),
  ), [research, slots])
  const materialLoadStates = useMemo(() => Object.fromEntries(
    Object.entries(slots).map(([id, slot]) => [id, slot.status]),
  ), [slots])

  return {
    libraryMaterials, materialLoadStates,
    libraryLoading: loadingStudies || targets.some(({ taskId }) => (slots[taskId]?.status ?? 'loading') === 'loading'),
    retryCurrentScope: () => {
      for (const { taskId } of targets) {
        if (slots[taskId]?.status === 'error') reads.start(taskId)
      }
    },
    rememberWrite: reads.rememberWrite,
  }
}

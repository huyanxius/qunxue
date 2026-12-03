import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { MyResearchItem } from '../../modules/account'
import { listResearchLibraryMaterials, type ResearchMaterial } from '../../modules/research-materials'

type ReadStatus = 'loading' | 'ready' | 'error'
type ReadSlot = { status: ReadStatus; items: readonly ResearchMaterial[] }
type ReadTicket = {
  controller: AbortController
  // Only changes acknowledged while this snapshot is being read, not a permanent overlay.
  afterRead: Map<string, ResearchMaterial | null>
}

const EMPTY: ReadSlot = { status: 'loading', items: [] }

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
  const [slots, setSlots] = useState<Record<string, ReadSlot>>({})
  const active = useRef(new Map<string, ReadTicket>())
  const targets = useMemo(() => loadingStudies ? [] : research.filter(
    (item) => !selectedTaskId || item.taskId === selectedTaskId,
  ), [loadingStudies, research, selectedTaskId])

  const startRead = useCallback((taskId: string, replace = false) => {
    const prior = active.current.get(taskId)
    if (prior && !replace) return
    prior?.controller.abort()
    const ticket: ReadTicket = { controller: new AbortController(), afterRead: new Map() }
    active.current.set(taskId, ticket)
    const isCurrent = () => active.current.get(taskId) === ticket && !ticket.controller.signal.aborted
    setSlots((current) => ({ ...current, [taskId]: { ...(current[taskId] ?? EMPTY), status: 'loading' } }))
    void listResearchLibraryMaterials(taskId, ticket.controller.signal)
      .then(({ items }) => {
        if (!isCurrent()) return
        const next = withAcknowledgedChanges(items, ticket.afterRead)
        setSlots((current) => ({ ...current, [taskId]: { status: 'ready', items: next } }))
      })
      .catch(() => {
        if (!isCurrent()) return
        setSlots((current) => ({ ...current, [taskId]: { ...(current[taskId] ?? EMPTY), status: 'error' } }))
      })
      .finally(() => {
        if (isCurrent()) active.current.delete(taskId)
      })
  }, [])

  useLayoutEffect(() => {
    const inScope = new Set(targets.map(({ taskId }) => taskId))
    for (const [taskId, ticket] of active.current) {
      if (inScope.has(taskId)) continue
      ticket.controller.abort()
      active.current.delete(taskId)
    }
  }, [targets])

  useLayoutEffect(() => {
    const reads = active.current
    return () => {
      for (const ticket of reads.values()) ticket.controller.abort()
      reads.clear()
    }
  }, [])

  const readUnloaded = useEffectEvent(() => {
    for (const { taskId } of targets) {
      if (!slots[taskId] || slots[taskId].status === 'loading') startRead(taskId)
    }
  })
  useEffect(() => { readUnloaded() }, [targets])

  function rememberWrite(taskId: string, materialId: string, material: ResearchMaterial | null) {
    active.current.get(taskId)?.afterRead.set(materialId, material)
    setSlots((current) => {
      const slot = current[taskId] ?? EMPTY
      const remaining = slot.items.filter((item) => item.materialId !== materialId)
      return { ...current, [taskId]: { ...slot, items: material ? [material, ...remaining] : remaining } }
    })
  }

  const libraryMaterials = useMemo(() => research.flatMap((study) =>
    (slots[study.taskId]?.items ?? []).map((material) => ({ material, research: study })),
  ), [research, slots])
  const materialLoadStates = useMemo(() => Object.fromEntries(
    Object.entries(slots).map(([id, slot]) => [id, slot.status]),
  ), [slots])

  return {
    libraryMaterials, materialLoadStates,
    libraryLoading: loadingStudies || targets.some(({ taskId }) => (slots[taskId]?.status ?? 'loading') === 'loading'),
    retryCurrentScope: () => { for (const { taskId } of targets) startRead(taskId, true) },
    rememberWrite,
  }
}

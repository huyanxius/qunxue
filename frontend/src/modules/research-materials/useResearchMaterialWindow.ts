import { useCallback, useEffect, useRef, useState } from 'react'
import {
  getMaterialIngestionState,
  listResearchMaterialPage,
  listResearchMaterials,
  ResearchMaterialsApiError,
  type ResearchMaterialPageCursor,
} from './researchMaterialsApi'
import type { ResearchMaterial } from './researchMaterialsModel'

const LEGACY = { kind: 'unsupported' } as const
const POLL_INTERVAL_MS = 750
const MAX_OBSERVATIONS_PER_TICK = 4
type Observation = Awaited<ReturnType<typeof getMaterialIngestionState>> | 'removed' | null
type HeadMode = 'initial' | 'refresh-legacy' | 'refresh-window'

function visible(items: ResearchMaterial[]) {
  return items.filter((item) => item.status !== 'deleted')
}

function appendUnique(current: ResearchMaterial[], next: ResearchMaterial[]) {
  const seen = new Set(current.map((item) => item.materialId))
  return [...current, ...visible(next).filter(({ materialId }) => {
    if (seen.has(materialId)) return false
    seen.add(materialId)
    return true
  })]
}

function aborted(cause: unknown) {
  return (cause as { name?: string } | null)?.name === 'AbortError'
}

/** Owns only this task's visible list window. The reader/search keep their own requests. */
export function useResearchMaterialWindow(taskId: string, enableKeyset: boolean) {
  const [materials, setMaterials] = useState<ResearchMaterial[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [cursor, setCursor] = useState<ResearchMaterialPageCursor>(LEGACY)
  const [loadingMore, setLoadingMore] = useState(false)
  const [pageError, setPageError] = useState<string | null>(null)
  const headRead = useRef<AbortController | null>(null)
  const tailRead = useRef<AbortController | null>(null)
  const generation = useRef(0)
  const observationGeneration = useRef(0)
  const paged = cursor.kind !== 'unsupported'
  const pendingMaterialIds = materials
    .filter((material) => material.ingestionStatus === 'queued' || material.ingestionStatus === 'processing')
    .map((material) => material.materialId)
    .join(',')

  const readHead = useCallback(async (mode: HeadMode) => {
    const controller = new AbortController()
    headRead.current?.abort()
    headRead.current = controller
    const scope = generation.current
    const isCurrent = () => !controller.signal.aborted && scope === generation.current
    if (mode !== 'refresh-window') setLoading(true)
    setLoadError(null)
    try {
      const result = (mode === 'initial' && enableKeyset) || mode === 'refresh-window'
        ? await listResearchMaterialPage(taskId, null, controller.signal)
        : { ...await listResearchMaterials(taskId, controller.signal), cursor: LEGACY }
      if (!isCurrent()) return
      const head = visible(result.items)
      if (mode === 'refresh-window' && result.cursor.kind !== 'unsupported') {
        // New uploads may push a previously seen row past the latest head.
        // Keep it and all previously read pages; the continuation is unchanged.
        setMaterials((current) => appendUnique(head, current))
        return
      }
      if (mode === 'refresh-window') {
        tailRead.current?.abort()
        tailRead.current = null
        setPageError(null)
        setLoadingMore(false)
      }
      setMaterials(head)
      setCursor(result.cursor)
    } catch (cause: unknown) {
      if (isCurrent() && !aborted(cause)) {
        setLoadError(cause instanceof Error ? cause.message : '研究材料暂时无法加载。')
      }
    } finally {
      if (isCurrent()) setLoading(false)
      if (headRead.current === controller) headRead.current = null
    }
  }, [enableKeyset, taskId])

  useEffect(() => {
    setCursor(LEGACY)
    setPageError(null)
    setLoadingMore(false)
    if (enableKeyset) setMaterials([])
    void readHead('initial')
    return () => {
      headRead.current?.abort()
      headRead.current = null
      tailRead.current?.abort()
      tailRead.current = null
      generation.current += 1
    }
  }, [enableKeyset, readHead])

  useEffect(() => {
    if (!pendingMaterialIds) return undefined
    let active = true
    let inFlight = false
    const controller = new AbortController()
    const pending = pendingMaterialIds.split(',')
    let offset = 0
    const refresh = async () => {
      if (inFlight) return
      inFlight = true
      const observedGeneration = observationGeneration.current
      try {
        if (!paged) {
          const result = await listResearchMaterials(taskId, controller.signal)
          if (active) setMaterials(visible(result.items))
          return
        }

        // Read only bounded batches of observed pending IDs, not more pages.
        // A head refresh would replace or lose tail rows after concurrent insertion.
        const batch = Array.from({ length: Math.min(MAX_OBSERVATIONS_PER_TICK, pending.length) }, (_, i) => pending[(offset + i) % pending.length])
        offset = (offset + batch.length) % pending.length
        const observations = new Map<string, Observation>(await Promise.all(batch.map(async (id) => {
          try {
            return [id, await getMaterialIngestionState(taskId, id, controller.signal)] as const
          } catch (cause: unknown) {
            return [id, cause instanceof ResearchMaterialsApiError && cause.status === 404 ? 'removed' : null] as const
          }
        })))
        if (!active || observedGeneration !== observationGeneration.current) return
        setMaterials((current) => current.flatMap((item) => {
          if (item.ingestionStatus !== 'queued' && item.ingestionStatus !== 'processing') return [item]
          const observation = observations.get(item.materialId)
          if (!observation) return [item]
          if (observation === 'removed') return []
          const waitingForTranscription = observation.unavailableReason === 'transcription_required'
            || observation.unavailableReason === 'transcription_unavailable'
          const status = observation.ingestionStatus === 'ready' ? 'ready'
            : observation.ingestionStatus === 'failed' && !waitingForTranscription ? 'failed'
            : item.status
          return [{ ...item, ...observation, status }]
        }))
      } catch {
        // A failed observation must leave already read rows intact.
      } finally {
        inFlight = false
      }
    }
    const timer = window.setInterval(() => { void refresh() }, POLL_INTERVAL_MS)
    return () => {
      active = false
      window.clearInterval(timer)
      controller.abort()
    }
  }, [paged, pendingMaterialIds, taskId])

  function cancelPendingReads() {
    headRead.current?.abort()
    headRead.current = null
    tailRead.current?.abort()
    tailRead.current = null
    generation.current += 1
    observationGeneration.current += 1
    setLoadError(null)
    setPageError(null)
    setLoading(false)
    setLoadingMore(false)
  }

  async function loadMore() {
    if (cursor.kind !== 'next' || tailRead.current) return
    const controller = new AbortController()
    const scope = generation.current
    tailRead.current = controller
    setLoadingMore(true)
    setPageError(null)
    const current = () => !controller.signal.aborted && scope === generation.current
    try {
      const result = await listResearchMaterialPage(taskId, cursor.value, controller.signal)
      if (!current()) return
      if (result.cursor.kind === 'unsupported') {
        // A missing header on a continuation might be a proxy stripping it,
        // not an old backend. Never take that response's rows as the head.
        const legacy = await listResearchMaterials(taskId, controller.signal)
        if (current()) {
          if (legacy.taskId !== taskId || legacy.items.some((item) => item.taskId !== taskId)) {
            throw new Error('研究材料不属于当前研究。')
          }
          // A stale opt-in head request cannot rebuild a merged window after
          // we have switched to the plain list.
          headRead.current?.abort()
          headRead.current = null
          setLoading(false)
          setMaterials(visible(legacy.items))
          setCursor(LEGACY)
        }
        return
      }
      if (result.cursor.kind === 'next' && result.cursor.value === cursor.value) {
        throw new Error('材料分页没有前进，请重试。')
      }
      setMaterials((currentItems) => appendUnique(currentItems, result.items))
      setCursor(result.cursor)
    } catch (cause: unknown) {
      if (current() && !aborted(cause)) {
        setPageError(cause instanceof Error ? cause.message : '更早的材料暂时无法加载。')
      }
    } finally {
      if (tailRead.current === controller) tailRead.current = null
      if (current()) setLoadingMore(false)
    }
  }

  return {
    materials, setMaterials, loading, loadError, cursor, loadingMore, pageError, loadMore, cancelPendingReads,
    refreshHead: () => readHead(paged ? 'refresh-window' : 'refresh-legacy'),
  }
}

import { useCallback, useEffect, useState } from 'react'
import {
  getMaterialIngestionState,
  listResearchMaterialPage,
  listResearchMaterialRows,
  ResearchMaterialsApiError,
  type ResearchMaterialPageCursor,
} from './researchMaterialsApi'
import type { ResearchMaterialRow } from './researchMaterialsModel'
import {
  isMaterialWindowCancellation,
  useResearchMaterialWindowQuery,
  type ResearchMaterialWindowKey,
} from './researchMaterialWindowQuery'

const LEGACY = { kind: 'unsupported' } as const
const POLL_INTERVAL_MS = 750
const MAX_OBSERVATIONS_PER_TICK = 4
type Observation = Awaited<ReturnType<typeof getMaterialIngestionState>> | 'removed' | null
type HeadMode = 'initial' | 'refresh-legacy' | 'refresh-window'

function visible(items: ResearchMaterialRow[]) {
  return items.filter((item) => item.status !== 'deleted')
}

function appendUnique(current: ResearchMaterialRow[], next: ResearchMaterialRow[]) {
  const seen = new Set(current.map((item) => item.materialId))
  return [...current, ...visible(next).filter(({ materialId }) => {
    if (seen.has(materialId)) return false
    seen.add(materialId)
    return true
  })]
}

/** R36 owns explicit reads/merge policy; the private Query owner handles their lifetime. */
export function useResearchMaterialWindow(taskId: string, enableKeyset: boolean, key: ResearchMaterialWindowKey) {
  const { materials, reads } = useResearchMaterialWindowQuery(key)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [cursor, setCursor] = useState<ResearchMaterialPageCursor>(LEGACY)
  const [loadingMore, setLoadingMore] = useState(false)
  const [pageError, setPageError] = useState<string | null>(null)
  const paged = cursor.kind !== 'unsupported'
  const pendingMaterialIds = materials
    .filter((material) => material.ingestionStatus === 'queued' || material.ingestionStatus === 'processing')
    .map((material) => material.materialId)
    .join(',')

  const readHead = useCallback(async (mode: HeadMode) => {
    const request = reads.begin('head', true)
    if (!request) return
    if (mode !== 'refresh-window') setLoading(true)
    setLoadError(null)
    try {
      const result = await request.run(async (signal) =>
        (mode === 'initial' && enableKeyset) || mode === 'refresh-window'
          ? listResearchMaterialPage(taskId, null, signal)
          : { ...await listResearchMaterialRows(taskId, signal), cursor: LEGACY })
      if (!request.isCurrent()) return
      const head = visible(result.items)
      if (mode === 'refresh-window' && result.cursor.kind !== 'unsupported') {
        // Keep the old tail and continuation even if the refreshed head moves.
        reads.setRows((current) => appendUnique(head, current))
        return
      }
      if (mode === 'refresh-window') {
        reads.cancel('tail')
        setPageError(null)
        setLoadingMore(false)
      }
      reads.setRows(() => head)
      setCursor(result.cursor)
    } catch (cause: unknown) {
      if (request.isCurrent() && !isMaterialWindowCancellation(cause)) {
        setLoadError(cause instanceof Error ? cause.message : '研究材料暂时无法加载。')
      }
    } finally {
      if (request.isCurrent()) setLoading(false)
      request.finish()
    }
  }, [enableKeyset, reads, taskId])

  useEffect(() => {
    void readHead('initial')
  }, [readHead])

  useEffect(() => {
    if (!pendingMaterialIds) return undefined
    const pending = pendingMaterialIds.split(',')
    let offset = 0
    const refresh = async () => {
      const request = reads.begin('ingestion')
      if (!request) return
      try {
        if (!paged) {
          const result = await request.run((signal) => listResearchMaterialRows(taskId, signal))
          if (request.isCurrent()) reads.setRows(() => visible(result.items))
          return
        }

        const batch = Array.from({ length: Math.min(MAX_OBSERVATIONS_PER_TICK, pending.length) }, (_, i) => pending[(offset + i) % pending.length])
        offset = (offset + batch.length) % pending.length
        const observations = await request.run((signal) => Promise.all(batch.map(async (id) => {
          try {
            return [id, await getMaterialIngestionState(taskId, id, signal)] as const
          } catch (cause: unknown) {
            return [id, cause instanceof ResearchMaterialsApiError && cause.status === 404 ? 'removed' : null] as const
          }
        })))
        if (!request.isCurrent()) return
        const byId = new Map<string, Observation>(observations)
        reads.setRows((current) => current.flatMap((item) => {
          if (item.ingestionStatus !== 'queued' && item.ingestionStatus !== 'processing') return [item]
          const observation = byId.get(item.materialId)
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
        request.finish()
      }
    }
    const timer = window.setInterval(() => { void refresh() }, POLL_INTERVAL_MS)
    return () => {
      window.clearInterval(timer)
      reads.cancel('ingestion')
    }
  }, [paged, pendingMaterialIds, reads, taskId])

  function cancelPendingReads() {
    reads.cancelAll()
    setLoadError(null)
    setPageError(null)
    setLoading(false)
    setLoadingMore(false)
  }

  async function loadMore() {
    if (cursor.kind !== 'next') return
    const request = reads.begin('tail')
    if (!request) return
    setLoadingMore(true)
    setPageError(null)
    try {
      const result = await request.run(async (signal) => {
        const page = await listResearchMaterialPage(taskId, cursor.value, signal)
        if (page.cursor.kind !== 'unsupported') return page
        // Keep the existing scoped legacy fallback for stripped continuation headers.
        signal.throwIfAborted()
        const legacy = await listResearchMaterialRows(taskId, signal)
        if (legacy.taskId !== taskId || legacy.items.some((item) => item.taskId !== taskId)) {
          throw new Error('研究材料不属于当前研究。')
        }
        return { ...legacy, cursor: LEGACY }
      })
      if (!request.isCurrent()) return
      if (result.cursor.kind === 'unsupported') {
        reads.cancel('head')
        setLoading(false)
        reads.setRows(() => visible(result.items))
        setCursor(LEGACY)
        return
      }
      if (result.cursor.kind === 'next' && result.cursor.value === cursor.value) {
        throw new Error('材料分页没有前进，请重试。')
      }
      reads.setRows((currentItems) => appendUnique(currentItems, result.items))
      setCursor(result.cursor)
    } catch (cause: unknown) {
      if (request.isCurrent() && !isMaterialWindowCancellation(cause)) {
        setPageError(cause instanceof Error ? cause.message : '更早的材料暂时无法加载。')
      }
    } finally {
      if (request.isCurrent()) setLoadingMore(false)
      request.finish()
    }
  }

  return {
    materials, setMaterials: reads.setRows, loading, loadError, cursor, loadingMore, pageError, loadMore, cancelPendingReads,
    isCurrent: reads.isCurrent, scopeSignal: reads.signal,
    refreshHead: () => readHead(paged ? 'refresh-window' : 'refresh-legacy'),
    retryInitial: () => readHead('initial'),
  }
}

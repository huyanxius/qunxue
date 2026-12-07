import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import {
  addResearchLibraryMaterial,
  getAgentAttachmentMaterial,
  isSupportedResearchMaterialFile,
  listAgentMaterials,
  prepareAgentMaterialContext,
  type ResearchMaterial,
} from '../../modules/research-materials'
import type { AgentAttachmentErrorCopy } from './agentAttachmentCopy'

interface ConversationAttachmentScope {
  taskId: string | null | undefined
  conversationId: string | undefined
  pendingConversationId: RefObject<string | null>
  conversationLoadGeneration: RefObject<number>
  setError: (message: string | null) => void
  errorCopy: AgentAttachmentErrorCopy
}

type MaterialLists = {
  available: ResearchMaterial[]
  attached: ResearchMaterial[]
}

type AttachmentStatusRead = {
  key: string
  generation: number
  controller: AbortController
}

function materialKey({ taskId, materialId }: ResearchMaterial) {
  return taskId + '/' + materialId
}

function isAwaitingParse(material: ResearchMaterial) {
  return material.ingestionStatus === 'queued' || material.ingestionStatus === 'processing'
}

function reconcileReadiness(rows: ResearchMaterial[], observations: ResearchMaterial[]) {
  const byKey = new Map(observations.map((row) => [materialKey(row), row]))
  let changed = false
  const next = rows.map((row) => {
    const observed = byKey.get(materialKey(row))
    if (!observed || row.status === 'deleted') return row
    const knownAt = Date.parse(row.updatedAt)
    const observedAt = Date.parse(observed.updatedAt)
    // An ingestion job or its finished parse can advance without changing the material timestamp.
    // At a tied time keep known terminal states; only a real progression out of waiting can win.
    const sameJob = Boolean(row.ingestionJobId) && row.ingestionJobId === observed.ingestionJobId
    const hasNewParse = observed.ingestionStatus === 'ready' && observed.parseVersion !== null
      && observed.parseVersion > (row.parseVersion ?? 0)
    const advances = isAwaitingParse(row) && (hasNewParse || (sameJob
      && (observed.ingestionStatus === 'ready' || observed.ingestionStatus === 'failed'
        || (row.ingestionStatus === 'queued' && observed.ingestionStatus === 'processing'))))
    if (!(observedAt > knownAt || (observedAt === knownAt && advances))) return row
    const { status, updatedAt, ingestionStatus, ingestionJobId, unavailableReason, errorCode, parseVersion, segmentCount } = observed
    changed = true
    // Reconcile status only. The current list still owns its membership and order.
    return { ...row, status, updatedAt, ingestionStatus, ingestionJobId, unavailableReason, errorCode, parseVersion, segmentCount }
  })
  return changed ? next : rows
}

/** Owns composer attachment selection and ingress, not the saved turn or page lifecycle. */
export function useConversationAttachments({
  taskId,
  conversationId,
  pendingConversationId,
  conversationLoadGeneration,
  setError,
  errorCopy,
}: ConversationAttachmentScope) {
  const [materialPickerOpen, setMaterialPickerOpen] = useState(false)
  const [materialPickerLoading, setMaterialPickerLoading] = useState(false)
  const pickerRequest = useRef<{ controller: AbortController; generation: number } | null>(null)
  const [materials, setMaterials] = useState<MaterialLists>({ available: [], attached: [] })
  const { available: availableMaterials, attached: attachedMaterials } = materials
  const attachmentStatusReads = useRef(new Set<AttachmentStatusRead>())
  const latestAttachmentRead = useRef(new Map<string, AttachmentStatusRead>())
  const materialContextKey = useRef<string | null>(null)
  const uploadTaskId = useRef<string | null>(null)
  const [materialUploading, setMaterialUploading] = useState(false)
  const uploadRequest = useRef<{ generation: number } | null>(null)
  const materialFileInputRef = useRef<HTMLInputElement>(null)

  const clearAttachedMaterials = useCallback(() => {
    setMaterials((current) => current.attached.length ? { ...current, attached: [] } : current)
  }, [])

  const releaseMaterialUpload = useCallback(() => {
    // Only release the composer; a dispatched upload still belongs to its original task.
    uploadRequest.current = null
    setMaterialUploading(false)
    if (materialFileInputRef.current) materialFileInputRef.current.value = ''
  }, [])

  const abortMaterialPickerRequest = useCallback(() => {
    const request = pickerRequest.current
    pickerRequest.current = null
    request?.controller.abort()
  }, [])

  const closeMaterialAttachmentPicker = useCallback(() => {
    abortMaterialPickerRequest()
    setMaterialPickerOpen(false)
    setMaterialPickerLoading(false)
  }, [abortMaterialPickerRequest])

  useEffect(() => abortMaterialPickerRequest, [abortMaterialPickerRequest])

  useEffect(() => {
    const request = pickerRequest.current
    if (request && request.generation !== conversationLoadGeneration.current) {
      closeMaterialAttachmentPicker()
    }
    const upload = uploadRequest.current
    if (upload && upload.generation !== conversationLoadGeneration.current) {
      releaseMaterialUpload()
    }
  }, [closeMaterialAttachmentPicker, conversationId, conversationLoadGeneration, releaseMaterialUpload, taskId])

  function removeAttachedMaterial(materialId: string) {
    setMaterials((current) => ({
      ...current,
      attached: current.attached.filter((item) => item.materialId !== materialId),
    }))
  }

  function resetAttachments() {
    setMaterials({ available: [], attached: [] })
    closeMaterialAttachmentPicker()
    releaseMaterialUpload()
    uploadTaskId.current = null
    materialContextKey.current = null
  }

  async function openMaterialAttachmentPicker() {
    abortMaterialPickerRequest()
    const controller = new AbortController()
    const request = { controller, generation: conversationLoadGeneration.current }
    pickerRequest.current = request
    // Abort can race a response already queued. Only the live picker owns writes.
    const ownsPicker = () => pickerRequest.current === request
      && request.generation === conversationLoadGeneration.current
      && !controller.signal.aborted
    setMaterialPickerOpen(true)
    setMaterialPickerLoading(true)
    try {
      const list = await listAgentMaterials(controller.signal)
      if (ownsPicker()) setMaterials(({ attached }) => ({
        available: reconcileReadiness(list, attached),
        attached: reconcileReadiness(attached, list),
      }))
    } catch (cause: unknown) {
      if (!ownsPicker()) return
      setError(cause instanceof Error ? cause.message : errorCopy.libraryUnavailable)
      setMaterialPickerOpen(false)
    } finally {
      if (ownsPicker()) {
        pickerRequest.current = null
        setMaterialPickerLoading(false)
      }
    }
  }

  function toggleAttachedMaterial(material: ResearchMaterial) {
    if (material.status !== 'ready') return
    setMaterials((current) => {
      const { attached } = current
      if (attached.some((item) => item.materialId === material.materialId)) {
        return { ...current, attached: attached.filter((item) => item.materialId !== material.materialId) }
      }
      if (attached.length >= 20) {
        setError(errorCopy.limit)
        return current
      }
      return { ...current, attached: [...attached, material] }
    })
  }

  async function uploadComposerMaterials(files: File[]) {
    const generation = conversationLoadGeneration.current
    if (!files.length || uploadRequest.current?.generation === generation) return
    const unsupported = files.find((file) => !isSupportedResearchMaterialFile(file))
    if (unsupported) {
      setError(errorCopy.unsupportedFormat(unsupported.name))
      return
    }
    const remaining = Math.max(0, 20 - attachedMaterials.length)
    if (files.length > remaining) {
      setError(errorCopy.limit)
      return
    }
    const request = { generation }
    uploadRequest.current = request
    const ownsUpload = () => uploadRequest.current === request
      && request.generation === conversationLoadGeneration.current
    setMaterialUploading(true)
    setError(null)
    try {
      let destinationTaskId = taskId ?? uploadTaskId.current
      if (!destinationTaskId) {
        const context = await prepareAgentMaterialContext(
          conversationId ?? pendingConversationId.current, materialContextKey.current ??= crypto.randomUUID(),
        )
        if (!ownsUpload()) return
        pendingConversationId.current = context.conversation_id
        uploadTaskId.current = context.task_id
        destinationTaskId = context.task_id
      }
      for (const file of files) {
        const material = await addResearchLibraryMaterial(destinationTaskId, file)
        if (!ownsUpload()) return
        setMaterials(({ attached, available }) => ({
          attached: [...attached.filter((item) => item.materialId !== material.materialId), material],
          available: [material, ...available.filter((item) => item.materialId !== material.materialId)],
        }))
      }
    } catch (cause: unknown) {
      if (ownsUpload()) setError(cause instanceof Error ? cause.message : errorCopy.uploadFailed)
    } finally {
      if (uploadRequest.current === request) releaseMaterialUpload()
    }
  }
  const attachedMaterialKeys = attachedMaterials.map(materialKey).join(',')
  const pendingAttachedMaterials = attachedMaterials.filter(isAwaitingParse).map(materialKey).join(',')

  useEffect(() => {
    const reads = attachmentStatusReads.current
    const latest = latestAttachmentRead.current
    return () => {
      for (const read of reads) read.controller.abort()
      reads.clear()
      latest.clear()
    }
  }, [])

  useEffect(() => {
    const attachedKeys = new Set(attachedMaterialKeys.split(','))
    const generation = conversationLoadGeneration.current
    // Regrouping the polling batch must not abort requests for materials that
    // remain attached to this visit. Only release reads without that owner.
    const latest = latestAttachmentRead.current
    for (const [key, read] of latest) {
      if (read.generation !== generation || !attachedKeys.has(key)) latest.delete(key)
    }
    for (const read of attachmentStatusReads.current) {
      if (read.generation === generation && attachedKeys.has(read.key)) continue
      attachmentStatusReads.current.delete(read)
      read.controller.abort()
    }
  }, [attachedMaterialKeys, conversationId, conversationLoadGeneration, taskId])

  useEffect(() => {
    if (!pendingAttachedMaterials) return undefined
    let running = false
    const refresh = async () => {
      if (running) return
      running = true
      const generation = conversationLoadGeneration.current
      const reads = attachmentStatusReads.current
      const latest = latestAttachmentRead.current
      await Promise.allSettled(pendingAttachedMaterials.split(',').map(async (key) => {
        const [sourceTaskId, materialId] = key.split('/')
        const controller = new AbortController()
        const read = { key, generation, controller }
        reads.add(read)
        latest.set(key, read)
        const ownsResult = () => !controller.signal.aborted
          && generation === conversationLoadGeneration.current
          && latest.get(key) === read
        try {
          const observed = await getAgentAttachmentMaterial(sourceTaskId, materialId, controller.signal)
          if (!ownsResult() || materialKey(observed) !== key) return
          // The attached source owns each result, not the batch that scheduled it.
          // A newer check, detachment, or another visit still revokes this result.
          setMaterials((current) => {
            if (!ownsResult() || !current.attached.some((item) => materialKey(item) === key)) return current
            const available = reconcileReadiness(current.available, [observed])
            const attached = reconcileReadiness(current.attached, [observed])
            return available === current.available && attached === current.attached ? current : { available, attached }
          })
        } finally {
          reads.delete(read)
        }
      }))
      running = false
    }
    const timer = window.setInterval(() => { void refresh() }, 1000)
    return () => window.clearInterval(timer)
  }, [conversationLoadGeneration, pendingAttachedMaterials])

  return {
    materialPickerOpen, materialPickerLoading, availableMaterials, attachedMaterials,
    materialUploading, materialFileInputRef, uploadTaskId: uploadTaskId as Readonly<typeof uploadTaskId>,
    openMaterialAttachmentPicker, closeMaterialAttachmentPicker, toggleAttachedMaterial,
    removeAttachedMaterial, clearAttachedMaterials, resetAttachments, uploadComposerMaterials,
  }
}

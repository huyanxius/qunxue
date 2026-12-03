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
  const [availableMaterials, setAvailableMaterials] = useState<ResearchMaterial[]>([])
  const materialContextKey = useRef<string | null>(null)
  const uploadTaskId = useRef<string | null>(null)
  const [attachedMaterials, setAttachedMaterials] = useState<ResearchMaterial[]>([])
  const [materialUploading, setMaterialUploading] = useState(false)
  const uploadRequest = useRef<{ generation: number } | null>(null)
  const materialFileInputRef = useRef<HTMLInputElement>(null)

  const clearAttachedMaterials = useCallback(() => setAttachedMaterials([]), [])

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
    setAttachedMaterials((current) => current.filter((item) => item.materialId !== materialId))
  }

  function resetAttachments() {
    clearAttachedMaterials()
    setAvailableMaterials([])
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
      const materials = await listAgentMaterials(controller.signal)
      if (ownsPicker()) setAvailableMaterials(materials)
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
    setAttachedMaterials((current) => {
      if (current.some((item) => item.materialId === material.materialId)) {
        return current.filter((item) => item.materialId !== material.materialId)
      }
      if (current.length >= 20) {
        setError(errorCopy.limit)
        return current
      }
      return [...current, material]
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
        setAttachedMaterials((current) => [...current.filter((item) => item.materialId !== material.materialId), material])
        setAvailableMaterials((current) => [material, ...current.filter((item) => item.materialId !== material.materialId)])
      }
    } catch (cause: unknown) {
      if (ownsUpload()) setError(cause instanceof Error ? cause.message : errorCopy.uploadFailed)
    } finally {
      if (uploadRequest.current === request) releaseMaterialUpload()
    }
  }
  const pendingAttachedMaterials = attachedMaterials
    .filter((material) => material.ingestionStatus === 'queued' || material.ingestionStatus === 'processing')
    .map((material) => `${material.taskId}/${material.materialId}`).join(',')

  useEffect(() => {
    if (!pendingAttachedMaterials) return undefined
    let active = true
    let running = false
    const refresh = async () => {
      if (running) return
      running = true
      const results = await Promise.allSettled(pendingAttachedMaterials.split(',').map((key) => {
        const [sourceTaskId, materialId] = key.split('/')
        return getAgentAttachmentMaterial(sourceTaskId, materialId)
      }))
      running = false
      if (!active) return
      const byId = new Map(results.flatMap((result) => result.status === 'fulfilled' ? [[result.value.materialId, result.value] as const] : []))
      setAttachedMaterials((current) => current.map((item) => byId.get(item.materialId) ?? item))
    }
    const timer = window.setInterval(() => { void refresh() }, 1000)
    return () => { active = false; window.clearInterval(timer) }
  }, [pendingAttachedMaterials])

  return {
    materialPickerOpen, materialPickerLoading, availableMaterials, attachedMaterials,
    materialUploading, materialFileInputRef, uploadTaskId: uploadTaskId as Readonly<typeof uploadTaskId>,
    openMaterialAttachmentPicker, closeMaterialAttachmentPicker, toggleAttachedMaterial,
    removeAttachedMaterial, clearAttachedMaterials, resetAttachments, uploadComposerMaterials,
  }
}

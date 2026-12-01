import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import {
  addResearchLibraryMaterial,
  getAgentAttachmentMaterial,
  isSupportedResearchMaterialFile,
  listAgentMaterials,
  prepareAgentMaterialContext,
  type ResearchMaterial,
} from '../../modules/research-materials'

interface ConversationAttachmentScope {
  taskId: string | null | undefined
  conversationId: string | undefined
  pendingConversationId: RefObject<string | null>
  conversationLoadGeneration: RefObject<number>
  setError: (message: string | null) => void
  text: (zh: string, en: string) => string
}

/** Owns composer attachment selection and ingress, not the saved turn or page lifecycle. */
export function useConversationAttachments({
  taskId,
  conversationId,
  pendingConversationId,
  conversationLoadGeneration,
  setError,
  text,
}: ConversationAttachmentScope) {
  const [materialPickerOpen, setMaterialPickerOpen] = useState(false)
  const [materialPickerLoading, setMaterialPickerLoading] = useState(false)
  const [availableMaterials, setAvailableMaterials] = useState<ResearchMaterial[]>([])
  const materialContextKey = useRef<string | null>(null)
  const uploadTaskId = useRef<string | null>(null)
  const [attachedMaterials, setAttachedMaterials] = useState<ResearchMaterial[]>([])
  const [materialUploading, setMaterialUploading] = useState(false)
  const materialFileInputRef = useRef<HTMLInputElement>(null)

  const clearAttachedMaterials = useCallback(() => setAttachedMaterials([]), [])

  function closeMaterialAttachmentPicker() {
    setMaterialPickerOpen(false)
  }

  function removeAttachedMaterial(materialId: string) {
    setAttachedMaterials((current) => current.filter((item) => item.materialId !== materialId))
  }

  function resetAttachments() {
    clearAttachedMaterials()
    setAvailableMaterials([])
    closeMaterialAttachmentPicker()
    uploadTaskId.current = null
    materialContextKey.current = null
  }

  async function openMaterialAttachmentPicker() {
    setMaterialPickerOpen(true)
    setMaterialPickerLoading(true)
    try {
      setAvailableMaterials(await listAgentMaterials())
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : text('研究材料暂时无法加载。', 'Research materials are unavailable.'))
      setMaterialPickerOpen(false)
    } finally {
      setMaterialPickerLoading(false)
    }
  }

  function toggleAttachedMaterial(material: ResearchMaterial) {
    if (material.status !== 'ready') return
    setAttachedMaterials((current) => {
      if (current.some((item) => item.materialId === material.materialId)) {
        return current.filter((item) => item.materialId !== material.materialId)
      }
      if (current.length >= 20) {
        setError(text('每轮最多附加 20 份研究材料。', 'You can attach up to 20 research materials per turn.'))
        return current
      }
      return [...current, material]
    })
  }

  async function uploadComposerMaterials(files: File[]) {
    if (!files.length || materialUploading) return
    const generation = conversationLoadGeneration.current
    const unsupported = files.find((file) => !isSupportedResearchMaterialFile(file))
    if (unsupported) {
      setError(text(`不支持“${unsupported.name}”的文件格式。`, `The file type for “${unsupported.name}” is not supported.`))
      return
    }
    const remaining = Math.max(0, 20 - attachedMaterials.length)
    if (files.length > remaining) {
      setError(text('每轮最多附加 20 份研究材料。', 'You can attach up to 20 research materials per turn.'))
      return
    }
    setMaterialUploading(true)
    setError(null)
    try {
      let destinationTaskId = taskId ?? uploadTaskId.current
      if (!destinationTaskId) {
        const context = await prepareAgentMaterialContext(
          conversationId ?? pendingConversationId.current, materialContextKey.current ??= crypto.randomUUID(),
        )
        if (generation !== conversationLoadGeneration.current) return
        pendingConversationId.current = context.conversation_id
        uploadTaskId.current = context.task_id
        destinationTaskId = context.task_id
      }
      for (const file of files) {
        const material = await addResearchLibraryMaterial(destinationTaskId, file)
        if (generation !== conversationLoadGeneration.current) return
        setAttachedMaterials((current) => [...current.filter((item) => item.materialId !== material.materialId), material])
        setAvailableMaterials((current) => [material, ...current.filter((item) => item.materialId !== material.materialId)])
      }
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : text('研究材料上传失败。', 'Research material upload failed.'))
    } finally {
      setMaterialUploading(false)
      if (materialFileInputRef.current) materialFileInputRef.current.value = ''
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

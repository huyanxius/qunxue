import { restoreResearchDocument, updateResearchDocument } from '../../api/researchWorkspace'
import { type DocumentDraftScope, type createDocumentDraftRuntime, sameDraftRevision } from './documentDraftRuntime'
import { documentDraftRevision } from './useResearchDocumentDraft'

// The approved adapter derives this response from the generated SDK.
type ResearchDocumentResponse = NonNullable<Awaited<ReturnType<typeof updateResearchDocument>>['data']>

function isSavedDraftAdvance(previous: ResearchDocumentResponse, saved: ResearchDocumentResponse) {
  return saved.status === 'draft' && saved.version === previous.version + 1 && Boolean(saved.revision_id)
    && saved.document_id === previous.document_id && saved.task_id === previous.task_id
    && saved.theory_plan_id === previous.theory_plan_id
}

type SectionSave = {
  document: ResearchDocumentResponse
  sectionId: string
  readContent: () => string
  isCurrent: () => boolean
  idempotencyKey: () => string
  draftScope: DocumentDraftScope | null
  draftRuntime: ReturnType<typeof createDocumentDraftRuntime> | null
  onSaving: () => void
  onUnchanged: (base: ResearchDocumentResponse) => void
  onSaved: (value: ResearchDocumentResponse, advanced: boolean) => void
  onAdvanced: (value: ResearchDocumentResponse) => void
}

export function createDocumentEditorSession() {
  let saveBase: ResearchDocumentResponse | null = null
  let saveInFlight: Promise<ResearchDocumentResponse | null> | null = null
  const draftLineage = Symbol()

  function saveBasis(document: ResearchDocumentResponse) {
    return saveBase && saveBase.version > document.version ? saveBase : document
  }

  function saveSection({
    document, sectionId, readContent, isCurrent, idempotencyKey,
    draftScope, draftRuntime, onSaving, onUnchanged, onSaved, onAdvanced,
  }: SectionSave): Promise<ResearchDocumentResponse | null> {
    if (saveInFlight) return saveInFlight
    const base = saveBasis(document)
    const content = readContent()
    if (content === base.sections.find(section => section.section_id === sectionId)?.content) {
      const local = draftScope && draftRuntime?.read(draftScope)
      if (local?.content === content) draftRuntime?.discard(local)
      onUnchanged(base)
      return Promise.resolve(base)
    }
    onSaving()
    let request: Promise<ResearchDocumentResponse | null>
    request = (async () => {
      try {
        let latest = base
        // Replay newer keystrokes with the revision just saved, never by
        // overwriting the editor with the body of an earlier response.
        while (true) {
          const pendingContent = readContent()
          const local = draftScope && draftRuntime?.read(draftScope)
          const sent = local?.content === pendingContent && sameDraftRevision(local.base, documentDraftRevision(latest)) ? local : null
          const sections = latest.sections.map(section => section.section_id === sectionId
            ? { ...section, content: pendingContent }
            : section)
          const result = await updateResearchDocument({
            path: { document_id: latest.document_id },
            headers: { 'Idempotency-Key': idempotencyKey() },
            body: { expected_version: latest.version, sections, change_summary: '用户直接编辑正文', source: 'user_edit' },
          })
          // A dispatched write can settle for its original draft. Retired
          // sessions cannot read the editor again or publish this response.
          if (sent && result.data?.document_id === latest.document_id && result.data.task_id === latest.task_id) {
            draftRuntime?.acknowledge(sent, documentDraftRevision(result.data), result.data.sections.find(section => section.section_id === sectionId)?.content)
          }
          if (!isCurrent()) return null
          if (!result.data) throw new Error('自动保存失败，请重试。')
          const advanced = isSavedDraftAdvance(latest, result.data)
          latest = result.data
          if (advanced) onAdvanced(latest)
          saveBase = latest
          if (readContent() !== pendingContent) continue
          onSaved(latest, advanced)
          return latest
        }
      } catch (error) {
        if (!isCurrent()) return null
        throw error
      } finally {
        if (saveInFlight === request) saveInFlight = null
      }
    })()
    saveInFlight = request
    return request
  }

  return {
    draftLineage,
    saveBasis,
    savedVersion: () => saveBase?.version,
    saveSection,
  }
}

export type DocumentEditorSession = ReturnType<typeof createDocumentEditorSession>

type VersionRestore = {
  document: ResearchDocumentResponse
  sourceVersion: number
  isCurrent: () => boolean
  idempotencyKey: () => string
  onRestored: (value: ResearchDocumentResponse, advanced: boolean) => void
  onRejected: (kind: 'conflict' | 'failed') => void
}

export async function restoreResearchDocumentVersion({
  document, sourceVersion, isCurrent, idempotencyKey, onRestored, onRejected,
}: VersionRestore) {
  try {
    const result = await restoreResearchDocument({
      path: { document_id: document.document_id },
      headers: { 'Idempotency-Key': idempotencyKey() },
      body: { source_version: sourceVersion, expected_version: document.version, reason: `恢复到第 ${sourceVersion} 版` },
    })
    if (!isCurrent()) return
    if (result.data) {
      if (result.data.document_id !== document.document_id || result.data.task_id !== document.task_id) return
      onRestored(result.data, isSavedDraftAdvance(document, result.data) && result.data.restored_from_version === sourceVersion)
    } else {
      onRejected(result.response?.status === 409 ? 'conflict' : 'failed')
    }
  } catch {
    if (isCurrent()) onRejected('failed')
  }
}

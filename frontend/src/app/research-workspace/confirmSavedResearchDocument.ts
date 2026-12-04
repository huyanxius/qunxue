import { confirmResearchDocument } from '../../api/researchWorkspace'
import { withDocumentConfirmationOwner } from './researchDocumentConfirmationOwner'
import type { ResearchDocumentReadOwner } from './researchDocumentReadOwner'

type ConfirmedDocument = NonNullable<Awaited<ReturnType<typeof confirmResearchDocument>>['data']>
type DocumentIdentity = Pick<ConfirmedDocument, 'document_id' | 'task_id'>
type SavedRevision = DocumentIdentity & Pick<ConfirmedDocument, 'version'>
type ConfirmationFailure = 'check-completion' | 'unavailable' | 'failed'

type ConfirmationRequest = {
  origin: DocumentIdentity
  saveCurrentSection: () => Promise<SavedRevision | null>
  isCurrent: () => boolean
  ownResponse: ResearchDocumentReadOwner
  idempotencyKey: () => string
  onConfirmed: (document: ConfirmedDocument, expectedVersion: number) => Promise<void> | void
  onRejected?: (saved: SavedRevision, failure: ConfirmationFailure) => Promise<void> | void
}

function sameDocument(origin: DocumentIdentity, value: DocumentIdentity) {
  return origin.document_id === value.document_id && origin.task_id === value.task_id
}

export async function confirmSavedResearchDocument({
  origin, saveCurrentSection, isCurrent, ownResponse, idempotencyKey, onConfirmed, onRejected,
}: ConfirmationRequest) {
  if (!isCurrent()) return
  await withDocumentConfirmationOwner(ownResponse, async ({ transport, isRetired }) => {
    const stillOwned = () => !isRetired() && isCurrent()
    if (!stillOwned()) return
    const saved = await saveCurrentSection()
    // Saving and confirmation are separate user effects. A valid in-flight
    // save may finish after navigation; it must not start a new confirmation.
    if (!saved || !stillOwned() || !sameDocument(origin, saved)) return
    let result: Awaited<ReturnType<typeof confirmResearchDocument>>
    try {
      result = await confirmResearchDocument({
        path: { document_id: saved.document_id },
        headers: { 'Idempotency-Key': idempotencyKey() },
        body: { expected_version: saved.version },
        ...transport,
      })
    } catch {
      if (stillOwned()) await onRejected?.(saved, 'failed')
      return
    }
    // The explicit write may finish, but only the original view can use its response.
    if (!stillOwned()) return
    if (result.data) {
      if (sameDocument(origin, result.data)) await onConfirmed(result.data, saved.version)
      return
    }
    const status = result.response?.status
    const failure = status === 409 && 'error' in result && result.error?.error?.code === 'validation_error'
      ? 'check-completion'
      : status === 401 || status === 403 || status === 404 ? 'unavailable' : 'failed'
    await onRejected?.(saved, failure)
  })
}

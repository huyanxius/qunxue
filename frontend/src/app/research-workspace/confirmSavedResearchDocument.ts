import { confirmResearchDocument } from '../../api/researchWorkspace'

type ConfirmedDocument = NonNullable<Awaited<ReturnType<typeof confirmResearchDocument>>['data']>
type DocumentIdentity = Pick<ConfirmedDocument, 'document_id' | 'task_id'>
type SavedRevision = DocumentIdentity & Pick<ConfirmedDocument, 'version'>

type ConfirmationRequest = {
  origin: DocumentIdentity
  saveCurrentSection: () => Promise<SavedRevision | null>
  isCurrent: () => boolean
  idempotencyKey: () => string
  onConfirmed: (document: ConfirmedDocument, expectedVersion: number) => Promise<void> | void
}

function sameDocument(origin: DocumentIdentity, value: DocumentIdentity) {
  return origin.document_id === value.document_id && origin.task_id === value.task_id
}

export async function confirmSavedResearchDocument({
  origin, saveCurrentSection, isCurrent, idempotencyKey, onConfirmed,
}: ConfirmationRequest) {
  if (!isCurrent()) return
  const saved = await saveCurrentSection()
  // Saving and confirmation are separate user effects. A valid in-flight
  // save may finish after navigation; it must not start a new confirmation.
  if (!saved || !isCurrent() || !sameDocument(origin, saved)) return
  const result = await confirmResearchDocument({
    path: { document_id: saved.document_id },
    headers: { 'Idempotency-Key': idempotencyKey() },
    body: { expected_version: saved.version },
  })
  // Do not cancel a confirmation once the explicit action has been sent.
  // Its response can affect only the still-open originating view.
  if (result.data && isCurrent() && sameDocument(origin, result.data)) {
    await onConfirmed(result.data, saved.version)
  }
}

import { uploadResearchMaterial } from './researchMaterialsApi'

/**
 * Entry pages hand the first batch to the existing task-scoped material system.
 * Keeping the loop here prevents app routes from depending on its transport adapter.
 */
export async function uploadInitialResearchMaterials(
  taskId: string,
  files: readonly File[],
): Promise<void> {
  for (const file of files) await uploadResearchMaterial(taskId, file, 'other')
}

export type InitialResearchMaterialSelection = Readonly<{
  file: File
  requestKey: string
}>

export function prepareInitialResearchMaterialSelections(files: readonly File[]): InitialResearchMaterialSelection[] {
  return files.map(file => ({
    file,
    requestKey: globalThis.crypto?.randomUUID?.()
      ?? `initial-research-material:${Date.now()}:${Math.random().toString(36).slice(2)}`,
  }))
}

/** Use the same key when the server may have committed but success was not received. */
export async function continueInitialResearchMaterials(
  taskId: string,
  selections: readonly InitialResearchMaterialSelection[],
  acknowledged: Set<string>,
  signal?: AbortSignal,
): Promise<void> {
  for (const { file, requestKey } of selections) {
    signal?.throwIfAborted()
    if (acknowledged.has(requestKey)) continue
    await uploadResearchMaterial(taskId, file, 'other', signal, requestKey)
    signal?.throwIfAborted()
    acknowledged.add(requestKey)
  }
}

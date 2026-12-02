import { beforeEach, expect, it, vi } from 'vitest'

import { confirmResearchDocument } from '../../api/researchWorkspace'
import { confirmSavedResearchDocument } from './confirmSavedResearchDocument'

vi.mock('../../api/researchWorkspace', () => ({ confirmResearchDocument: vi.fn() }))

const confirm = vi.mocked(confirmResearchDocument)
type Result = Awaited<ReturnType<typeof confirmResearchDocument>>
const origin = { document_id: 'document-a', task_id: 'task-1' }
const saved = { ...origin, version: 4 }
const confirmed = { ...origin, version: 5, status: 'confirmed' }
const success = { data: confirmed } as Result

function delayed<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => { confirm.mockReset() })

it('does not issue confirmation if the route was left while saving', async () => {
  const save = delayed<typeof saved>()
  const isCurrent = vi.fn(() => true)
  const onConfirmed = vi.fn()
  const command = confirmSavedResearchDocument({
    origin, saveCurrentSection: () => save.promise, isCurrent, idempotencyKey: () => 'stable-key', onConfirmed,
  })
  isCurrent.mockReturnValue(false)
  save.resolve(saved)
  await command
  expect(confirm).not.toHaveBeenCalled()
  expect(onConfirmed).not.toHaveBeenCalled()
})

it.each([null, { ...saved, document_id: 'document-b' }, { ...saved, task_id: 'task-2' }])('never falls back to the stale version or a different document when save returns %j', async (save) => {
  await confirmSavedResearchDocument({
    origin, saveCurrentSection: async () => save, isCurrent: () => true, idempotencyKey: () => 'stable-key', onConfirmed: vi.fn(),
  })
  expect(confirm).not.toHaveBeenCalled()
})

it('confirms the real saved version on the origin with the same request contract', async () => {
  confirm.mockResolvedValue(success)
  const onConfirmed = vi.fn()
  await confirmSavedResearchDocument({
    origin, saveCurrentSection: async () => saved, isCurrent: () => true, idempotencyKey: () => 'stable-key', onConfirmed,
  })
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    path: { document_id: 'document-a' }, body: { expected_version: 4 }, headers: { 'Idempotency-Key': 'stable-key' },
  })
  expect(onConfirmed).toHaveBeenCalledExactlyOnceWith(confirmed, 4)
})

it('leaves the dispatched confirmation intact but does not publish its late result into another view', async () => {
  const receipt = delayed<Result>()
  confirm.mockReturnValue(receipt.promise)
  const isCurrent = vi.fn(() => true)
  const onConfirmed = vi.fn()
  const command = confirmSavedResearchDocument({
    origin, saveCurrentSection: async () => saved, isCurrent, idempotencyKey: () => 'stable-key', onConfirmed,
  })
  await Promise.resolve()
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(confirm.mock.calls[0]?.[0]).not.toHaveProperty('signal')
  isCurrent.mockReturnValue(false)
  receipt.resolve(success)
  await command
  expect(onConfirmed).not.toHaveBeenCalled()
})

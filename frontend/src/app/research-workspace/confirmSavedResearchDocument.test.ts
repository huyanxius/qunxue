import { beforeEach, expect, it, vi } from 'vitest'

import { confirmResearchDocument } from '../../api/researchWorkspace'
import { confirmSavedResearchDocument } from './confirmSavedResearchDocument'
import type { ResearchDocumentReadOwner } from './researchDocumentReadOwner'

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

function responseOwner(controller = new AbortController()): ResearchDocumentReadOwner {
  return (_kind, run) => {
    const isRetired = () => controller.signal.aborted
    return {
      result: run({ signal: controller.signal, isRetired }),
      isRetired,
      cancel: () => controller.abort(),
    }
  }
}

beforeEach(() => { confirm.mockReset() })

it('does not issue confirmation if the route was left while saving', async () => {
  const save = delayed<typeof saved>()
  const isCurrent = vi.fn(() => true)
  const onConfirmed = vi.fn()
  const command = confirmSavedResearchDocument({
    origin, ownResponse: responseOwner(), saveCurrentSection: () => save.promise, isCurrent, idempotencyKey: () => 'stable-key', onConfirmed,
  })
  isCurrent.mockReturnValue(false)
  save.resolve(saved)
  await command
  expect(confirm).not.toHaveBeenCalled()
  expect(onConfirmed).not.toHaveBeenCalled()
})

it.each([null, { ...saved, document_id: 'document-b' }, { ...saved, task_id: 'task-2' }])('never falls back to the stale version or a different document when save returns %j', async (save) => {
  await confirmSavedResearchDocument({
    origin, ownResponse: responseOwner(), saveCurrentSection: async () => save, isCurrent: () => true, idempotencyKey: () => 'stable-key', onConfirmed: vi.fn(),
  })
  expect(confirm).not.toHaveBeenCalled()
})

it('confirms the real saved version on the origin with the same request contract', async () => {
  confirm.mockResolvedValue(success)
  const onConfirmed = vi.fn()
  await confirmSavedResearchDocument({
    origin, ownResponse: responseOwner(), saveCurrentSection: async () => saved, isCurrent: () => true, idempotencyKey: () => 'stable-key', onConfirmed,
  })
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    path: { document_id: 'document-a' }, body: { expected_version: 4 }, headers: { 'Idempotency-Key': 'stable-key' },
    signal: expect.any(AbortSignal), fetch: expect.any(Function),
  })
  expect(onConfirmed).toHaveBeenCalledExactlyOnceWith(confirmed, 4)
})

it('leaves the dispatched confirmation intact but does not publish its late result into another view', async () => {
  const receipt = delayed<Result>()
  confirm.mockReturnValue(receipt.promise)
  const isCurrent = vi.fn(() => true)
  const onConfirmed = vi.fn()
  const command = confirmSavedResearchDocument({
    origin, ownResponse: responseOwner(), saveCurrentSection: async () => saved, isCurrent, idempotencyKey: () => 'stable-key', onConfirmed,
  })
  await Promise.resolve()
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(confirm.mock.calls[0]?.[0].signal?.aborted).toBe(false)
  isCurrent.mockReturnValue(false)
  receipt.resolve(success)
  await command
  expect(onConfirmed).not.toHaveBeenCalled()
})


it.each([
  [409, 'validation_error', 'check-completion'],
  [409, 'conflict', 'failed'],
  [401, 'session_expired', 'unavailable'],
  [403, 'forbidden', 'unavailable'],
  [404, 'not_found', 'unavailable'],
  [500, 'internal_server_error', 'failed'],
] as const)('classifies only the current HTTP %s %s rejection without forwarding its body', async (status, code, failure) => {
  confirm.mockResolvedValue({
    response: new Response(null, { status }),
    error: { error: { code, message: 'Fixture details must not be shown' } },
  } as Result)
  const onConfirmed = vi.fn()
  const onRejected = vi.fn()
  await confirmSavedResearchDocument({
    origin, ownResponse: responseOwner(), saveCurrentSection: async () => saved, isCurrent: () => true, idempotencyKey: () => 'stable-key', onConfirmed, onRejected,
  })
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(onConfirmed).not.toHaveBeenCalled()
  expect(onRejected).toHaveBeenCalledExactlyOnceWith(saved, failure)
})

it.each(['synchronous', 'asynchronous'])('handles a %s confirmation failure without a resend', async (timing) => {
  const failure = new TypeError('Fixture transport details')
  if (timing === 'synchronous') confirm.mockImplementation(() => { throw failure })
  else confirm.mockRejectedValue(failure)
  const onRejected = vi.fn()
  await confirmSavedResearchDocument({
    origin, ownResponse: responseOwner(), saveCurrentSection: async () => saved, isCurrent: () => true, idempotencyKey: () => 'stable-key', onConfirmed: vi.fn(), onRejected,
  })
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(onRejected).toHaveBeenCalledExactlyOnceWith(saved, 'failed')
})

it('does not publish a late rejected confirmation from an old view', async () => {
  const receipt = delayed<Result>()
  confirm.mockReturnValue(receipt.promise)
  const isCurrent = vi.fn(() => true)
  const onRejected = vi.fn()
  const command = confirmSavedResearchDocument({
    origin, ownResponse: responseOwner(), saveCurrentSection: async () => saved, isCurrent, idempotencyKey: () => 'stable-key', onConfirmed: vi.fn(), onRejected,
  })
  await Promise.resolve()
  expect(confirm).toHaveBeenCalledTimes(1)
  isCurrent.mockReturnValue(false)
  receipt.resolve({
    response: new Response(null, { status: 409 }),
    error: { error: { code: 'validation_error' } },
  } as Result)
  await command
  expect(onRejected).not.toHaveBeenCalled()
})

it('does not confirm when the session retires during a save before the view has changed', async () => {
  const save = delayed<typeof saved>()
  const controller = new AbortController()
  const onConfirmed = vi.fn()
  const command = confirmSavedResearchDocument({
    origin, ownResponse: responseOwner(controller), saveCurrentSection: () => save.promise,
    isCurrent: () => true, idempotencyKey: () => 'stable-key', onConfirmed,
  })
  controller.abort()
  save.resolve(saved)
  await command
  expect(confirm).not.toHaveBeenCalled()
  expect(onConfirmed).not.toHaveBeenCalled()
})

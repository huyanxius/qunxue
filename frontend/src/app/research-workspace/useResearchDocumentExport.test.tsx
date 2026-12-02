import { act, cleanup, renderHook } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { exportResearchDocument } from '../../api/researchWorkspace'
import { createResearchDocumentExportRuntime, ResearchDocumentExportContext } from './researchDocumentExportRuntime'
import { useResearchDocumentExport } from './useResearchDocumentExport'

vi.mock('../../api/researchWorkspace', () => ({ exportResearchDocument: vi.fn() }))

const request = vi.mocked(exportResearchDocument)
type Response = Awaited<ReturnType<typeof exportResearchDocument>>
const a = { document_id: 'doc-a', task_id: 'task-a', version: 3, title: 'A' }
const b = { document_id: 'doc-b', task_id: 'task-a', version: 7, title: 'B' }
const firstPrincipal = 'first-session'
let downloads: string[]

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function response(document: typeof a): Response {
  return { data: { ...document, filename: document.document_id + '-v' + document.version + '.md',
    markdown: document.title + ' content' } } as Response
}

function setup() {
  const runtime = createResearchDocumentExportRuntime()
  runtime.activate(firstPrincipal)
  const wrapper = ({ children }: PropsWithChildren) => (
    <ResearchDocumentExportContext.Provider value={runtime}>{children}</ResearchDocumentExportContext.Provider>
  )
  const hook = renderHook(({ principal, document }) => useResearchDocumentExport({
    principal, document, readSavedSnapshot: async () => document,
  }), { initialProps: { principal: firstPrincipal, document: a }, wrapper })
  return { runtime, ...hook }
}

beforeEach(() => {
  request.mockReset()
  downloads = []
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:https://fixture.invalid/export' }
    static revokeObjectURL() {}
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download)
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('allows B while A is pending and does not let A completion clear B', async () => {
  const heldA = deferred<Response>()
  const heldB = deferred<Response>()
  request.mockReturnValueOnce(heldA.promise).mockReturnValueOnce(heldB.promise)
  const { result, rerender } = setup()
  let jobA!: Promise<void>
  let jobB!: Promise<void>
  await act(async () => { jobA = result.current.start('markdown') })
  expect(result.current.state.working).toBe(true)
  rerender({ principal: firstPrincipal, document: b })
  expect(result.current.state.working).toBe(false)
  await act(async () => { jobB = result.current.start('markdown') })
  expect(result.current.state.working).toBe(true)
  expect(request.mock.calls.map(([options]) => [options.path.document_id, options.query?.version]))
    .toEqual([['doc-a', 3], ['doc-b', 7]])

  await act(async () => { heldA.resolve(response(a)); await jobA })
  expect(result.current.state.working).toBe(true)
  expect(downloads).toEqual(['doc-a-v3.md'])
  await act(async () => { heldB.resolve(response(b)); await jobB })
  expect(result.current.state.working).toBe(false)
  expect(downloads).toEqual(['doc-a-v3.md', 'doc-b-v7.md'])
})

it('does not deliver a response belonging to the wrong saved version', async () => {
  request.mockResolvedValue(response({ ...a, version: 4 }))
  const { result } = setup()
  await act(async () => { await result.current.start('markdown') })
  expect(request).toHaveBeenCalledWith({ path: { document_id: 'doc-a' }, query: { version: 3 } })
  expect(downloads).toEqual([])
  expect(result.current.state.working).toBe(false)
})

it('a same-session provider can complete after the view unmounts, but not after authentication changes', async () => {
  const held = deferred<Response>()
  request.mockReturnValueOnce(held.promise)
  const { result, unmount } = setup()
  let job!: Promise<void>
  await act(async () => { job = result.current.start('markdown') })
  unmount()
  held.resolve(response(a))
  await job
  expect(downloads).toEqual(['doc-a-v3.md'])

  const old = deferred<Response>()
  request.mockReturnValueOnce(old.promise)
  const next = setup()
  await act(async () => { job = next.result.current.start('markdown') })
  next.unmount()
  next.runtime.activate('other-session-for-same-user')
  old.resolve(response(a))
  await job
  expect(downloads).toEqual(['doc-a-v3.md'])
})

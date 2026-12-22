import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { exportResearchDocument } from '../../api/researchWorkspace'
import { createDocxExport } from '../../modules/research-document'
import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { createResearchDocumentExportRuntime, ResearchDocumentExportContext } from './researchDocumentExportRuntime'
import { useResearchDocumentExport } from './useResearchDocumentExport'

vi.mock('../../api/researchWorkspace', () => ({ exportResearchDocument: vi.fn() }))
vi.mock('../../modules/research-document', async importOriginal => ({
  ...await importOriginal<typeof import('../../modules/research-document')>(),
  createDocxExport: vi.fn(),
}))

const request = vi.mocked(exportResearchDocument)
const renderDocx = vi.mocked(createDocxExport)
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
    markdown: document.title + ' content', manifest: {
      formal_document: { title: document.title, sections: [{ title: 'Text', content: 'Fixture' }] },
      formatting: { csl_style_id: 'china-national-standard-gb-t-7714-2015-author-date', template_id: 'chinese-social-science', locale: 'zh-CN' },
      citation_audit: [],
    } } } as Response
}

function setup() {
  const runtime = createResearchDocumentExportRuntime()
  const client = new QueryClient()
  runtime.activate(firstPrincipal)
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>
      <PrivateQuerySessionContext.Provider value={{ user: { userId: 'fixture-user' }, sessionId: firstPrincipal }}>
        <ResearchDocumentExportContext.Provider value={runtime}>{children}</ResearchDocumentExportContext.Provider>
      </PrivateQuerySessionContext.Provider>
    </QueryClientProvider>
  )
  const hook = renderHook(({ principal, document }) => useResearchDocumentExport({
    principal, document, readSavedSnapshot: async () => document,
  }), { initialProps: { principal: firstPrincipal, document: a }, wrapper })
  return { client, runtime, ...hook }
}

beforeEach(() => {
  request.mockReset()
  renderDocx.mockReset()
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

it.each(['markdown', 'audit'] as const)('releases a failed %s download and retries the latest saved version', async kind => {
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  vi.mocked(HTMLAnchorElement.prototype.click).mockImplementationOnce(() => {
    throw new Error('private download detail')
  })
  const updated = { ...a, version: 4 }
  request.mockResolvedValueOnce(response(a)).mockResolvedValueOnce(response(updated))
  const { result, rerender } = setup()
  await act(async () => { await result.current.start(kind) })
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:https://fixture.invalid/export')
  expect(result.current.state.exportFailure?.kind).toBe('requestFailed')
  expect(JSON.stringify(result.current.state)).not.toContain('private download detail')
  expect(result.current.state.working).toBe(false)
  expect(downloads).toEqual([])
  rerender({ principal: firstPrincipal, document: updated })
  await act(async () => { await result.current.start(kind) })
  expect(result.current.state.exportFailure).toBeNull()
  expect(revoke).toHaveBeenCalledTimes(2)
  expect(downloads).toEqual([kind === 'markdown' ? 'doc-a-v4.md' : 'doc-a-v4.audit.json'])
})

it('does not deliver a response belonging to the wrong saved version', async () => {
  request.mockResolvedValue(response({ ...a, version: 4 }))
  const { result } = setup()
  await act(async () => { await result.current.start('markdown') })
  expect(request).toHaveBeenCalledWith({ path: { document_id: 'doc-a' }, query: { version: 3 }, signal: expect.any(AbortSignal) })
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

it('retires the download while Word is still rendering even before the visible owner changes', async () => {
  const rendering = deferred<Blob>()
  request.mockResolvedValue(response(a))
  renderDocx.mockReturnValueOnce(rendering.promise)
  const { client, result } = setup()
  let job!: Promise<void>
  await act(async () => { job = result.current.start('docx') })
  await waitFor(() => expect(renderDocx).toHaveBeenCalledTimes(1))
  expect(result.current.state.working).toBe(true)
  await act(async () => {
    // The account clears private reads before changing the visible principal.
    await client.cancelQueries({ queryKey: ['private'] })
    rendering.resolve(new Blob(['completed obsolete formatting']))
    await job
  })
  expect(request.mock.calls[0][0].signal?.aborted).toBe(true)
  expect(downloads).toEqual([])
  expect(result.current.state.working).toBe(false)
  expect(result.current.state.docxFailed).toBe(false)
})

it('continues to show an active Word rendering failure without delivering a file', async () => {
  request.mockResolvedValue(response(a))
  renderDocx.mockRejectedValueOnce(new Error('fixture rendering failure'))
  const { result } = setup()
  await act(async () => { await result.current.start('docx') })
  expect(result.current.state.docxFailed).toBe(true)
  expect(result.current.state.working).toBe(false)
  expect(downloads).toEqual([])
})

it('reports a current transport failure without exposing its raw error or retrying', async () => {
  request.mockRejectedValueOnce(new Error('fixture network rejection'))
  const { result } = setup()
  await act(async () => { await result.current.start('markdown') })
  expect(result.current.state.working).toBe(false)
  expect(result.current.state.exportFailure).toMatchObject({ kind: 'requestFailed', requestId: null })
  expect(request).toHaveBeenCalledTimes(1)
  expect(downloads).toEqual([])
})

it('ignores server-supplied text that does not match the request ID contract', async () => {
  request.mockResolvedValueOnce({
    data: undefined,
    error: { error: { code: 'internal_server_error', message: 'fixture only', trace_id: 'ca836763-122d-454a-9d16-a599bf697d9c' } },
    response: new Response(null, { status: 503, headers: { 'X-Request-ID': 'unrelated raw text' } }),
  })
  const { result } = setup()
  await act(async () => { await result.current.start('audit') })
  expect(result.current.state.exportFailure).toMatchObject({ kind: 'requestFailed', requestId: null })
  expect(downloads).toEqual([])
})

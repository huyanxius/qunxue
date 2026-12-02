// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import { subscribeToSessionRejected } from '../../api/sessionEvents'
import { previewQdpxImport } from './researchExchangeApi'

const task = 'synthetic-task'
const preview = {
  exchange_id: 'synthetic-preview',
  valid: true,
  project: { name: '合成项目', origin: 'test', source_count: 1, code_count: 0, memo_count: 0, case_count: 0 },
  restored: false,
} as const
const qdpxType = 'application/vnd.qdpx'

function compatibleWebApis() {
  // The Node Web APIs share a realm; this setting enables the same branch as a normal browser.
  vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:5173' } })
}

function watchPost(status: number, payload: unknown) {
  const fetch = vi.fn(async (_request: Request) => Response.json(payload, { status }))
  vi.stubGlobal('fetch', fetch)
  return { fetch, request() {
    expect(fetch).toHaveBeenCalledOnce()
    const request = fetch.mock.lastCall?.[0]
    if (!request) throw new Error('Missing QDPX preview request')
    expect(request.method).toBe('POST')
    expect(new URL(request.url).pathname).toBe('/api/research-tasks/synthetic-task/exchange/qdpx-preview')
    expect(request.credentials).toBe('include')
    expect(request.headers.get('Idempotency-Key')).toMatch(/^research-exchange:/)
    return request
  } }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('QDPX preview multipart transport', () => {
  it('lets the browser upload the same named bytes without pre-reading the file', async () => {
    compatibleWebApis()
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 7, 255])
    const source = new File([bytes], '研究资料.qdpx', { type: qdpxType })
    const preRead = vi.spyOn(source, 'arrayBuffer')
    const transport = watchPost(200, preview)

    await expect(previewQdpxImport(task, source)).resolves.toEqual(preview)

    const request = transport.request()
    expect(request.headers.get('Content-Type')).toMatch(/^multipart\/form-data; boundary=/)
    expect(request.headers.get('Content-Type')).not.toContain('----qunxue-')
    const form = await request.formData()
    expect([...form.keys()]).toEqual(['file'])
    const uploaded = form.get('file')
    if (!(uploaded instanceof File)) throw new Error('Missing parsed file part')
    expect([uploaded.name, uploaded.type]).toEqual([source.name, source.type])
    expect(new Uint8Array(await uploaded.arrayBuffer())).toEqual(bytes)
    expect(preRead).not.toHaveBeenCalled()
  })

  it('retains legacy escaping for a quoted filename', async () => {
    compatibleWebApis()
    const source = new File(['synthetic transport'], '资料"引号".qdpx', { type: qdpxType })
    const read = vi.spyOn(source, 'arrayBuffer')
    const transport = watchPost(200, preview)

    await previewQdpxImport(task, source)

    const request = transport.request()
    expect(request.headers.get('Content-Type')).toContain('----qunxue-')
    expect(await request.text()).toContain('filename="资料\\"引号\\".qdpx"')
    expect(read).toHaveBeenCalledOnce()
  })

  it('chooses compatibility before submitting when FormData is not usable by Request', async () => {
    compatibleWebApis()
    vi.stubGlobal('FormData', class SeparateRealmFormData { append() { /* incompatible body */ } })
    const source = new File(['synthetic transport'], '研究资料.qdpx', { type: qdpxType })
    const read = vi.spyOn(source, 'arrayBuffer')
    const transport = watchPost(200, preview)

    await previewQdpxImport(task, source)

    expect(transport.request().headers.get('Content-Type')).toContain('----qunxue-')
    expect(read).toHaveBeenCalledOnce()
  })

  it.each([401, 404, 503])('shows the original HTTP %s error without resubmitting the file', async (status) => {
    compatibleWebApis()
    const source = new File(['synthetic transport'], '研究资料.qdpx', { type: qdpxType })
    const read = vi.spyOn(source, 'arrayBuffer')
    const transport = watchPost(status, { error: { message: '原始预览说明' } })
    const sessionRejected = vi.fn()
    const stop = subscribeToSessionRejected(sessionRejected)
    try {
      await expect(previewQdpxImport(task, source)).rejects.toThrow('原始预览说明')
      expect(transport.request().headers.get('Content-Type')).not.toContain('----qunxue-')
      expect(read).not.toHaveBeenCalled()
      expect(sessionRejected).toHaveBeenCalledTimes(status === 401 ? 1 : 0)
    } finally {
      stop()
    }
  })
})

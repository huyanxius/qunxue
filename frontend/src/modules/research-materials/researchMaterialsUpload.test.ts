// @vitest-environment node
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { uploadResearchMaterial } from './researchMaterialsApi'

beforeEach(() => {
  vi.stubGlobal('window', { location: { href: 'http://127.0.0.1/app' } })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function accepted() {
  return new Response(JSON.stringify({
    task_id: 'task-1', material_id: 'upload-1', filename: '访谈.txt', media_type: 'text/plain',
    size_bytes: 7, status: 'processing', version: 1, updated_at: '2026-08-29T00:00:00Z',
  }), { status: 201, headers: { 'Content-Type': 'application/json' } })
}

describe('normal and compatibility research upload', () => {
  it('uses compatible native FormData without reading the user file into an application buffer', async () => {
    const fetch = vi.fn(async (_request: Request) => accepted())
    vi.stubGlobal('fetch', fetch)
    const file = new File(['content'], '访谈.txt', { type: 'text/plain' })
    const read = vi.spyOn(file, 'arrayBuffer')

    expect((await uploadResearchMaterial('task-1', file, 'field_note')).materialId).toBe('upload-1')

    expect(read).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledOnce()
    const request = fetch.mock.calls[0][0]
    expect(request.method).toBe('POST')
    expect(request.credentials).toBe('include')
    expect(new URL(request.url).pathname).toBe('/api/research-tasks/task-1/materials')
    expect(request.headers.get('Content-Type')).toMatch(/^multipart\/form-data; boundary=(?!---+qunxue)/)
    expect(request.headers.get('Idempotency-Key')).toEqual(expect.any(String))
    const form = await request.formData()
    expect(Array.from(form.keys())).toEqual(['file', 'material_kind', 'defer_processing'])
    expect(form.get('material_kind')).toBe('field_note')
    expect(form.get('defer_processing')).toBe('true')
    const part = form.get('file') as File
    expect({ name: part.name, type: part.type, content: await part.text() })
      .toEqual({ name: '访谈.txt', type: 'text/plain', content: 'content' })
  })

  it('keeps the legacy encoder when the Fetch Request and DOM FormData cannot interoperate', async () => {
    const { JSDOM } = createRequire(import.meta.url)('jsdom')
    const embedded = new JSDOM('', { url: 'http://127.0.0.1/app' })
    try {
      const dom = embedded.window
      vi.stubGlobal('File', dom.File)
      vi.stubGlobal('Blob', dom.Blob)
      vi.stubGlobal('FileReader', dom.FileReader)
      vi.stubGlobal('FormData', dom.FormData)
      const file = new File(['content'], 'compat.txt', { type: 'text/plain' })
      const mixed = new FormData()
      mixed.append('file', file)
      const broken = new Request('http://127.0.0.1/probe', { method: 'POST', body: mixed })
      expect(typeof file.stream).toBe('undefined')
      if (broken.headers.get('Content-Type')?.startsWith('text/plain')) {
        expect(await broken.text()).toBe('[object FormData]')
      } else {
        // Node 22 recognizes the foreign container but cannot stream its File.
        const payload = await Promise.race([
          broken.text().catch(() => null),
          new Promise<null>(resolve => setTimeout(() => resolve(null), 120)),
        ])
        expect(payload).toBeNull()
      }
      const read = typeof file.arrayBuffer === 'function'
        ? vi.spyOn(file, 'arrayBuffer')
        : vi.spyOn(FileReader.prototype, 'readAsArrayBuffer')
      const fetch = vi.fn(async (_request: Request) => accepted())
      vi.stubGlobal('fetch', fetch)

      await uploadResearchMaterial('task-1', file, 'other')

      expect(read).toHaveBeenCalledOnce()
      const request = fetch.mock.calls[0][0]
      expect(request.headers.get('Content-Type')).toContain('boundary=----qunxue-')
      expect(await request.text()).toContain('filename="compat.txt"\r\nContent-Type: text/plain\r\n\r\ncontent')
    } finally {
      embedded.window.close()
    }
  })

  it.each(['quoted"name.txt', 'back\\slash.txt', 'line\nbreak.txt', 'line\rbreak.txt'])(
    'retains legacy filename formatting for %s',
    async (name) => {
      const fetch = vi.fn(async (_request: Request) => accepted())
      vi.stubGlobal('fetch', fetch)

      await uploadResearchMaterial('task-1', new File(['content'], name), 'other')

      const request = fetch.mock.calls[0][0]
      expect(request.headers.get('Content-Type')).toContain('boundary=----qunxue-')
      const escaped = name.replace(/[\r\n]/g, ' ').replace(/["\\]/g, char => '\\' + char)
      expect(await request.text()).toContain('filename="' + escaped + '"\r\nContent-Type: application/octet-stream')
    },
  )

  it('never reads or dispatches a pre-cancelled upload', async () => {
    const fetch = vi.fn(async (_request: Request) => accepted())
    vi.stubGlobal('fetch', fetch)
    const file = new File(['content'], 'cancelled.txt')
    const read = vi.spyOn(file, 'arrayBuffer')
    const signal = AbortSignal.abort()

    await expect(uploadResearchMaterial('task-1', file, 'other', signal)).rejects.toBe(signal.reason)
    expect(read).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('will not dispatch if the signal aborts while legacy compatibility encoding is pending', async () => {
    const fetch = vi.fn(async (_request: Request) => accepted())
    vi.stubGlobal('fetch', fetch)
    const file = new File(['content'], 'compat"cancel.txt')
    let finishRead!: (value: ArrayBuffer) => void
    const read = vi.spyOn(file, 'arrayBuffer').mockReturnValue(new Promise(resolve => { finishRead = resolve }))
    const controller = new AbortController()
    const upload = uploadResearchMaterial('task-1', file, 'other', controller.signal)
    expect(read).toHaveBeenCalledOnce()
    controller.abort()
    finishRead(new TextEncoder().encode('content').buffer)

    await expect(upload).rejects.toBe(controller.signal.reason)
    expect(fetch).not.toHaveBeenCalled()
  })
})

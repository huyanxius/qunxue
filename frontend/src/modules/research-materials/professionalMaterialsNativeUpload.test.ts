// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import { uploadMaterialBatch } from './professionalMaterialsApi'
import { uploadResearchMaterial } from './researchMaterialsApi'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function watchFetch(status: number, json: unknown) {
  const send = vi.fn(async (_request: Request) => Response.json(json, { status }))
  vi.stubGlobal('fetch', send)
  return send
}

function openBrowserLikeRuntime() {
  // Node's Web APIs agree on the Blob/FormData/Request realm. The application
  // checks for window to keep manual encoding in non-browser environments.
  vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:5173' } })
}

describe('professional archive batch multipart ownership', () => {
  it('uses native ordered repeated file parts without reading the original files into JS', async () => {
    openBrowserLikeRuntime()
    const files = [
      new File(['乙访谈'], '乙 访谈.txt', { type: 'text/plain' }),
      new File(['甲田野'], '甲 田野.txt', { type: 'text/plain' }),
    ]
    const reads = files.map((file) => vi.spyOn(file, 'arrayBuffer'))
    const payload = {
      batch_id: 'batch-1',
      items: [
        { filename: '乙 访谈.txt', status: 'created', material_id: 'material-1' },
        { filename: '甲 田野.txt', status: 'failed', error_code: 'synthetic_partial_failure' },
      ],
    }
    const fetch = watchFetch(207, payload)

    await expect(uploadMaterialBatch('task-1', 'batch-1', files, 'field_note')).resolves.toEqual(payload)

    expect(fetch).toHaveBeenCalledOnce()
    const request = fetch.mock.calls[0][0]
    expect(request.credentials).toBe('include')
    expect(request.method).toBe('POST')
    expect(new URL(request.url).pathname).toBe('/api/research-tasks/task-1/material-archive/batches/batch-1/materials')
    expect(request.headers.get('Idempotency-Key')).toEqual(expect.any(String))
    expect(request.headers.get('Content-Type')).toMatch(/^multipart\/form-data; boundary=/)
    expect(request.headers.get('Content-Type')).not.toContain('----qunxue-')
    const form = await request.formData()
    expect([...form.keys()]).toEqual(['files', 'files', 'material_kind'])
    expect(form.get('material_kind')).toBe('field_note')
    const uploaded = form.getAll('files') as File[]
    expect(uploaded.map(({ name, type }) => [name, type])).toEqual(files.map(({ name, type }) => [name, type]))
    expect(await Promise.all(uploaded.map((file) => file.text()))).toEqual(['乙访谈', '甲田野'])
    for (const read of reads) expect(read).not.toHaveBeenCalled()
  })

  it('keeps the whole old encoding when the second filename needs compatibility', async () => {
    openBrowserLikeRuntime()
    const safe = new File(['plain'], 'a.txt', { type: 'text/plain' })
    const special = new File(['special'], '乙"引号.txt', { type: 'text/plain' })
    const reads = [safe, special].map((file) => vi.spyOn(file, 'arrayBuffer'))
    const fetch = watchFetch(207, { batch_id: 'batch-1', items: [] })

    await uploadMaterialBatch('task-1', 'batch-1', [safe, special], 'other')

    expect(fetch).toHaveBeenCalledOnce()
    const request = fetch.mock.calls[0][0]
    expect(request.headers.get('Content-Type')).toContain('----qunxue-')
    const raw = await request.text()
    const safePosition = raw.indexOf('filename="a.txt"')
    const quotedPosition = raw.indexOf('filename="乙\\"引号.txt"')
    expect(safePosition).toBeGreaterThanOrEqual(0)
    expect(quotedPosition).toBeGreaterThan(safePosition)
    expect(raw).toContain('name="material_kind"')
    for (const read of reads) expect(read).toHaveBeenCalledOnce()
  })

  it('uses compatibility bytes if Request cannot encode the exposed FormData realm', async () => {
    openBrowserLikeRuntime()
    vi.stubGlobal('FormData', class SeparateRealmFormData {
      append() { /* The Request constructor does not recognize this realm. */ }
    })
    const source = new File(['plain'], '正常.txt', { type: 'text/plain' })
    const read = vi.spyOn(source, 'arrayBuffer')
    const fetch = watchFetch(207, { batch_id: 'batch-1', items: [] })

    await uploadMaterialBatch('task-1', 'batch-1', [source], 'other')

    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0][0].headers.get('Content-Type')).toContain('----qunxue-')
    expect(read).toHaveBeenCalledOnce()
  })

  it.each([401, 503])('keeps the HTTP %s message and never resubmits in a different format', async (status) => {
    openBrowserLikeRuntime()
    const source = new File(['plain'], '正常.txt', { type: 'text/plain' })
    const read = vi.spyOn(source, 'arrayBuffer')
    const fetch = watchFetch(status, { error: { message: '原始失败说明' } })

    await expect(uploadMaterialBatch('task-1', 'batch-1', [source], 'field_note')).rejects.toThrow('原始失败说明')

    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0][0].headers.get('Content-Type')).not.toContain('----qunxue-')
    expect(read).not.toHaveBeenCalled()
  })
})

describe('existing single material upload compatibility', () => {
  it.each([
    ['已入档原文.txt', false],
    ['仍保留"引号.txt', true],
  ])('keeps its existing encoding for %s', async (filename, compatibility) => {
    openBrowserLikeRuntime()
    const source = new File(['test'], filename, { type: 'text/plain' })
    const read = vi.spyOn(source, 'arrayBuffer')
    const fetch = watchFetch(201, {
      material_id: 'material-1', task_id: 'task-1', filename,
      media_type: 'text/plain', size_bytes: 4, status: 'processing',
      version: 1, parse_version: null, segment_count: 0,
      updated_at: '2026-08-29T00:00:00Z',
    })

    await expect(uploadResearchMaterial('task-1', source, 'field_note', undefined, 'same-request')).resolves.toMatchObject({
      materialId: 'material-1', filename,
    })

    expect(fetch).toHaveBeenCalledOnce()
    const request = fetch.mock.calls[0][0]
    expect(request.headers.get('Idempotency-Key')).toBe('same-request')
    expect(request.headers.get('Content-Type')?.includes('----qunxue-')).toBe(compatibility)
    expect(read).toHaveBeenCalledTimes(compatibility ? 1 : 0)
    if (compatibility) {
      const raw = await request.text()
      expect(raw).toContain('name="defer_processing"')
      expect(raw).toContain('name="material_kind"')
    } else {
      const form = await request.formData()
      expect(form.get('defer_processing')).toBe('true')
      expect(form.get('material_kind')).toBe('field_note')
      expect(form.get('file')).toMatchObject({ name: filename, type: 'text/plain' })
    }
  })
})

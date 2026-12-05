// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import { uploadCourseDocument } from './sharedKnowledgeApi'

const courseId = 'synthetic-course'
const fileName = '课程资料.md'
const filenameType = 'text/markdown'
const bytes = new Uint8Array([0x23, 0x20, 0xe8, 0xaf, 0xbe, 0x0a])
const response = {
  id: 'synthetic-document', filename: fileName, media_type: filenameType,
  size_bytes: bytes.byteLength, parse_id: 'synthetic-parse', status: 'ready',
  knowledge_status: 'queued', index_status: 'ready', warnings: ['原始提示'],
  created_at: '2026-01-01T00:00:00Z',
} as const

function compatibleWebApis() {
  // Node exposes a compatible File/FormData/Request realm; select the browser path.
  vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:5173' } })
}

function expectOnePost(status: number, payload: unknown) {
  const fetch = vi.fn(async (_request: Request) => Response.json(payload, { status }))
  vi.stubGlobal('fetch', fetch)
  return () => {
    expect(fetch).toHaveBeenCalledOnce()
    const request = fetch.mock.lastCall?.[0]
    if (!request) throw new Error('Missing course upload request')
    expect(request.method).toBe('POST')
    expect(new URL(request.url).pathname).toBe('/api/shared-knowledge-bases/synthetic-course/documents')
    expect(request.credentials).toBe('include')
    expect(request.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)
    expect(request.headers.get('Content-Type')).toMatch(/^multipart\/form-data; boundary=/)
    return request
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('course knowledge document multipart transport', () => {
  it('lets the SDK upload the original named file without pre-reading it', async () => {
    compatibleWebApis()
    const file = new File([bytes], fileName, { type: filenameType })
    const read = vi.spyOn(file, 'arrayBuffer')
    const getRequest = expectOnePost(201, response)

    await expect(uploadCourseDocument(courseId, file)).resolves.toMatchObject({
      id: response.id, filename: fileName, mediaType: filenameType, sizeBytes: bytes.byteLength,
      parseId: response.parse_id, status: 'ready', knowledgeStatus: 'queued', indexStatus: 'ready', warnings: ['原始提示'],
    })

    const request = getRequest()
    expect(request.headers.get('Content-Type')).not.toContain('----qunxue-')
    const form = await request.formData()
    expect([...form.keys()]).toEqual(['file'])
    const uploaded = form.get('file')
    if (!(uploaded instanceof File)) throw new Error('Missing parsed course file')
    expect([uploaded.name, uploaded.type]).toEqual([fileName, filenameType])
    expect(new Uint8Array(await uploaded.arrayBuffer())).toEqual(bytes)
    expect(read).not.toHaveBeenCalled()
  })

  it('returns the parser failure as the original 201 document without resubmitting', async () => {
    compatibleWebApis()
    const file = new File([bytes], fileName, { type: filenameType })
    const read = vi.spyOn(file, 'arrayBuffer')
    const getRequest = expectOnePost(201, { ...response, status: 'failed', error_message: '原始解析失败' })

    await expect(uploadCourseDocument(courseId, file)).resolves.toMatchObject({
      id: response.id, status: 'failed', errorMessage: '原始解析失败',
    })
    expect(getRequest().headers.get('Content-Type')).not.toContain('----qunxue-')
    expect(read).not.toHaveBeenCalled()
  })

  it.each([
    ['', 'filename=""'],
    ['课程"引号".md', 'filename="课程\\"引号\\".md"'],
  ])('keeps legacy filename encoding for %j', async (name, disposition) => {
    compatibleWebApis()
    const file = new File(['fixture body'], name, { type: filenameType })
    const read = vi.spyOn(file, 'arrayBuffer')
    const getRequest = expectOnePost(201, response)

    await uploadCourseDocument(courseId, file)

    const request = getRequest()
    expect(request.headers.get('Content-Type')).toContain('----qunxue-')
    expect(await request.text()).toContain(disposition)
    expect(read).toHaveBeenCalledOnce()
  })

  it('selects compatibility before submitting when FormData does not match Request', async () => {
    compatibleWebApis()
    vi.stubGlobal('FormData', class IncompatibleFormData { append() { /* Different DOM realm. */ } })
    const file = new File([bytes], fileName, { type: filenameType })
    const read = vi.spyOn(file, 'arrayBuffer')
    const getRequest = expectOnePost(201, response)

    await uploadCourseDocument(courseId, file)

    const request = getRequest()
    expect(request.headers.get('Content-Type')).toContain('----qunxue-')
    expect(await request.text()).toContain('filename="课程资料.md"')
    expect(read).toHaveBeenCalledOnce()
  })

  it.each([401, 403, 413, 417, 422, 503])('retains HTTP %i error feedback without retrying the upload', async (status) => {
    compatibleWebApis()
    const file = new File([bytes], fileName, { type: filenameType })
    const read = vi.spyOn(file, 'arrayBuffer')
    const getRequest = expectOnePost(status, { error: { message: '原始课程上传错误' } })

    await expect(uploadCourseDocument(courseId, file)).rejects.toThrow('原始课程上传错误')

    expect(getRequest().headers.get('Content-Type')).not.toContain('----qunxue-')
    expect(read).not.toHaveBeenCalled()
  })
})

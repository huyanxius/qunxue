import { afterEach, describe, expect, it, vi } from 'vitest'

import { listResearchMaterialPage, listResearchMaterialRows, listResearchMaterials } from './researchMaterialsApi'

const taskId = 'task-materials'
const path = '/api/research-tasks/task-materials/materials'
const cursor = 'v1.synthetic_A'
const readModes = [
  { label: 'ordinary list', read: (signal: AbortSignal) => listResearchMaterialRows(taskId, signal), query: '' },
  {
    label: 'keyset page',
    read: (signal: AbortSignal) => listResearchMaterialPage(taskId, cursor, signal),
    query: '?pagination=keyset-v1&cursor=v1.synthetic_A',
  },
]

const source = {
  material_id: 'material-1', task_id: taskId, filename: '访谈.txt', media_type: 'text/plain',
  size_bytes: 0, status: 'ready', version: 2, parse_version: 1, segment_count: 3,
  updated_at: '2026-11-29T12:00:00Z', error_code: null, ingestion_job_id: 'job-1',
  ingestion_status: 'ready', unavailable_reason: null, material_kind: 'interview_transcript',
  segments: [{ segment_id: 'segment-1', parse_id: 'parse-1', text: '正文仅供完整读取。' }],
}
const metadata = {
  materialId: 'material-1', taskId, filename: '访谈.txt', mediaType: 'text/plain',
  sizeBytes: 0, status: 'ready', version: 2, parseVersion: 1, segmentCount: 3,
  updatedAt: '2026-11-29T12:00:00Z', errorCode: null, ingestionJobId: 'job-1',
  ingestionStatus: 'ready', unavailableReason: null, materialKind: 'interview_transcript',
}
const legacy = {
  task_id: null, taskId, material_id: null, materialId: 'legacy-1', filename: null,
  originalFilename: '旧版观察.txt', mediaType: 'text/plain', size_bytes: 0, sizeBytes: 9,
  material_kind: null, materialKind: 'observation', status: 'ready', version: '2',
  parseVersion: 3, updatedAt: '2026-11-29T12:00:00Z', errorCode: ' ',
  ingestionStatus: 'not-a-status', unavailableReason: 'old-client',
  segments: [{ text: '旧版正文。' }],
}
const legacyMetadata = {
  ...metadata, materialId: 'legacy-1', filename: '旧版观察.txt', version: 1, parseVersion: 3,
  segmentCount: 1, ingestionJobId: null, unavailableReason: 'old-client', materialKind: 'observation_record',
}

function server(reply: (request: Request) => Response | Promise<Response>): Request[] {
  const requests: Request[] = []
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    requests.push(request)
    return reply(request)
  })
  return requests
}

function expectSingleRead(requests: Request[], query: string) {
  expect(requests).toHaveLength(1)
  const [request] = requests
  const url = new URL(request.url)
  expect([request.method, request.credentials, url.pathname, url.search, request.body]).toEqual([
    'GET', 'include', path, query, null,
  ])
}

afterEach(() => vi.unstubAllGlobals())

describe.each(readModes)('$label wire-to-metadata mapping', ({ read, query }) => {
  it('prefers canonical data, retaining nullish legacy aliases without caching source text', async () => {
    const requests = server(() => Response.json({
      task_id: null, taskId, items: [
        { ...source, materialKind: 'paper' },
        legacy,
        { ...source, material_kind: 'unsupported', materialKind: 'paper', size_bytes: '7', sizeBytes: 7 },
      ],
    }))
    const result = await read(new AbortController().signal)
    expect(result.taskId).toBe(taskId)
    expect(result.items).toStrictEqual([metadata, legacyMetadata, { ...metadata, materialKind: null }])
    expect(result.items.every((item) => !Object.hasOwn(item, 'segments'))).toBe(true)
    expectSingleRead(requests, query)
  })

  it('accepts a bare list from an older server without changing task scoping', async () => {
    const requests = server(() => Response.json([legacy]))
    const result = await read(new AbortController().signal)
    expect(result).toMatchObject({ taskId, items: [legacyMetadata] })
    expectSingleRead(requests, query)
  })

  it('treats a malformed items member as empty and a null JSON document as failure', async () => {
    const requests = server(() => requests.length === 1
      ? Response.json({ task_id: 24, items: {} })
      : Response.json(null))
    await expect(read(new AbortController().signal)).resolves.toMatchObject({ taskId, items: [] })
    await expect(read(new AbortController().signal)).rejects.toMatchObject({
      status: 200, message: '研究材料暂时无法加载。',
    })
    expect(requests).toHaveLength(2)
  })

  it.each([404, 503])('keeps HTTP %s and existing server error text', async (status) => {
    const requests = server(() => Response.json({ error: { message: '列表读取失败。' } }, { status }))
    await expect(read(new AbortController().signal)).rejects.toMatchObject({
      name: 'ResearchMaterialsApiError', status, message: '列表读取失败。',
    })
    expectSingleRead(requests, query)
  })

  it('passes cancellation to the read without rewrapping AbortError', async () => {
    const controller = new AbortController()
    const requests = server((request) => new Promise<Response>((_, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
    }))
    const result = expect(read(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expectSingleRead(requests, query))
    controller.abort()
    await result
    expect(requests[0].signal.aborted).toBe(true)
  })
})

it.each([
  [cursor, { kind: 'next', value: cursor }],
  ['end', { kind: 'end' }],
  ['v2.unsupported', { kind: 'unsupported' }],
  [undefined, { kind: 'unsupported' }],
])('interprets pagination header %s without inventing a next cursor', async (header, expected) => {
  const requests = server(() => Response.json({ task_id: taskId, items: [source] }, {
    headers: header ? { 'X-Qunxue-Materials-Cursor': header } : {},
  }))
  await expect(listResearchMaterialPage(taskId, null, new AbortController().signal))
    .resolves.toStrictEqual({ taskId, items: [metadata], cursor: expected })
  expectSingleRead(requests, '?pagination=keyset-v1')
})

it.each([
  { task_id: 'unexpected-task', items: [source] },
  { task_id: taskId, items: [{ ...source, task_id: 'unexpected-task' }] },
  { task_id: taskId, items: [null] },
])('rejects a page outside the requested task', async (body) => {
  const requests = server(() => Response.json(body))
  await expect(listResearchMaterialPage(taskId, null, new AbortController().signal))
    .rejects.toMatchObject({ status: 200, message: '研究材料不属于当前研究。' })
  expectSingleRead(requests, '?pagination=keyset-v1')
})

it('leaves the full legacy list with its original text, unlike the metadata window', async () => {
  const requests = server(() => Response.json({ task_id: taskId, items: [source, legacy, null] }))
  const result = await listResearchMaterials(taskId)
  expect(result.items[0]).toMatchObject({
    ...metadata, segments: [{ segmentId: 'segment-1', parseId: 'parse-1', text: '正文仅供完整读取。' }],
  })
  expect(result.items[1]).toMatchObject({ ...legacyMetadata, segments: [{ text: '旧版正文。' }] })
  expect(result.items[2]).toMatchObject({ materialId: '', taskId: '', materialKind: null, segments: undefined })
  expectSingleRead(requests, '')
})

// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import { getResearchMaterial, getResearchMaterialSegment } from './researchMaterialsApi'
import {
  createCorrectedTranscriptVersion, getTranscriptionWorkspace,
  importTranscript, startAutomaticTranscription,
} from './transcriptionApi'

afterEach(() => vi.unstubAllGlobals())

function server(...responses: unknown[]) {
  const requests: Request[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    requests.push(request)
    return Response.json(responses.shift())
  })
  return requests
}

const coordinates = {
  page: 3, headingPath: ['第一章', '邻里关系'], paragraph: 2, blockIndex: 0,
  lineStart: 1, lineEnd: 3, charStart: 0, charEnd: 4, timeStartMs: 0, timeEndMs: 3_800, speaker: '访谈员',
}
const cue = {
  segment_id: 'cue-1', ordinal: 0, start_ms: 1_250, end_ms: 3_800, speaker: '访谈员', text: '照护安排',
}
const version = {
  version_id: 'v-2', version: 2, material_id: 'm', source: 'manual_correction', provider: null,
  created_from_version_id: 'v-1', is_current: true, created_at: '2026-09-01T00:00:00Z', segments: [cue],
}

describe('source coordinates at the materials SDK boundary', () => {
  it('keeps the same historical parse and positions for detail and direct segment reads', async () => {
    const segment = {
      segment_id: 's', parse_id: 'p', material_id: 'm', ordinal: 0, kind: 'paragraph', text: '照护安排',
      locator: {
        page: 3, section_path: coordinates.headingPath, paragraph: 2, block_index: 0, char_start: 0,
        char_end: 4, line_start: 1, line_end: 3, time_start_ms: 0, time_end_ms: 3_800, speaker: '访谈员',
      },
    }
    const requests = server({ material_id: 'm', segments: [segment] }, segment)
    const detail = await getResearchMaterial('t', 'm', undefined, 'p')
    const selected = await getResearchMaterialSegment('t', 'm', 's', undefined, 'p')
    expect(detail.segments).toEqual([selected])
    expect(selected).toEqual({
      materialId: 'm', segmentId: 's', parseId: 'p', ordinal: 0,
      kind: 'paragraph', text: '照护安排', locator: coordinates,
    })
    expect(requests.map((r) => new URL(r.url).search)).toEqual(['?parse_id=p', '?parse_id=p'])
  })

  it('decodes prior locator spellings without inventing positions for invalid fields', async () => {
    server({ materialId: 'm', segments: [
      { segmentId: 's', parseId: 'p', excerpt: '旧版', locator: { ...coordinates, block_id: 'legacy' } },
      { locator: { heading_path: ['有效', false], page: '3', char_start: false, time_start_ms: '0' } },
    ] })
    const { segments } = await getResearchMaterial('t', 'm')
    expect(segments?.[0]).toMatchObject({
      materialId: 'm', segmentId: 's', parseId: 'p', text: '旧版', locator: { ...coordinates, blockId: 'legacy' },
    })
    expect(segments?.[1].locator).toMatchObject({ page: null, headingPath: ['有效'], charStart: null })
    expect(segments?.[1].locator).not.toHaveProperty('timeStartMs')
  })

  it('retains cue identity and timing through import, automatic and corrected receipts', async () => {
    const imported = { ...version, version_id: 'v-1', source: 'imported', version: 1, created_from_version_id: null }
    const requests = server(
      { material_id: 'm', status: 'ready', current_version: version, versions: [imported, version] },
      imported, { ...version, source: 'automatic' }, version,
    )
    const workspace = await getTranscriptionWorkspace('t', 'm')
    const importedFile = await importTranscript('t', 'm', new File(['照护安排'], '访谈.txt', { type: 'text/plain' }))
    const automatic = await startAutomaticTranscription('t', 'm')
    const corrected = await createCorrectedTranscriptVersion('t', 'm', 'v-1', importedFile.segments)
    expect(workspace.versions).toEqual([importedFile, corrected])
    expect(workspace.currentVersion).toEqual(corrected)
    expect(corrected).toMatchObject({ source: 'manual_correction', versionId: 'v-2', createdFromVersionId: 'v-1' })
    expect(automatic.source).toBe('automatic')
    for (const item of [importedFile, automatic, corrected]) {
      expect(item.segments).toEqual([{
        segmentId: 'cue-1', ordinal: 0, speaker: '访谈员', startMs: 1_250, endMs: 3_800, text: '照护安排',
      }])
    }
    const path = '/api/research-tasks/t/materials/m/transcription'
    expect(requests.map((r) => [r.method, new URL(r.url).pathname])).toEqual([
      ['GET', path], ['POST', path + '/imports'], ['POST', path + '/runs'], ['POST', path + '/versions'],
    ])
    const keys = requests.slice(1).map((r) => r.headers.get('Idempotency-Key'))
    expect(keys.every(Boolean)).toBe(true)
    expect(new Set(keys).size).toBe(3)
    const file = (await requests[1].formData()).get('file') as File
    expect(await file.text()).toBe('照护安排')
    expect(await requests[3].json()).toEqual({ base_version_id: 'v-1', segments: [cue] })
  })

  it('accepts legacy timecodes, keeps zero, and does not coerce invalid cues to zero', async () => {
    server({
      materialId: 'm', status: 'unknown', automaticAvailable: true, automaticProvider: 'old', errorCode: 'notice',
      currentVersion: {
        versionId: 'v-2', materialId: 'm', createdFromVersionId: 'v-1', isCurrent: true,
        createdAt: version.created_at, segments: [
          { segmentId: 'old', startMs: 0, endMs: 800, text: '开场' },
          { segmentId: 'invalid', startMs: '800', endMs: false },
        ],
      },
    })
    const workspace = await getTranscriptionWorkspace('t', 'm')
    expect(workspace).toMatchObject({
      materialId: 'm', status: 'unavailable', automaticAvailable: true, automaticProvider: 'old', errorCode: 'notice',
      currentVersion: {
        versionId: 'v-2', materialId: 'm', createdFromVersionId: 'v-1', isCurrent: true,
        createdAt: version.created_at, segments: [
          { segmentId: 'old', startMs: 0, endMs: 800, text: '开场' },
          { segmentId: 'invalid', startMs: null, endMs: null },
        ],
      },
    })
  })
})

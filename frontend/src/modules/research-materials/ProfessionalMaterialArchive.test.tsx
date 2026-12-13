import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as archiveApi from './professionalMaterialsApi'
import { ProfessionalMaterialArchivePanel } from './ProfessionalMaterialArchive'
import { profileUpdateFrom, type ProfessionalMaterialArchive, type ProfessionalMaterialProfile } from './professionalMaterialsModel'
import type { ResearchMaterial } from './researchMaterialsModel'

vi.mock('./professionalMaterialsApi', async (importOriginal) => ({
  ...await importOriginal<typeof archiveApi>(),
  createLiteratureEntry: vi.fn(),
  createMaterialBatch: vi.fn(),
  createMaterialCollection: vi.fn(),
  createMaterialRelation: vi.fn(),
  createResearchCase: vi.fn(),
  exportLiteratureEntries: vi.fn(),
  getProfessionalMaterialArchive: vi.fn(),
  importLiteratureEntries: vi.fn(),
  resolveDoiMetadata: vi.fn(),
  updateProfessionalMaterialProfile: vi.fn(),
  uploadMaterialBatch: vi.fn(),
}))

afterEach(cleanup)

const selectedMaterial: ResearchMaterial = {
  materialId: 'material-1', taskId: 'task-1', filename: '家庭 A 访谈.txt',
  mediaType: 'text/plain', sizeBytes: 120, status: 'ready', version: 1,
  parseVersion: 1, segmentCount: 2, updatedAt: '2026-08-31T00:00:00Z',
  errorCode: null, materialKind: 'interview_transcript',
}

const archive = {
  task_id: 'task-1',
  profiles: [{
    material_id: 'material-1', research_role: 'empirical_material' as const,
    specific_type: 'interview_transcript', stage: 'collection' as const,
    batch_id: null, tags: ['照护'], collection_ids: [],
    sensitivity: 'sensitive' as const, consent_scope: 'project_only' as const,
    deidentification_status: 'pending' as const,
    model_processing_scope: 'external_allowed' as const,
    allows_manual_reading: true, allows_external_model_processing: true,
    updated_at: '2026-08-31T00:00:00Z',
  }],
  batches: [], collections: [], literature: [], cases: [], relations: [],
  duplicate_hints: [],
  inventory: {
    catalog_pending_material_ids: [], parse_failed_material_ids: [],
    suspected_duplicate_literature_ids: [],
    pending_deidentification_material_ids: ['material-1'],
    restricted_material_ids: ['material-1'],
  },
}

describe('professional material archive panel', () => {
  beforeEach(() => {
    vi.mocked(archiveApi.getProfessionalMaterialArchive).mockResolvedValue(archive)
    vi.mocked(archiveApi.updateProfessionalMaterialProfile).mockResolvedValue({
      ...archive.profiles[0], deidentification_status: 'complete',
      model_processing_scope: 'external_allowed',
      allows_external_model_processing: true,
    })
  })

  it('makes restrictions visible without blocking manual reading and saves explicit policy', async () => {
    render(<ProfessionalMaterialArchivePanel
      taskId="task-1"
      selectedMaterial={selectedMaterial}
      materials={[selectedMaterial]}
      onMaterialsChanged={vi.fn()}
    />)

    expect(await screen.findByText('当前材料仍可人工阅读。')).toBeInTheDocument()
    expect(screen.getByText('限制模型处理').nextSibling).toHaveTextContent('1')

    fireEvent.change(screen.getByLabelText('去标识化'), { target: { value: 'complete' } })
    fireEvent.change(screen.getByLabelText('模型处理'), { target: { value: 'external_allowed' } })
    fireEvent.click(screen.getByRole('button', { name: '保存材料档案' }))

    await waitFor(() => expect(archiveApi.updateProfessionalMaterialProfile).toHaveBeenCalledWith(
      'task-1',
      'material-1',
      expect.objectContaining({
        deidentification_status: 'complete',
        model_processing_scope: 'external_allowed',
      }),
    ))
    expect(await screen.findByText('材料档案已保存。')).toBeInTheDocument()
  })
})

function gate<T>() {
  let release!: (result: T) => void
  let reject!: (reason: Error) => void
  const wait = new Promise<T>((resolve, fail) => { release = resolve; reject = fail })
  return { wait, release, reject }
}

const save = () => fireEvent.click(screen.getByRole('button', { name: '保存材料档案' }))
const edit = (name: string | RegExp, value: string) => {
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
}
const view = (material = selectedMaterial) => (
  <ProfessionalMaterialArchivePanel
    taskId={material.taskId}
    selectedMaterial={material}
    materials={[material]}
    onMaterialsChanged={vi.fn()}
  />
)

describe('archive form and archive query have separate owners', () => {
  const original = archive.profiles[0]
  const first = { ...original, specific_type: '首版', consent_scope: 'withdrawn' as const }
  const entry = {
    title: '参考条目', item_type: 'article-journal', csl_data: {}, doi: '10.0/offline',
    literature_id: 'ref-1', attachment_material_ids: [], collection_ids: [], created_at: '2026-09-01',
  }
  const changed = vi.mocked(archiveApi.updateProfessionalMaterialProfile)
  const read = vi.mocked(archiveApi.getProfessionalMaterialArchive)
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(archiveApi.resolveDoiMetadata).mockResolvedValue({ ...entry, source: 'offline', verified_at: entry.created_at })
    vi.mocked(archiveApi.createLiteratureEntry).mockResolvedValue(entry)
    read.mockResolvedValue(archive)
    changed.mockResolvedValue(first)
  })

  it.each(['patch', 'refetch'])('keeps only newer field edits during the %s and saves again only on request', async (phase) => {
    const request = gate<ProfessionalMaterialProfile>()
    const reload = gate<ProfessionalMaterialArchive>()
    read.mockResolvedValueOnce(archive).mockReturnValueOnce(reload.wait)
    changed.mockReturnValueOnce(request.wait)
    render(view())
    await screen.findByLabelText('专业类型')
    edit('专业类型', '首版')
    edit('同意范围', 'withdrawn')
    save()
    expect(changed).toHaveBeenCalledWith('task-1', 'material-1', profileUpdateFrom(first))
    if (phase === 'refetch') await act(async () => request.release(first))
    edit('专业类型', '后补原文')
    edit(/标签/, '照护，回访')
    // Deliberately revert a field to its pre-submit value while the server is saving a different one.
    edit('同意范围', 'project_only')
    if (phase === 'patch') await act(async () => request.release(first))
    const persisted = { ...first, sensitivity: 'highly_sensitive' as const }
    await act(async () => reload.release({ ...archive, profiles: [persisted] }))
    expect(screen.getByLabelText('专业类型')).toHaveValue('后补原文')
    expect(screen.getByLabelText(/标签/)).toHaveValue('照护，回访')
    expect(screen.getByLabelText('同意范围')).toHaveValue('project_only')
    expect(screen.getByLabelText('敏感性')).toHaveValue('highly_sensitive')
    expect(screen.queryByText('材料档案已保存。')).not.toBeInTheDocument()
    expect(changed).toHaveBeenCalledTimes(1)

    const second = { ...persisted, specific_type: '补充校订', tags: ['照护', '回访'], consent_scope: 'project_only' as const }
    edit('专业类型', '补充校订')
    changed.mockResolvedValueOnce(second)
    read.mockResolvedValueOnce({ ...archive, profiles: [second] })
    save()
    await screen.findByText('材料档案已保存。')
    expect(changed).toHaveBeenNthCalledWith(2, 'task-1', 'material-1', profileUpdateFrom(second))
    expect(read).toHaveBeenCalledTimes(3)
    edit('专业类型', '第三版')
    expect(screen.queryByText('材料档案已保存。')).not.toBeInTheDocument()
  })

  it('keeps edited fields but adopts a revoked consent scope and new references after a DOI import', async () => {
    read.mockResolvedValueOnce(archive).mockResolvedValue({ ...archive, profiles: [first], literature: [entry] })
    render(view())
    await screen.findByLabelText('专业类型')
    edit('专业类型', '保留这次编辑')
    edit('DOI', entry.doi)
    fireEvent.click(screen.getByRole('button', { name: '核对 DOI' }))
    await screen.findByText('DOI 元数据已核对并加入文献条目。')
    expect(screen.getByLabelText('专业类型')).toHaveValue('保留这次编辑')
    expect(screen.getByLabelText('同意范围')).toHaveValue('withdrawn')
    expect(changed).not.toHaveBeenCalled()
    save()
    await screen.findByText('材料档案已保存。')
    expect(changed).toHaveBeenCalledWith(
      'task-1', 'material-1', { ...profileUpdateFrom(first), specific_type: '保留这次编辑' },
    )
  })

  it.each(['patch', 'refetch'])('does not confirm a failed %s or discard what was typed', async (phase) => {
    const error = new Error('无法确认档案')
    if (phase === 'patch') changed.mockRejectedValueOnce(error)
    else read.mockResolvedValueOnce(archive).mockRejectedValueOnce(error)
    render(view())
    await screen.findByLabelText('专业类型')
    edit('专业类型', '请求失败也保留')
    save()
    await screen.findByText(error.message)
    expect(screen.getByLabelText('专业类型')).toHaveValue('请求失败也保留')
    expect(screen.queryByText('材料档案已保存。')).not.toBeInTheDocument()
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it.each(['late success', 'late failure'])('keeps the newer archive when a superseded read ends with %s', async (outcome) => {
    const stale = gate<ProfessionalMaterialArchive>()
    const latest = { ...first, allows_manual_reading: false, allows_external_model_processing: false }
    read.mockResolvedValueOnce(archive).mockReturnValueOnce(stale.wait)
      .mockResolvedValueOnce({ ...archive, profiles: [latest], literature: [entry] })
    render(view())
    await screen.findByLabelText('专业类型')
    edit('专业类型', '首版')
    save()
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    const oldSignal = read.mock.calls[1][1]
    edit('专业类型', '继续校订')
    edit('DOI', entry.doi)
    fireEvent.click(screen.getByRole('button', { name: '核对 DOI' }))
    await screen.findByText('DOI 元数据已核对并加入文献条目。')
    expect(oldSignal?.aborted).toBe(true)

    await act(async () => {
      if (outcome === 'late failure') stale.reject(new Error('过期的读取失败'))
      else stale.release(archive)
    })
    expect(screen.getByLabelText('专业类型')).toHaveValue('继续校订')
    expect(screen.getByLabelText('同意范围')).toHaveValue('withdrawn')
    expect(screen.queryByText('过期的读取失败')).not.toBeInTheDocument()
    expect(screen.getByText('DOI 元数据已核对并加入文献条目。')).toBeInTheDocument()
    expect(changed).toHaveBeenCalledTimes(1)
  })


  it.each(['material', 'task'])('does not show a late success or change the fields of a new %s', async (scope) => {
    const gateA = gate<ProfessionalMaterialProfile>()
    const next = scope === 'task' ? { ...selectedMaterial, taskId: 'other' } : { ...selectedMaterial, materialId: 'other' }
    const nextArchive = {
      ...archive, task_id: next.taskId, profiles: [{ ...original, material_id: next.materialId, specific_type: '当前材料' }],
    }
    changed.mockReturnValueOnce(gateA.wait)
    read.mockResolvedValueOnce(archive).mockResolvedValue(nextArchive)
    const host = render(view())
    await screen.findByLabelText('专业类型')
    edit('专业类型', '首版')
    save()
    host.rerender(view(next))
    await screen.findByDisplayValue('当前材料')
    edit('专业类型', '当前材料的草稿')
    await act(async () => gateA.release(first))
    expect(screen.getByLabelText('专业类型')).toHaveValue('当前材料的草稿')
    expect(screen.queryByText('材料档案已保存。')).not.toBeInTheDocument()
    expect(read).toHaveBeenCalledTimes(2)
  })
})

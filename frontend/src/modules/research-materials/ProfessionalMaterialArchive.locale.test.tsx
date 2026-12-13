import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { ProfessionalMaterialArchivePanel } from './ProfessionalMaterialArchive'
import { formatArchiveNotice, getProfessionalArchiveCopy } from './professionalArchiveCopy'
import {
  CONSENT_SCOPES,
  DEIDENTIFICATION_STATUSES,
  MODEL_PROCESSING_SCOPES,
  RESEARCH_ROLES,
  RESEARCH_STAGES,
  SENSITIVITY_LEVELS,
  type ProfessionalMaterialArchive,
  type ProfessionalMaterialProfile,
  type ProfessionalMaterialProfileUpdate,
} from './professionalMaterialsModel'
import type { ResearchMaterial } from './researchMaterialsModel'

const material: ResearchMaterial = {
  materialId: 'material-1', taskId: 'task-1', filename: '社区访谈 A.txt',
  mediaType: 'text/plain', sizeBytes: 120, status: 'ready', version: 1,
  parseVersion: 1, segmentCount: 2, updatedAt: '2026-08-31T00:00:00Z',
  errorCode: null, materialKind: 'interview_transcript',
}

const withdrawn: ProfessionalMaterialProfile = {
  material_id: material.materialId, research_role: 'empirical_material',
  specific_type: '田野访谈', stage: 'collection', batch_id: null, tags: ['照护'],
  collection_ids: [], sensitivity: 'sensitive', consent_scope: 'withdrawn',
  deidentification_status: 'pending', model_processing_scope: 'manual_only',
  allows_manual_reading: false, allows_external_model_processing: false,
  updated_at: material.updatedAt,
}

function archive(profile: ProfessionalMaterialProfile): ProfessionalMaterialArchive {
  return {
    task_id: material.taskId, profiles: [profile],
    batches: [], collections: [], literature: [], cases: [], relations: [],
    duplicate_hints: [{ literature_id: 'A', candidate_id: 'B', reasons: ['同名作品', 'source note'] }],
    inventory: {
      catalog_pending_material_ids: [], parse_failed_material_ids: [],
      suspected_duplicate_literature_ids: ['B'],
      pending_deidentification_material_ids: profile.deidentification_status === 'pending' ? [material.materialId] : [],
      restricted_material_ids: profile.allows_external_model_processing ? [] : [material.materialId],
    },
  }
}

function panel(locale: AppLocale) {
  return (
    <AppLocaleContext.Provider value={{
      locale, setLocale: vi.fn(), text: (zh, en) => locale === 'zh-CN' ? zh : en,
    }}>
      <ProfessionalMaterialArchivePanel
        taskId={material.taskId}
        selectedMaterial={material}
        materials={[material]}
        onMaterialsChanged={vi.fn()}
      />
    </AppLocaleContext.Provider>
  )
}

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function holdResponse() {
  let release!: (value: Response) => void
  const pending = new Promise<Response>((resolve) => { release = resolve })
  return { pending, release }
}

function stubTransport(...replies: Array<Response | Promise<Response>>) {
  const requests: Request[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(input instanceof Request ? input : new Request(String(input), init))
    return replies.shift() ?? response({}, 500)
  }))
  return requests
}

function copyShape(value: unknown): unknown {
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyShape(item)]))
  }
  if (typeof value === 'string') expect(value.trim()).not.toBe('')
  else expect(typeof value).toBe('function')
  return typeof value
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('archive copy and persisted processing scope', () => {
  it('covers every policy option and keeps plural notices as data until render', () => {
    const zh = getProfessionalArchiveCopy('zh-CN')
    const en = getProfessionalArchiveCopy('en-US')
    expect(copyShape(en)).toEqual(copyShape(zh))
    const choices = [
      ...RESEARCH_ROLES, ...RESEARCH_STAGES, ...SENSITIVITY_LEVELS,
      ...CONSENT_SCOPES, ...DEIDENTIFICATION_STATUSES, ...MODEL_PROCESSING_SCOPES,
    ]
    expect(Object.keys(en.choices).sort()).toEqual(choices.sort())
    for (const choice of choices) expect(en.choices[choice]).not.toBe(zh.choices[choice])
    expect(formatArchiveNotice({ total: 2, failed: 1 }, zh.notices)).toBe('1 份已加入，1 份需要处理。')
    expect(formatArchiveNotice({ total: 2, failed: 1 }, en.notices)).toBe('1 added; 1 to review.')
    expect(formatArchiveNotice({ total: 1, failed: 0 }, en.notices)).toBe('1 file added to the batch.')
    expect(formatArchiveNotice({ imported: 1 }, en.notices)).toMatch(/^Imported 1 reference\./)
    expect(formatArchiveNotice({ imported: 0 }, en.notices)).toMatch(/^Imported 0 references\./)
  })

  it('does not promote a local-model draft to granted access before the saved archive returns', async () => {
    const patch = holdResponse()
    const refresh = holdResponse()
    const requests = stubTransport(response(archive(withdrawn)), patch.pending, refresh.pending)
    const view = render(panel('zh-CN'))
    expect(await screen.findByText('当前材料不允许人工阅读。')).toBeInTheDocument()
    expect(screen.queryByText('当前材料仍可人工阅读。')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('专业类型'), { target: { value: '新的访谈 A' } })
    fireEvent.change(screen.getByLabelText('同意范围'), { target: { value: 'project_only' } })
    fireEvent.change(screen.getByLabelText('去标识化'), { target: { value: 'complete' } })
    const processing = screen.getByLabelText('模型处理')
    fireEvent.change(processing, { target: { value: 'local_only' } })
    processing.focus()
    view.rerender(panel('en-US'))
    expect(screen.getByLabelText('Model processing')).toBe(processing)
    expect(processing).toHaveFocus()
    expect(processing).toHaveValue('local_only')
    expect(screen.getByLabelText('Specific type')).toHaveValue('新的访谈 A')
    expect(screen.getByLabelText('Consent scope')).toHaveValue('project_only')
    expect(screen.getByLabelText('De-identification')).toHaveValue('complete')
    expect(screen.getByText(material.filename)).toBeInTheDocument()
    expect(screen.getByText('Possible duplicate: 同名作品, source note')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Manual reading is not permitted.')
    expect(screen.getByRole('status')).toHaveTextContent('De-identification is pending.')
    expect(requests).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Save material profile' }))
    await waitFor(() => expect(requests).toHaveLength(2))
    const body = {
      research_role: 'empirical_material', specific_type: '新的访谈 A', stage: 'collection',
      batch_id: null, tags: ['照护'], collection_ids: [], sensitivity: 'sensitive',
      consent_scope: 'project_only', deidentification_status: 'complete', model_processing_scope: 'local_only',
    } satisfies ProfessionalMaterialProfileUpdate
    expect(await requests[1].json()).toEqual(body)
    expect(requests[1].headers.get('Idempotency-Key')).toEqual(expect.any(String))
    view.rerender(panel('zh-CN'))
    expect(screen.getByRole('button', { name: '正在保存' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('当前材料不允许人工阅读。')
    const saved = {
      ...withdrawn, ...body, allows_manual_reading: true,
    }
    await act(async () => { patch.release(response(saved)) })
    await waitFor(() => expect(requests).toHaveLength(3))
    view.rerender(panel('en-US'))
    expect(screen.getByRole('button', { name: 'Saving' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Manual reading is not permitted.')
    await act(async () => { refresh.release(response(archive(saved))) })
    expect(await screen.findByText('Material profile saved.')).toBeInTheDocument()
    expect(screen.getByText('This material can still be read manually.')).toBeInTheDocument()
    expect(screen.getByText('External model processing is restricted.')).toBeInTheDocument()
    expect(screen.getAllByRole('status')[0]).not.toHaveTextContent(/pending\.|Agent|retrieval|search|not permitted/i)
    view.rerender(panel('zh-CN'))
    expect(screen.getByText('材料档案已保存。')).toBeInTheDocument()
    expect(screen.getByText('外部模型处理受限。')).toBeInTheDocument()
    expect(screen.queryByText(/检索|人工阅读受限/)).not.toBeInTheDocument()
    const path = '/api/research-tasks/task-1/material-archive'
    expect(requests.map((r) => [r.method, new URL(r.url).pathname])).toEqual([
      ['GET', path], ['PATCH', path + '/materials/material-1'], ['GET', path],
    ])
  })

  it('distinguishes manual reading from pending de-identification and external processing', async () => {
    const requests = stubTransport(response(archive({
      ...withdrawn, consent_scope: 'project_only', model_processing_scope: 'external_allowed',
      allows_manual_reading: true, allows_external_model_processing: false,
    })))
    const view = render(panel('zh-CN'))
    await screen.findByText('当前材料仍可人工阅读。')
    const notice = screen.getByRole('status')
    expect(notice).toHaveTextContent('当前材料仍可人工阅读。')
    expect(notice).toHaveTextContent('去标识化尚未完成。')
    expect(notice).toHaveTextContent('外部模型处理受限。')
    expect(notice).not.toHaveTextContent('检索')
    view.rerender(panel('en-US'))
    expect(notice).toHaveTextContent('This material can still be read manually.')
    expect(notice).toHaveTextContent('De-identification is pending.')
    expect(notice).not.toHaveTextContent(/Agent|retrieval|search/i)
    expect(requests).toHaveLength(1)
  })

  it('does not infer manual reading permission when the server omits that flag', async () => {
    stubTransport(response({
      ...archive(withdrawn), profiles: [{ ...withdrawn, allows_manual_reading: undefined }],
    }))
    render(panel('en-US'))
    await screen.findByLabelText('Consent scope')
    expect(screen.getByRole('status')).toHaveTextContent('External model processing is restricted.')
    expect(screen.getByRole('status')).not.toHaveTextContent(/manually|manual reading/i)
  })

  it('does not warn about the selected file based on another file’s inventory entry', async () => {
    const data = archive({
      ...withdrawn, consent_scope: 'project_only', model_processing_scope: 'external_allowed',
      deidentification_status: 'complete', allows_manual_reading: true, allows_external_model_processing: true,
    })
    data.inventory.restricted_material_ids = ['material-2']
    data.inventory.pending_deidentification_material_ids = ['material-2']
    stubTransport(response(data))
    render(panel('en-US'))
    expect(await screen.findByLabelText('Model processing')).toHaveValue('external_allowed')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('switches the loading and unavailable messages without issuing a new read', async () => {
    const load = holdResponse()
    const requests = stubTransport(load.pending)
    const view = render(panel('zh-CN'))
    expect(screen.getByRole('status')).toHaveTextContent('正在清点研究档案')
    view.rerender(panel('en-US'))
    expect(screen.getByRole('status')).toHaveTextContent('Loading the research archive')
    await act(async () => { load.release(response({}, 503)) })
    expect(await screen.findByRole('alert')).toHaveTextContent('The research archive could not be loaded.')
    view.rerender(panel('zh-CN'))
    expect(screen.getByRole('alert')).toHaveTextContent('研究档案暂时无法加载。')
    expect(requests).toHaveLength(1)
  })

  it('only translates application failures, even when the server returns the same exact text', async () => {
    const detail = '批次暂时无法创建。'
    const requests = stubTransport(response(archive(withdrawn)), response({ error: { message: detail } }, 409), response({}, 503))
    const view = render(panel('en-US'))
    const batch = await screen.findByLabelText('New batch name')
    fireEvent.change(batch, { target: { value: '田野调查 B' } })
    fireEvent.change(screen.getByLabelText('Reference format'), { target: { value: 'ris' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create batch' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(detail)
    fireEvent.click(screen.getByRole('button', { name: 'Create batch' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The batch could not be created.')
    view.rerender(panel('zh-CN'))
    expect(screen.getByRole('alert')).toHaveTextContent(detail)
    expect(screen.getByLabelText('新批次名称')).toHaveValue('田野调查 B')
    expect(screen.getByLabelText('文献交换格式')).toHaveValue('ris')
    view.rerender(panel('en-US'))
    expect(screen.getByRole('alert')).toHaveTextContent('The batch could not be created.')
    expect(requests.map((r) => r.method)).toEqual(['GET', 'POST', 'POST'])
  })
})

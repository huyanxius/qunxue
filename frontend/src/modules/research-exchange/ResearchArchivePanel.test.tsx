import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { ResearchArchivePanel } from './ResearchArchivePanel'

const api = vi.hoisted(() => ({
  exportArchive: vi.fn(),
  listAudit: vi.fn(),
  preview: vi.fn(),
}))

vi.mock('./researchExchangeApi', () => ({
  exportResearchArchive: api.exportArchive,
  listResearchAuditEvents: api.listAudit,
  previewQdpxImport: api.preview,
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('ResearchArchivePanel', () => {
  it('shows explicit exchange evidence and previews without restoring', async () => {
    api.listAudit.mockResolvedValue([{
      event_id: 'event-1',
      event_type: 'project.exported',
      object_type: 'research_task',
      object_id: 'task-1',
      object_version: '3',
      actor_type: 'user',
      actor_id: 'user-1',
      payload: { loss_count: 4 },
      occurred_at: '2026-09-01T02:00:00Z',
    }])
    api.exportArchive.mockResolvedValue({
      blob: new Blob(['archive']),
      filename: 'field-study.zip',
      exchangeId: 'exchange-1',
      sha256: 'a'.repeat(64),
      lossCount: 4,
      blockingLossCount: 1,
    })
    api.preview.mockResolvedValue({
      exchange_id: 'exchange-2',
      valid: true,
      validation_scope: 'official-xsd',
      specification_version: '1.0',
      project: {
        name: '外部田野项目',
        origin: 'QualCoder',
        source_count: 2,
        code_count: 3,
        memo_count: 1,
        case_count: 1,
      },
      restored: false,
    })
    const createObjectURL = vi.fn(() => 'blob:archive')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })

    render(<ResearchArchivePanel taskId="task-1" />)

    expect(await screen.findByText('project.exported')).toBeVisible()
    expect(screen.getByRole('heading', { name: '研究归档' })).toBeVisible()
    const exportButton = screen.getByRole('button', { name: '导出研究归档' })
    expect(exportButton).toHaveClass('qx-button', 'qx-button--primary')
    fireEvent.click(exportButton)
    expect(await screen.findByText(/4 项交换损失/)).toBeVisible()
    expect(screen.getByText(/4 项交换损失/).closest('.research-exchange__notice')).toHaveClass('qx-notice-surface')
    expect(api.exportArchive).toHaveBeenCalledWith('task-1')

    const file = new File(['qdpx'], 'external.qdpx', { type: 'application/vnd.qdpx' })
    fireEvent.change(screen.getByLabelText('选择 QDPX 文件'), { target: { files: [file] } })
    await waitFor(() => expect(api.preview).toHaveBeenCalledWith('task-1', file))
    expect(await screen.findByRole('heading', { name: '外部田野项目' })).toBeVisible()
    expect(screen.getByText('只完成校验与预览，未写入当前研究。')).toBeVisible()
  })
})

function localizedPanel(locale: AppLocale) {
  return (
    <AppLocaleContext.Provider value={{
      locale,
      setLocale: () => undefined,
      text: (zh, en) => locale === 'en-US' ? en : zh,
    }}>
      <ResearchArchivePanel taskId="task-1" />
    </AppLocaleContext.Provider>
  )
}

it.each([
  ['zh-CN', 'QDPX 导入预览', '选择 QDPX 文件',
    '若使用此处导出的完整归档 ZIP，先解压，再选择 data/exchange/project.qdpx。',
    '此操作只预览，不合并、重绑或写入当前研究。'],
  ['en-US', 'QDPX import preview', 'Choose QDPX file',
    'If you exported a full archive here, unzip it and choose data/exchange/project.qdpx.',
    'This preview does not merge, relink, or write to the current study.'],
] as const)('tells readers in %s which file inside a full archive to preview', async (
  locale, heading, fileLabel, instructions, previewOnly,
) => {
  api.listAudit.mockResolvedValueOnce([])
  render(localizedPanel(locale))

  const preview = screen.getByRole('heading', { name: heading }).closest('article')
  expect(preview).toHaveTextContent(instructions)
  expect(preview).toHaveTextContent(previewOnly)
  expect(screen.getByLabelText(fileLabel)).toHaveAttribute('accept', '.qdpx,application/vnd.qdpx,application/zip')
  await waitFor(() => expect(api.listAudit).toHaveBeenCalledExactlyOnceWith('task-1', expect.any(AbortSignal)))
  expect(api.exportArchive).not.toHaveBeenCalled()
  expect(api.preview).not.toHaveBeenCalled()
})

it('describes the privacy implications of exporting before download in both languages', async () => {
  api.listAudit.mockResolvedValueOnce([])
  const view = render(localizedPanel('zh-CN'))
  expect(screen.getByRole('button', { name: '导出研究归档' })).toHaveAccessibleDescription(/原始材料.*受访者.*授权/)
  view.rerender(localizedPanel('en-US'))
  expect(screen.getByRole('button', { name: 'Export research archive' })).toHaveAccessibleDescription(/original files.*participants.*consent/)
  expect(await screen.findByText('No exchanges recorded for this study yet.')).toBeVisible()
  expect(api.exportArchive).not.toHaveBeenCalled()
})

it('translates local fallback errors when switching language without fetching audit again', async () => {
  api.listAudit.mockRejectedValueOnce('unavailable')
  const view = render(localizedPanel('en-US'))

  expect(await screen.findByRole('alert')).toHaveTextContent('Audit records could not be loaded.')
  expect(screen.getByText('No exchanges recorded for this study yet.')).toBeVisible()
  expect(screen.getByLabelText('Choose QDPX file')).toBeEnabled()

  view.rerender(localizedPanel('zh-CN'))
  expect(screen.getByRole('alert')).toHaveTextContent('审计记录暂时无法加载。')
  expect(screen.getByLabelText('选择 QDPX 文件')).toBeEnabled()
  expect(api.listAudit).toHaveBeenCalledTimes(1)
})

it('preserves server error text and an invalid audit timestamp across languages', async () => {
  api.listAudit.mockResolvedValueOnce([{
    event_id: 'event-1',
    event_type: 'project.exported',
    object_version: null,
    occurred_at: 'invalid-timestamp',
  }])
  api.preview.mockRejectedValueOnce(new Error('服务器原始消息 113'))
  const view = render(localizedPanel('en-US'))
  expect(await screen.findByText('project.exported')).toBeVisible()
  expect(screen.getByText('Object version —')).toBeVisible()
  expect(screen.getByText('invalid-timestamp')).toHaveAttribute('datetime', 'invalid-timestamp')

  const file = new File(['qdpx'], 'external.qdpx')
  fireEvent.change(screen.getByLabelText('Choose QDPX file'), { target: { files: [file] } })
  expect(await screen.findByRole('alert')).toHaveTextContent('服务器原始消息 113')

  view.rerender(localizedPanel('zh-CN'))
  expect(screen.getByRole('alert')).toHaveTextContent('服务器原始消息 113')
  expect(screen.getByText('对象版本 —')).toBeVisible()
  expect(api.listAudit).toHaveBeenCalledTimes(1)
  expect(api.preview).toHaveBeenCalledExactlyOnceWith('task-1', file)
})

it('clears only the last archive result while retrying and reports the next successful download', async () => {
  const auditEvent = (eventId: string, eventType = 'project.exported') => ({
    event_id: eventId,
    event_type: eventType,
    object_version: '3',
    occurred_at: '2026-09-01T02:00:00Z',
  })
  const previewEvent = auditEvent('preview-1', 'project.import_previewed')
  const firstExport = auditEvent('export-1')
  const secondExport = auditEvent('export-2')
  api.listAudit
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([previewEvent])
    .mockResolvedValueOnce([firstExport, previewEvent])
    .mockResolvedValueOnce([secondExport, firstExport, previewEvent])
  api.preview.mockResolvedValueOnce({
    exchange_id: 'preview-1',
    specification_version: '1.0',
    project: { name: '外部项目', origin: 'QDPX', source_count: 1, code_count: 0, memo_count: 0, case_count: 0 },
  })
  const download = { blob: new Blob(['archive']), filename: 'archive.zip', lossCount: 4, blockingLossCount: 1 }
  let rejectArchive!: (reason: Error) => void
  const pendingArchive = new Promise<never>((_resolve, reject) => { rejectArchive = reject })
  api.exportArchive
    .mockResolvedValueOnce(download)
    .mockReturnValueOnce(pendingArchive)
    .mockResolvedValueOnce({ ...download, lossCount: 2, blockingLossCount: 0 })
  const createObjectURL = vi.fn(() => 'blob:archive')
  const revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })

  render(<ResearchArchivePanel taskId="task-1" />)
  expect(await screen.findByText('还没有项目交换记录。')).toBeVisible()
  fireEvent.change(screen.getByLabelText('选择 QDPX 文件'), {
    target: { files: [new File(['qdpx'], 'external.qdpx')] },
  })
  expect(await screen.findByRole('heading', { name: '外部项目' })).toBeVisible()
  expect(await screen.findByText('project.import_previewed')).toBeVisible()

  const exportAction = () => screen.getByRole('button', { name: '导出研究归档' })
  fireEvent.click(exportAction())
  expect(await screen.findByText(/归档已生成：4 项交换损失/)).toBeVisible()
  expect(await screen.findAllByText('project.exported')).toHaveLength(1)
  expect(exportAction()).toBeEnabled()

  fireEvent.click(exportAction())
  expect(screen.getByRole('button', { name: '正在归档…' })).toBeDisabled()
  expect(screen.queryByText(/归档已生成：/)).not.toBeInTheDocument()
  expect(screen.getByText('project.exported')).toBeVisible()
  expect(screen.getByRole('heading', { name: '外部项目' })).toBeVisible()
  expect(createObjectURL).toHaveBeenCalledTimes(1)

  await act(async () => { rejectArchive(new Error('本次未生成下载文件。')) })
  expect(await screen.findByRole('alert')).toHaveTextContent('本次未生成下载文件。')
  expect(screen.queryByText(/归档已生成：/)).not.toBeInTheDocument()
  expect(screen.getAllByText('project.exported')).toHaveLength(1)
  expect(screen.getByRole('heading', { name: '外部项目' })).toBeVisible()
  expect(createObjectURL).toHaveBeenCalledTimes(1)
  expect(exportAction()).toBeEnabled()

  fireEvent.click(exportAction())
  expect(await screen.findByText(/归档已生成：2 项交换损失/)).toBeVisible()
  expect(await screen.findAllByText('project.exported')).toHaveLength(2)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '外部项目' })).toBeVisible()
  expect(createObjectURL).toHaveBeenCalledTimes(2)
  expect(revokeObjectURL).toHaveBeenCalledTimes(2)
  expect(api.exportArchive.mock.calls).toEqual([['task-1'], ['task-1'], ['task-1']])
  expect(api.listAudit).toHaveBeenCalledTimes(4)
})


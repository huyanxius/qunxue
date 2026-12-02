import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

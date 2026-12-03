import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppLocaleProvider } from '../../i18n/AppLocaleProvider'
import { useAppLocale, type AppLocale } from '../../i18n/appLocale'
import { ResearchMaterialsPage } from './ResearchMaterialsPage'

const task = {
  task_id: 'batch-task',
  entry_type: 'material_input',
  status: 'in_progress',
  current_stage: 'material_intake',
  stage_label: '导入材料',
  next_action_label: '继续',
  project_title: '合成研究',
  allowed_actions: [],
  updated_at: '2026-09-02T10:00:00Z',
}
const audio = {
  material_id: 'batch-material',
  task_id: task.task_id,
  filename: '合成访谈.wav',
  media_type: 'audio/wav',
  size_bytes: 3200,
  status: 'uploaded',
  version: 1,
  parse_version: null as number | null,
  segment_count: 0,
  updated_at: task.updated_at,
  error_code: null,
  material_kind: 'other',
}
const startError = {
  error: { code: 'research_material_not_found', message: 'internal fixture marker', trace_id: 'unused' },
}
const savedAudio = '文件已保存，本次批量编码未启动。请在研究材料中查看文件，先生成或导入文字稿。'
const savedAudioEn = 'Original file saved. Batch coding did not start. Generate or import a transcript in Research Materials, then retry batch coding.'
const savedTextEn = 'Original file saved. Batch coding did not start. Check its processing status in Research Materials.'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.removeItem('qunxue.interface-locale')
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function LocationProbe() {
  const location = useLocation()
  return <output>{location.pathname}{location.search}</output>
}

function LocaleProbe() {
  const { setLocale } = useAppLocale()
  return <button type="button" onClick={() => setLocale('zh-CN')}>Switch fixture to Chinese</button>
}

async function openBatchEntry({
  first = false,
  locale = 'zh-CN',
  uploaded = audio,
  listed = uploaded,
  batchCode = startError.error.code,
  batchStatus = 404,
  uploadStatus = 201,
  selection = 'single',
}: {
  first?: boolean
  locale?: AppLocale
  uploaded?: typeof audio
  listed?: typeof audio
  batchCode?: string
  batchStatus?: number
  uploadStatus?: number
  selection?: 'single' | 'cancelled' | 'partial'
} = {}) {
  const requests: Array<{ method: string; url: string }> = []
  let projectExists = !first
  let materialExists = false
  let uploads = 0
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init)
    const url = new URL(request.url)
    requests.push({ method: request.method, url: url.pathname + url.search })
    if (url.pathname === '/api/research-tasks') {
      if (request.method === 'POST') {
        projectExists = true
        return json(task, 201)
      }
      return json({ items: projectExists ? [task] : [], next_cursor: null })
    }
    const path = `/api/research-tasks/${task.task_id}`
    if (url.pathname === path + '/materials') {
      if (request.method === 'POST') {
        uploads += 1
        if (uploadStatus !== 201 || (selection === 'partial' && uploads === 2)) {
          return json({ ...startError, error: { ...startError.error, message: '上传仍未完成。' } },
            uploadStatus !== 201 ? uploadStatus : 503)
        }
        materialExists = true
        return json(uploaded, 201)
      }
      return json({ task_id: task.task_id, items: materialExists ? [listed] : [] })
    }
    if (url.pathname === path + '/batch-coding' && request.method === 'POST') {
      if (batchStatus === 201) return json({ run_id: 'batch-run' }, 201)
      return json({ error: { ...startError.error, code: batchCode } }, batchStatus)
    }
    return json({}, 404)
  }))

  window.localStorage.setItem('qunxue.interface-locale', locale)
  const { container } = render(
    <AppLocaleProvider>
      <MemoryRouter initialEntries={['/research/materials?entry=batch-coding']}>
        <LocationProbe />
        <LocaleProbe />
        <ResearchMaterialsPage />
      </MemoryRouter>
    </AppLocaleProvider>,
  )
  let input: HTMLInputElement | null
  if (first) {
    await screen.findByRole('button', { name: /^(导入研究材料|Import research materials)$/ })
    input = container.querySelector('input[type=file][multiple]')
  } else {
    const dialog = await screen.findByRole('dialog', { name: /^(添加材料|Add material)$/ })
    input = dialog.querySelector('input[type=file]')
  }
  expect(input).not.toBeNull()
  const file = new File(['synthetic'], uploaded.filename, { type: uploaded.media_type })
  const files = selection === 'cancelled' ? [] : selection === 'partial'
    ? [file, new File(['second'], '第二份.wav', { type: 'audio/wav' })]
    : [file]
  fireEvent.change(input!, { target: { files } })
  return requests
}

function posts(requests: Awaited<ReturnType<typeof openBatchEntry>>) {
  return requests.filter(request => request.method !== 'GET').map(request => request.url)
}

const uploadPath = '/api/research-tasks/batch-task/materials'
const batchPath = '/api/research-tasks/batch-task/batch-coding?material_id='

describe('batch coding uploads from the research library', () => {
  it.each([false, true])('shows that the just-uploaded audio is already saved (first project = %s)', async (first) => {
    const requests = await openBatchEntry({ first })
    expect(await screen.findByRole('alert')).toHaveTextContent(savedAudio)
    expect(posts(requests)).toEqual([
      ...(first ? ['/api/research-tasks'] : []), uploadPath, batchPath + audio.material_id,
    ])
    expect(screen.queryByText('internal fixture marker')).not.toBeInTheDocument()
  })

  it('uses general processing guidance for an acknowledged plain document', async () => {
    const requests = await openBatchEntry({
      uploaded: { ...audio, filename: '合成记录.txt', media_type: 'text/plain' },
    })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('文件已保存，本次批量编码未启动。请在研究材料中查看处理状态。')
    expect(alert).not.toHaveTextContent('文字稿')
    expect(posts(requests)).toEqual([uploadPath, batchPath + audio.material_id])
  })

  it('does not open a second picker over the first project result, but allows manual retry', async () => {
    const requests = await openBatchEntry({ first: true, batchCode: 'not_found' })
    expect(await screen.findByRole('alert')).toHaveTextContent('批量编码启动失败。')
    expect(screen.queryByRole('dialog', { name: '添加材料' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '选择材料并批量编码' }))
    expect(await screen.findByRole('dialog', { name: '添加材料' })).toBeVisible()
    expect(posts(requests)).toEqual(['/api/research-tasks', uploadPath, batchPath + audio.material_id])
  })

  it('does not treat another material returned by the new project list as this upload', async () => {
    const requests = await openBatchEntry({ first: true, listed: { ...audio, material_id: 'other-row' } })
    expect(await screen.findByRole('alert')).toHaveTextContent('批量编码启动失败。')
    expect(screen.queryByText(/文件已保存/)).not.toBeInTheDocument()
    expect(posts(requests)).toEqual(['/api/research-tasks', uploadPath, batchPath + 'other-row'])
  })

  it.each([
    { batchCode: 'not_found', label: 'unknown reason' },
    { batchStatus: 422, label: 'different status' },
    { uploaded: { ...audio, status: 'ready', parse_version: 1 }, label: 'parsed upload' },
    { uploaded: { ...audio, task_id: 'other-project' }, label: 'receipt scoped to another project' },
  ])('keeps generic feedback for $label', async (options) => {
    const requests = await openBatchEntry(options)
    expect(await screen.findByRole('alert')).toHaveTextContent('批量编码启动失败。')
    expect(screen.queryByText(/文件已保存|internal fixture marker/)).not.toBeInTheDocument()
    expect(posts(requests)).toEqual([uploadPath, batchPath + audio.material_id])
  })

  it('never says saved when the upload itself failed with the same error code', async () => {
    const requests = await openBatchEntry({ uploadStatus: 404 })
    expect(await screen.findByRole('alert')).toHaveTextContent('上传仍未完成。')
    expect(screen.queryByText(/文件已保存/)).not.toBeInTheDocument()
    expect(posts(requests)).toEqual([uploadPath])
  })

  it('does not announce saved after partially uploading the first project', async () => {
    const requests = await openBatchEntry({ first: true, selection: 'partial' })
    expect(await screen.findByRole('alert')).toHaveTextContent('上传仍未完成。')
    expect(screen.queryByText(/文件已保存/)).not.toBeInTheDocument()
    expect(posts(requests)).toEqual(['/api/research-tasks', uploadPath, uploadPath])
  })

  it.each([false, true])('does not write or announce saved when the picker is cancelled (first project = %s)', async (first) => {
    const requests = await openBatchEntry({ first, selection: 'cancelled' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/文件已保存/)).not.toBeInTheDocument()
    expect(posts(requests)).toEqual([])
  })

  it('keeps the success destination and makes only one batch start', async () => {
    const requests = await openBatchEntry({
      uploaded: { ...audio, filename: '合成记录.txt', media_type: 'text/plain', parse_version: 1, status: 'ready' },
      batchStatus: 201,
    })
    expect(await screen.findByText('/research/batch-task/workspace/materials?material_id=batch-material&batch_run_id=batch-run')).toBeVisible()
    expect(posts(requests)).toEqual([uploadPath, batchPath + audio.material_id])
  })
})


describe('saved material feedback from the batch coding entry', () => {
  it.each([false, true])('explains the next transcript step in English without changing requests (first project = %s)', async first => {
    const requests = await openBatchEntry({ first, locale: 'en-US' })
    expect(await screen.findByRole('alert')).toHaveTextContent(savedAudioEn)
    expect(screen.queryByText(savedAudio)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Batch-code a file' })).toBeVisible()
    if (!first) {
      const dialog = screen.getByRole('dialog', { name: 'Add material' })
      expect(dialog).toBeVisible()
      expect(screen.getByRole('button', { name: 'Choose file' })).toBeVisible()
      expect(screen.getByRole('combobox', { name: 'Research project for this material' })).toHaveTextContent('合成研究')
    }
    expect(posts(requests)).toEqual([
      ...(first ? ['/api/research-tasks'] : []), uploadPath, batchPath + audio.material_id,
    ])
    expect(screen.queryByText('internal fixture marker')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Switch fixture to Chinese' }))
    expect(screen.getByRole('alert')).toHaveTextContent(savedAudio)
    expect(screen.getByRole('button', { name: '选择材料并批量编码' })).toBeVisible()
    expect(posts(requests)).toEqual([
      ...(first ? ['/api/research-tasks'] : []), uploadPath, batchPath + audio.material_id,
    ])
  })

  it('describes a saved document without incorrectly asking for its transcript', async () => {
    const requests = await openBatchEntry({
      locale: 'en-US',
      uploaded: { ...audio, filename: '合成记录.txt', media_type: 'text/plain' },
    })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(savedTextEn)
    expect(alert).not.toHaveTextContent('transcript')
    expect(posts(requests)).toEqual([uploadPath, batchPath + audio.material_id])
  })

  it('does not say an original was saved when an English-entry upload actually failed', async () => {
    const requests = await openBatchEntry({ locale: 'en-US', uploadStatus: 404 })
    const alert = await screen.findByRole('alert')
    expect(alert).not.toHaveTextContent(/Original file saved|文件已保存/)
    expect(posts(requests)).toEqual([uploadPath])
  })
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { AgentMaterialAttachmentPicker } from './AgentMaterialAttachmentPicker'
import { getMaterialWorkspaceCopy } from './materialWorkspaceCopy'
import { ResearchMaterialsPanel } from './ResearchMaterialsPanel'
import type { ResearchMaterial } from './researchMaterialsModel'

const session = { user: { userId: 'material-owner' }, sessionId: 'session' }
const filename = '社区访谈 Archive 02.docx'
const material = {
  material_id: 'mat-1', task_id: 'task-1', filename, material_kind: 'interview_transcript',
  media_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size_bytes: 2048, status: 'ready', version: 1, parse_version: 1,
  segment_count: 1, updated_at: '2026-08-29T00:00:00Z', error_code: null,
}
const segment = {
  material_id: 'mat-1', parse_id: 'parse-1', segment_id: 'segment-1', ordinal: 0, kind: 'paragraph',
  text: '照护安排发生了变化。Check the dates.', locator: { page: 3, paragraph: 2, heading_path: ['第一章', '邻里关系'] },
}

function localeContext(locale: AppLocale) {
  return { locale, setLocale: () => undefined, text: (zh: string, en: string) => locale === 'en-US' ? en : zh }
}

function transport() {
  const reads: string[] = []
  const saves: unknown[] = []
  const base = '/api/research-tasks/task-1'
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init)
    const { pathname, search, searchParams } = new URL(request.url)
    if (request.method === 'GET') {
      reads.push(pathname + search)
      if (pathname === base + '/materials') return Response.json({ task_id: 'task-1', items: [material] })
      if (pathname === base + '/analysis') return Response.json({ task_id: 'task-1', annotations: [], memos: [], codes: [] })
      if (pathname === base + '/materials/search') return Response.json({
        task_id: 'task-1', query: searchParams.get('q'), total: 1, items: [{
          ...segment, title: filename, material_kind: material.material_kind, material_format: 'docx', excerpt: segment.text, score: 0.8,
        }],
      })
      if (pathname === base + '/materials/mat-1') return Response.json({ ...material, segments: [segment] })
    }
    if (request.method === 'POST' && pathname === base + '/analysis/annotations') {
      const body = await request.json()
      saves.push(body)
      return Response.json({ ...body, annotation_id: 'annotation-1', task_id: 'task-1', version: 1 }, { status: 201 })
    }
    throw new Error(`Unexpected fixture request: ${request.method} ${pathname}`)
  })
  return { reads, saves }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('material workspace language ownership', () => {
  it('provides non-empty matching catalogs and handles single and paged counts', () => {
    function shape(value: unknown): unknown {
      if (typeof value === 'function') return 'formatter'
      if (typeof value === 'string') {
        expect(value.trim()).not.toBe('')
        return 'text'
      }
      if (!value || typeof value !== 'object') throw new Error('Missing material label')
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, shape(entry)]))
    }
    const zh = getMaterialWorkspaceCopy('zh-CN')
    const en = getMaterialWorkspaceCopy('en-US')
    expect(shape(en)).toEqual(shape(zh))
    expect(zh.library.summary(1, 0, false)).toBe('1 份材料')
    expect(en.library.summary(1, 0, false)).toBe('1 file')
    expect(en.library.summary(2, 1, true)).toBe('Showing 2 files · 1 searchable')
    expect(en.library.matches(0)).toBe('No matching passages')
    expect(en.library.matches(1)).toBe('1 match')
    expect(en.library.matches(2)).toBe('2 matches')
  })

  it('keeps the live query, source coordinates, draft and single save across language changes', async () => {
    const { reads, saves } = transport()
    const client = new QueryClient()
    const panel = (locale: AppLocale) => (
      <QueryClientProvider client={client}>
        <PrivateQuerySessionContext.Provider value={session}>
          <AppLocaleContext.Provider value={localeContext(locale)}>
            <ResearchMaterialsPanel taskId="task-1" />
          </AppLocaleContext.Provider>
        </PrivateQuerySessionContext.Provider>
      </QueryClientProvider>
    )
    const view = render(panel('zh-CN'))
    const search = await screen.findByRole('searchbox', { name: '检索全部材料' })
    fireEvent.change(screen.getByRole('combobox', { name: '材料类型' }), { target: { value: 'field_note' } })
    search.focus()
    fireEvent.change(search, { target: { value: '照护' } })
    await screen.findByRole('button', { name: `打开检索结果：${filename}，第 3 页` })
    const searchReads = [...reads]
    view.rerender(panel('en-US'))
    expect(screen.getByRole('searchbox', { name: 'Search all materials' })).toBe(search)
    expect(search).toHaveFocus()
    expect(search).toHaveValue('照护')
    expect(screen.getByRole('combobox', { name: 'Material type' })).toHaveValue('field_note')
    expect(screen.getByRole('option', { name: 'Field note' })).toBeInTheDocument()
    expect(reads).toEqual(searchReads)
    fireEvent.click(screen.getByRole('button', { name: `Open search result: ${filename}, Page 3` }))
    const source = await screen.findByText(segment.text, { selector: 'p' })
    const range = document.createRange()
    range.setStart(source.firstChild!, 0)
    range.setEnd(source.firstChild!, 4)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    fireEvent.mouseUp(source)
    const drawer = within(await screen.findByRole('region', { name: 'Passage annotation' }))
    expect(drawer.getByText('照护安排')).toBeVisible()
    expect(drawer.getByText('Page 3 · 第一章 / 邻里关系 · Paragraph 2')).toBeVisible()
    fireEvent.click(drawer.getByRole('radio', { name: /Reflection/i }))
    const note = '访谈里提到排班变化。'
    const reflection = '谁改变了安排？Check the dates.'
    const field = (name: string) => drawer.getByRole('textbox', { name })
    fireEvent.change(field('Description'), { target: { value: note } })
    expect(drawer.getByRole('button', { name: 'Save annotation' })).toBeDisabled()
    fireEvent.change(field('Researcher reflection'), { target: { value: reflection } })
    fireEvent.change(field('Case'), { target: { value: '家庭 A' } })
    fireEvent.change(field('Time'), { target: { value: '2026 年春' } })
    const editor = field('Researcher reflection')
    editor.focus()
    const draftReads = [...reads]
    view.rerender(panel('zh-CN'))
    expect(field('研究者反思')).toBe(editor)
    expect(editor).toHaveFocus()
    expect(editor).toHaveValue(reflection)
    expect(field('材料描述')).toHaveValue(note)
    expect(drawer.getByRole('radio', { name: /研究者反思/ })).toBeChecked()
    expect(drawer.getByText('第 3 页 · 第一章 / 邻里关系 · 第 2 段')).toBeVisible()
    view.rerender(panel('en-US'))
    expect(reads).toEqual(draftReads)
    expect(reads.filter((url) => url.includes('/materials/search'))).toHaveLength(1)
    expect(saves).toHaveLength(0)
    fireEvent.click(drawer.getByRole('button', { name: 'Save annotation' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Passage annotation' })).not.toBeInTheDocument())
    expect(saves).toEqual([{
      material_id: 'mat-1', parse_id: 'parse-1', segment_id: 'segment-1', quote_start: 0, quote_end: 4,
      annotation_kind: 'researcher_reflection', note, reflection, case_label: '家庭 A', observed_at: '2026 年春',
    }])
    client.clear()
  })

  it('keeps the attachment filter and selection, respecting explicit locale and availability', () => {
    const ready: ResearchMaterial = {
      materialId: 'mat-1', taskId: 'task-1', filename, mediaType: material.media_type, sizeBytes: 2048,
      status: 'ready', version: 1, parseVersion: 1, segmentCount: 1, updatedAt: material.updated_at, errorCode: null,
    }
    const scan: ResearchMaterial = {
      ...ready, materialId: 'mat-2', filename: '访谈扫描.pdf', status: 'failed', unavailableReason: 'ocr_required',
    }
    const onClose = vi.fn()
    const onToggle = vi.fn()
    const picker = (locale: AppLocale, override?: AppLocale) => (
      <AppLocaleContext.Provider value={localeContext(locale)}>
        <AgentMaterialAttachmentPicker
          materials={[ready, scan]} selectedIds={new Set(['mat-1'])} onToggle={onToggle} onClose={onClose} locale={override}
        />
      </AppLocaleContext.Provider>
    )
    const view = render(picker('en-US', 'zh-CN'))
    const query = screen.getByRole('searchbox', { name: '搜索文件' })
    query.focus()
    fireEvent.change(query, { target: { value: '访谈' } })
    view.rerender(picker('en-US'))
    expect(screen.getByRole('searchbox', { name: 'Search files' })).toBe(query)
    expect(query).toHaveFocus()
    expect(query).toHaveValue('访谈')
    expect(screen.getByRole('checkbox', { name: filename })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '访谈扫描.pdf, OCR is required but not configured' })).toBeDisabled()
    view.rerender(picker('zh-CN'))
    expect(screen.getByText('已选择 1 份')).toBeVisible()
    expect(onToggle).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(query, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { Fragment, type ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { ResearchProjectWorkspacePage } from './ResearchProjectWorkspacePage'

vi.mock('../agent/ResearchAgentConversationPage', () => ({ ResearchAgentConversationPage: () => null }))
vi.mock('./ResearchMapCanvas', () => ({
  ResearchMapCanvas: ({ expandedNodeContent }: { expandedNodeContent: Record<string, ReactNode> }) => (
    <>{Object.entries(expandedNodeContent).map(([key, child]) => <Fragment key={key}>{child}</Fragment>)}</>
  ),
}))

const taskId = 'section-editor-owner'
const documentId = 'section-owner-writing'
const documentPath = '/api/research-documents/' + documentId
const taskPath = '/api/research-tasks/' + taskId
const first = 'research_question'
const second = 'core_phenomenon'
const titleA = '研究问题'
const titleB = '核心现象'
const initial = '共同的方法模板'
const appendix = '（已核对）'
const identical = initial + appendix
const newSectionText = '（B 本节新增）'

function Location() {
  return <output aria-label="文稿编辑地址">{useLocation().search}</output>
}

function controlledDocument() {
  const sections = [
    { section_id: first, key: first, title: titleA, content: initial, status: 'reviewed', evidence_refs: [], citation_refs: [] },
    { section_id: second, key: second, title: titleB, content: identical, status: 'reviewed', evidence_refs: [], citation_refs: [] },
  ]
  let document = {
    document_id: documentId, task_id: taskId, theory_plan_id: 'section-owner-theory', knowledge_release_id: 'fixture-release',
    revision_id: documentId + '-3', title: '章节专用编辑上下文', version: 3,
    status: 'draft', actor: 'user', created_at: '2026-01-01T00:00:00Z', change_summary: '合成稿',
    restored_from_version: null, confirmed_at: null, research_analysis: null,
    sections,
    formatting: { template_id: 'chinese-social-science', csl_style_id: 'china-national-standard-gb-t-7714-2015-author-date', locale: 'zh-CN' },
  }
  const task = { project_title: '章节回归', task_id: taskId, version: 1, lifecycle_status: 'active', allowed_actions: [],
    entry_mode: 'existing_research', entry_type: 'direct_input', last_central_tool: 'framework', status: 'framework_draft' }
  const writes: { path: string; key: string | null; expectedVersion: number; updatedSections: string[] }[] = []
  const otherWrites: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init)
    const path = new URL(req.url).pathname
    if (req.method === 'PATCH' && path === documentPath) {
      const body = await req.json() as { expected_version: number; sections: typeof sections }
      const updatedSections = body.sections.filter(section =>
        section.content !== document.sections.find(before => before.section_id === section.section_id)?.content,
      ).map(section => section.section_id)
      writes.push({ path, key: req.headers.get('Idempotency-Key'), expectedVersion: body.expected_version, updatedSections })
      if (body.expected_version !== document.version) return Response.json({}, { status: 409 })
      document = { ...document, version: document.version + 1, revision_id: documentId + '-' + (document.version + 1), sections: body.sections }
      return Response.json(document)
    }
    if (req.method !== 'GET') {
      otherWrites.push(req.method + ' ' + path)
      return Response.json({}, { status: 405 })
    }
    if (path === taskPath) return Response.json(task)
    if (path === taskPath + '/navigation') return Response.json({ ...task, current_framework_id: documentId,
      current_theory_plan_id: document.theory_plan_id, current_match_run_id: null, knowledge_release_id: 'fixture-release',
      resume_path: '/research/' + taskId + '/framework' })
    if (path === taskPath + '/research-documents' || path === documentPath + '/versions') return Response.json({ items: [document] })
    return Response.json({ items: [] })
  }))

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}>
    <PrivateQuerySessionContext.Provider value={{ sessionId: 'editor-owner-session', user: { userId: 'fixture-user' } }}>
      <MemoryRouter initialEntries={[`/research/${taskId}/workspace/writing?document_id=${documentId}&section_id=${first}&version=3`]}>
        <Location />
        <Routes><Route path="/research/:task_id/workspace/:tool" element={<ResearchProjectWorkspacePage userId="fixture-user" />} /></Routes>
      </MemoryRouter>
    </PrivateQuerySessionContext.Provider>
  </QueryClientProvider>)

  async function awaitEditor(key: string, title: string, text: string, version: number) {
    return await waitFor(() => {
      const loc = new URLSearchParams(screen.getByLabelText('文稿编辑地址').textContent ?? '')
      expect(loc.get('section_id')).toBe(key)
      expect(loc.get('version')).toBe(String(version))
      expect(screen.getByRole('button', { name: '研究章节：' + title })).toHaveAttribute('aria-pressed', 'true')
      const node = globalThis.document.querySelector<HTMLElement & { editor?: Editor }>('.tiptap')
      expect(node?.editor?.getMarkdown()).toBe(text)
      return node!.editor!
    }, { timeout: 4_000 })
  }
  return {
    writes, otherWrites, awaitEditor,
    openA: async () => {
      fireEvent.click((await screen.findAllByRole('button', { name: '编辑本节' }, { timeout: 4_000 }))[0])
      return await awaitEditor(first, titleA, initial, 3)
    },
    switchSection: (title: string) => fireEvent.click(screen.getByRole('button', { name: '研究章节：' + title })),
    savedContent: () => document.sections.map(section => section.content),
  }
}

async function append(editor: Editor, text: string) {
  await act(async () => { editor.commands.insertContentAt(editor.state.doc.content.size - 1, text) })
}

async function undoAndQuiet(editor: Editor) {
  let consumed = false
  await act(async () => { consumed = editor.commands.undo() })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_025)) })
  return consumed
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

it('keeps active-section Undo across the version URL update after saving', async () => {
  const f = controlledDocument()
  const a = await f.openA()
  await append(a, appendix)
  expect(await f.awaitEditor(first, titleA, identical, 4)).toBe(a)
  expect(f.writes).toEqual([{ path: documentPath, key: expect.any(String), expectedVersion: 3, updatedSections: [first] }])
  expect(await undoAndQuiet(a)).toBe(true)
  expect(await f.awaitEditor(first, titleA, initial, 5)).toBe(a)
  expect(f.writes[1]).toEqual({ path: documentPath, key: expect.any(String), expectedVersion: 4, updatedSections: [first] })
  expect(f.writes).toHaveLength(2)
  expect(f.savedContent()).toEqual([initial, identical])
  expect(f.otherWrites).toEqual([])
}, 12_000)

it('does not let an identical new section undo the previous section, and autosaves its own edit', async () => {
  const f = controlledDocument()
  const a = await f.openA()
  await append(a, appendix)
  await f.awaitEditor(first, titleA, identical, 4)
  f.switchSection(titleB)
  const b = await f.awaitEditor(second, titleB, identical, 4)
  const consumed = await undoAndQuiet(b)
  expect(f.writes).toEqual([{ path: documentPath, key: expect.any(String), expectedVersion: 3, updatedSections: [first] }])
  expect(consumed).toBe(false)
  expect(b).not.toBe(a)
  expect(f.savedContent()).toEqual([identical, identical])

  await append(b, newSectionText)
  expect(await f.awaitEditor(second, titleB, identical + newSectionText, 5)).toBe(b)
  expect(f.writes[1]).toEqual({ path: documentPath, key: expect.any(String), expectedVersion: 4, updatedSections: [second] })
  expect(f.writes).toHaveLength(2)
  expect(f.savedContent()).toEqual([identical, identical + newSectionText])
  expect(f.otherWrites).toEqual([])
}, 12_000)

it('starts a new active visit after A to identical B to A, without replay or writes', async () => {
  const f = controlledDocument()
  const a = await f.openA()
  await append(a, appendix)
  await f.awaitEditor(first, titleA, identical, 4)
  f.switchSection(titleB)
  const b = await f.awaitEditor(second, titleB, identical, 4)
  f.switchSection(titleA)
  const returned = await f.awaitEditor(first, titleA, identical, 4)
  const consumed = await undoAndQuiet(returned)
  expect(f.writes).toHaveLength(1)
  expect(consumed).toBe(false)
  expect(returned).not.toBe(a)
  expect(returned).not.toBe(b)
  expect(f.savedContent()).toEqual([identical, identical])
  expect(f.otherWrites).toEqual([])
}, 12_000)

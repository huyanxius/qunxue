import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Fragment, type ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { ResearchDocumentWorkbench } from './ResearchDocumentWorkbench'

vi.mock('./M5ResearchDeliveryController', () => ({ M5ResearchDeliveryController: () => null }))
vi.mock('./ResearchMapCanvas', () => ({
  ResearchMapCanvas: ({ expandedNodeContent }: { expandedNodeContent: Record<string, ReactNode> }) => (
    <>{Object.entries(expandedNodeContent).map(([id, child]) => <Fragment key={id}>{child}</Fragment>)}</>
  ),
}))

const taskPath = '/api/research-tasks/inline-locale'
const rationale = 'Agent 理由原文 · Café'
const title = '研究问题原名'
const section = {
  section_id: 'research_question', key: 'research_question', title, content: '甲本正文',
  status: 'reviewed', evidence_refs: [], citation_refs: [],
}
const document = {
  document_id: 'inline-draft', task_id: 'inline-locale', theory_plan_id: 'theory',
  knowledge_release_id: 'release', revision_id: 'inline-draft-3', version: 3,
  title: '研究文稿原名', status: 'draft', actor: 'user', change_summary: '原稿',
  restored_from_version: null, confirmed_at: null, research_analysis: null, sections: [section],
  created_at: '2026-01-01T00:00:00Z',
  formatting: { template_id: 'chinese-social-science', csl_style_id: 'china-national-standard-gb-t-7714-2015-author-date', locale: 'zh-CN' },
}
const navigation = {
  task_id: 'inline-locale', entry_mode: 'existing_research', entry_type: 'direct_input', last_central_tool: 'framework',
  lifecycle_status: 'active', project_title: '合成项目', status: 'framework_draft', version: 1,
  current_theory_plan_id: 'theory', current_framework_id: document.document_id, knowledge_release_id: 'release',
  resume_path: '/research/inline-locale/workspace/writing', allowed_actions: [],
}
const proposal = {
  proposal_id: 'stale', task_id: 'inline-locale', document_id: document.document_id, status: 'pending',
  kind: 'revise_section', base_document_version: 2, rationale,
  proposed_sections: [{ ...section, content: '丙拟建议' }],
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

const setup = (locale: AppLocale) => {
  const writes: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init)
    const path = new URL(req.url).pathname
    if (req.method !== 'GET') {
      writes.push(path)
      return Response.json({ error: { code: 'fixture_read_only' } }, { status: 405 })
    }
    if (path === taskPath + '/navigation') return Response.json(navigation)
    if (path === taskPath + '/research-documents') return Response.json({ items: [document] })
    if (path === taskPath + '/research-document-proposals') return Response.json({ items: [proposal] })
    if (path === '/api/research-documents/inline-draft/versions') {
      return Response.json({ items: [document, {
        ...document, version: 2, revision_id: 'inline-draft-2', sections: [{ ...section, content: '乙版存档' }],
      }] })
    }
    return Response.json({ items: [] })
  }))
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function ui(activeLocale: AppLocale) {
    return (
      <AppLocaleContext.Provider value={{ locale: activeLocale, setLocale: () => {}, text: (zh, en) => activeLocale === 'en-US' ? en : zh }}>
        <QueryClientProvider client={query}>
          <MemoryRouter initialEntries={['/research/inline-locale/workspace/writing']}>
            <Routes>
              <Route path="/research/:task_id/workspace/writing" element={<ResearchDocumentWorkbench embedded workspaceMode="framework" focusDocument />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </AppLocaleContext.Provider>
    )
  }
  return { ...render(ui(locale)), ui, writes }
}

it('localizes the inline approval card without rewriting the source diff or making recompare a write', async () => {
  const f = setup('zh-CN')
  const zh = await screen.findByRole('region', { name: 'Agent 修订建议' })
  const oldDiff = within(zh).getByLabelText(title + '局部差异')
  await waitFor(() => expect(oldDiff.querySelector('del')?.textContent).toBe('乙版存档'))
  expect(oldDiff.querySelector('ins')?.textContent).toBe('丙拟建议')

  f.rerender(f.ui('en-US'))
  const en = screen.getByRole('region', { name: 'Agent revision suggestions' })
  expect(within(en).getByText('Changes are applied only after you confirm.')).toBeVisible()
  expect(within(en).getByText('Based on v2')).toBeVisible()
  expect(within(en).getByText(/The document is now v3/)).toBeVisible()
  expect(within(en).getByText(rationale)).toBeVisible()
  const diff = within(en).getByLabelText('Changes to ' + title)
  expect(diff).toBe(oldDiff)
  expect(diff.querySelector('del')?.textContent).toBe('乙版存档')
  expect(diff.querySelector('ins')?.textContent).toBe('丙拟建议')
  const accept = within(en).getByRole('button', { name: 'Accept changes' })
  expect(accept).toBeDisabled()
  expect(within(en).getByRole('button', { name: 'Reject suggestion' })).toBeEnabled()
  fireEvent.click(accept)
  fireEvent.click(within(en).getByRole('button', { name: 'Compare again' }))
  expect(diff.querySelector('del')?.textContent).toBe('甲本正文')
  expect(diff.querySelector('ins')?.textContent).toBe('丙拟建议')
  expect(accept).toBeDisabled()
  expect(f.writes).toEqual([])
})

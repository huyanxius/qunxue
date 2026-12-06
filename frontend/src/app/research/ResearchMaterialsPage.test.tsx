import { globSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'postcss'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { ResearchMaterialsPage } from './ResearchMaterialsPage'

beforeAll(async () => { await import('./ProjectMaterialDelete') })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const research = {
  task_id: 'task-1', entry_type: 'direct_input', status: 'in_progress',
  current_stage: 'theory_matching', stage_label: '理论判断', next_action_label: '继续理论判断', version: 2,
  allowed_actions: ['review_theory_candidates'], seed_theory_id: null, seed_theory_name: null,
  phenomenon_summary: { phenomenon_query_id: 'phenomenon-1', version: 1, phenomenon: '照护劳动如何被家庭成员重新分配', research_intent: '理解家庭内部的责任协商' },
  adopted_theory_count: 1, current_phenomenon_candidate_id: 'candidate-1', current_material_intake_run_id: null,
  current_match_run_id: 'match-1', current_theory_plan_id: null, current_framework_id: null,
  resume_path: '/research/task-1/match', blocker: null, retry: null,
  knowledge_release_id: 'release-1', conversation_id: 'conversation-1', source_turn_id: 'turn-1',
  created_at: '2026-08-30T00:00:00Z', updated_at: '2026-08-30T01:00:00Z',
}

const secondResearch = {
  ...research,
  task_id: 'task-2',
  phenomenon_summary: { ...research.phenomenon_summary, phenomenon_query_id: 'phenomenon-2', phenomenon: '社区互助网络如何形成' },
  conversation_id: 'conversation-2',
  resume_path: '/research/task-2/match',
}

function LocationProbe() { const location = useLocation(); return <output>{location.pathname}{location.search}</output> }

describe('ResearchMaterialsPage', () => {
  it('keeps the new-research guidance above the materials background when no research exists', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname
      if (path === '/api/research-tasks') return json({ items: [], next_cursor: null })
      return json({}, 404)
    }))

    render(
      <MemoryRouter initialEntries={['/research/materials?tab=files']}>
        <ResearchMaterialsPage userId="user-1" />
      </MemoryRouter>,
    )

    const emptyState = await screen.findByRole('region', { name: '还没有研究' })
    expect(within(emptyState).getByRole('heading', { name: '从材料开始研究' })).toBeVisible()
    expect(within(emptyState).getByRole('button', { name: '导入研究材料' })).toBeVisible()
  })

  it('confirms when a material upload has finished', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(String(input), init)
      const path = new URL(request.url, 'http://localhost').pathname
      if (path === '/api/research-tasks') return json({ items: [research], next_cursor: null })
      if (path === '/api/research-tasks/task-1/materials' && request.method === 'GET') {
        return json({ task_id: 'task-1', items: [] })
      }
      if (path === '/api/research-tasks/task-1/materials' && request.method === 'POST') {
        return json({
          material_id: 'material-audio', task_id: 'task-1', filename: '访谈.m4a',
          media_type: 'audio/mp4', size_bytes: 1024, status: 'uploaded', version: 1,
          parse_version: null, segment_count: 0, updated_at: '2026-09-02T10:00:00Z',
          error_code: null, material_kind: 'other',
        }, 201)
      }
      return json({}, 404)
    }))

    render(
      <MemoryRouter initialEntries={['/research/materials?tab=files']}>
        <ResearchMaterialsPage userId="user-1" />
      </MemoryRouter>,
    )

    const library = await screen.findByRole('region', { name: '全部研究材料' })
    await screen.findAllByRole('option', { name: research.phenomenon_summary.phenomenon })
    fireEvent.click(screen.getByRole('button', { name: '添加材料' }))
    const input = screen.getByRole('dialog', { name: '添加材料' })
      .querySelector<HTMLInputElement>('input[type="file"]')
    expect(input).not.toBeNull()
    fireEvent.change(input!, { target: { files: [new File(['audio'], '访谈.m4a', { type: 'audio/mp4' })] } })

    expect(await within(library).findByText('材料已添加')).toBeVisible()
    expect(within(library).getByRole('link', { name: /访谈\.m4a/ })).toBeVisible()
  })

  it('shows searchable file rows from every research with the permanent app navigation', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname
      if (path === '/api/research-tasks') return json({ items: [research, secondResearch], next_cursor: null })
      if (path === '/api/research-tasks/task-1/materials') return json({ task_id: 'task-1', items: [{ material_id: 'material-1', task_id: 'task-1', filename: '家庭照护访谈.md', media_type: 'text/markdown', size_bytes: 2048, status: 'ready', version: 1, parse_version: 1, segment_count: 12, updated_at: '2026-09-01T10:00:00Z', error_code: null, material_kind: 'interview_transcript' }] })
      if (path === '/api/research-tasks/task-2/materials') return json({ task_id: 'task-2', items: [{ material_id: 'material-2', task_id: 'task-2', filename: '社区观察记录.pdf', media_type: 'application/pdf', size_bytes: 4096, status: 'processing', version: 1, parse_version: null, segment_count: 0, updated_at: '2026-09-02T10:00:00Z', error_code: null, material_kind: 'observation_record' }] })
      return json({}, 404)
    }))

    render(
      <MemoryRouter initialEntries={['/research/materials?tab=files']}>
        <ResearchMaterialsPage userId="user-1" />
      </MemoryRouter>,
    )

    const library = await screen.findByRole('region', { name: '全部研究材料' })
    expect(await within(library).findByRole('table', { name: '研究材料文件列表' })).toBeVisible()
    expect(screen.getByRole('searchbox', { name: '搜索研究材料' })).toBeVisible()
    expect(screen.getByRole('navigation', { name: '桌面主导航' })).toBeVisible()
    expect(screen.queryByRole('complementary', { name: '材料分类' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '材料分类与研究' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: '桌面主导航' })).getByRole('link', { name: '我的研究' })).toBeVisible()
    expect(screen.getByRole('combobox', { name: '按研究筛选材料' })).toBeVisible()
    expect(await within(library).findByRole('link', { name: /家庭照护访谈\.md/ })).toHaveAttribute('href', '/research/task-1/workspace/materials?material_id=material-1')
    expect(await within(library).findByRole('link', { name: /社区观察记录\.pdf/ })).toHaveAttribute('href', '/research/task-2/workspace/materials?material_id=material-2')
    expect(screen.queryByRole('region', { name: '选择研究' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '家庭' } })
    expect(screen.queryByRole('link', { name: /社区观察记录/ })).not.toBeInTheDocument()
    const addMaterialButton = screen.getByRole('button', { name: '添加材料' })
    expect(addMaterialButton).toHaveAttribute('aria-expanded', 'false')
    expect(within(library).queryByRole('dialog', { name: '添加材料' })).not.toBeInTheDocument()

    fireEvent.click(addMaterialButton)

    const uploadPopover = screen.getByRole('dialog', { name: '添加材料' })
    expect(uploadPopover).toBeVisible()
    expect(uploadPopover).toHaveClass('qx-popover-surface')
    expect(addMaterialButton).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('combobox', { name: '材料所属研究' })).toHaveValue('task-1')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(within(library).queryByRole('dialog', { name: '添加材料' })).not.toBeInTheDocument()
    expect(addMaterialButton).toHaveAttribute('aria-expanded', 'false')
    const legacyConfirm = vi.fn(() => false)
    vi.stubGlobal('confirm', legacyConfirm)
    fireEvent.click(screen.getByRole('button', { name: '删除文件 家庭照护访谈.md' }))
    expect(legacyConfirm).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('starts with projects and separates personal memory from project materials', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname
      if (path === '/api/research-tasks') return json({ items: [{ ...research, project_title: '家庭照护研究' }], next_cursor: null })
      if (path.endsWith('/materials')) return json({ task_id: 'task-1', items: [] })
      return json({}, 404)
    }))
    render(<MemoryRouter initialEntries={['/research/materials']}><ResearchMaterialsPage /></MemoryRouter>)
    expect(screen.getByRole('tab', { name: '研究项目' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByRole('link', { name: /打开研究 家庭照护研究/ })).toBeVisible()
    fireEvent.click(screen.getByRole('tab', { name: '个人记忆' }))
    expect(screen.getByRole('heading', { name: 'Agent 记住了什么' })).toBeVisible()
    expect(screen.getByRole('button', { name: '记忆设置' })).toBeVisible()
    fireEvent.click(screen.getByRole('tab', { name: '研究项目' }))
    fireEvent.click(screen.getByRole('link', { name: /打开研究 家庭照护研究/ }))
    expect(await screen.findByRole('heading', { name: '家庭照护研究' })).toBeVisible()
    expect(screen.getByRole('tab', { name: '项目记忆' })).toBeVisible()
    expect(screen.queryByRole('tab', { name: '个人记忆' })).not.toBeInTheDocument()
  })

  it('opens a project immediately without waiting for another project and manages its files', async () => {
    const material = { material_id: 'material-2', task_id: 'task-2', filename: '社区观察记录.pdf', media_type: 'application/pdf', size_bytes: 4096, status: 'ready', version: 1, parse_version: 1, segment_count: 1, updated_at: '2026-09-02T10:00:00Z', error_code: null, material_kind: 'observation_record' }
    const deleted: string[] = []
    const uploaded: string[] = []
    const confirm = vi.fn(() => { throw new Error('selected project must use its themed alert dialog') })
    vi.stubGlobal('confirm', confirm)
    let finishDelete!: (value: Response) => void
    const deletion = new Promise<Response>((resolve) => { finishDelete = resolve })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(String(input), init)
      const path = new URL(request.url).pathname
      if (path === '/api/research-tasks') return json({ items: [research, secondResearch], next_cursor: null })
      if (path === '/api/research-tasks/task-1/materials') return new Promise<Response>(() => {})
      if (path === '/api/research-tasks/task-2/materials' && request.method === 'GET') return json({ task_id: 'task-2', items: [material] })
      if (path === '/api/research-tasks/task-2/materials' && request.method === 'POST') { uploaded.push(path); return json({ ...material, material_id: 'material-new', filename: '补充记录.txt', media_type: 'text/plain' }, 201) }
      if (path === '/api/research-tasks/task-2/materials/material-2' && request.method === 'DELETE') { deleted.push(path); return deletion }
      return json({}, 404)
    }))
    render(<MemoryRouter initialEntries={['/research/materials']}><ResearchMaterialsPage /></MemoryRouter>)
    const project = await screen.findByRole('link', { name: /打开研究 社区互助网络如何形成/ })
    expect(await within(project).findByText('1 份文件')).toBeVisible()
    fireEvent.click(project)
    expect(await screen.findByRole('link', { name: '打开材料 社区观察记录.pdf' })).toBeVisible()
    expect(screen.queryByRole('link', { name: /打开材料 家庭/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '添加材料' }))
    expect(screen.queryByRole('combobox', { name: '材料所属研究' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '选择文件' })).toBeVisible()
    fireEvent.keyDown(document, { key: 'Escape' })
    const removeButton = await screen.findByRole('button', { name: '删除文件 社区观察记录.pdf' })
    expect(removeButton).toHaveAttribute('data-slot', 'alert-dialog-trigger')
    removeButton.focus()
    fireEvent.click(removeButton)
    const dialog = screen.getByRole('alertdialog', { name: '确定删除“社区观察记录.pdf”？' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAccessibleDescription('删除后，Agent 将不能再检索或引用它。')
    const cancel = within(dialog).getByRole('button', { name: '取消' })
    expect(cancel).toHaveFocus()
    fireEvent.click(cancel)
    await waitFor(() => expect(removeButton).toHaveFocus())
    expect(deleted).toEqual([])
    expect(screen.getByRole('link', { name: '打开材料 社区观察记录.pdf' })).toBeVisible()

    fireEvent.click(removeButton)
    const accept = within(screen.getByRole('alertdialog')).getByRole('button', { name: '删除材料' })
    act(() => { accept.click(); accept.click() })
    await waitFor(() => expect(removeButton).toHaveFocus())
    expect(deleted).toEqual(['/api/research-tasks/task-2/materials/material-2'])
    expect(confirm).not.toHaveBeenCalled()
    await act(async () => { finishDelete(new Response(null, { status: 204 })) })
    await waitFor(() => expect(screen.queryByRole('link', { name: '打开材料 社区观察记录.pdf' })).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { name: '社区互助网络如何形成' })).toHaveFocus()
    expect(screen.getByText('0 份文件')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '添加材料' }))
    const input = screen.getByRole('dialog', { name: '添加材料' }).querySelector('input[type=file]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['补充记录'], '补充记录.txt', { type: 'text/plain' })] } })
    expect(await screen.findByRole('link', { name: '打开材料 补充记录.txt' })).toBeVisible()
    expect(uploaded).toEqual(['/api/research-tasks/task-2/materials'])
    expect(screen.getByText('1 份文件')).toBeVisible()
  })

  it('shows a failed project file request as an error and can retry it', async () => {
    let attempts = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname
      if (path === '/api/research-tasks') return json({ items: [research], next_cursor: null })
      if (path.endsWith('/materials')) return ++attempts === 1 ? json({}, 503) : json({ task_id: 'task-1', items: [] })
      return json({}, 404)
    }))
    render(<MemoryRouter initialEntries={['/research/materials?task_id=task-1']}><ResearchMaterialsPage /></MemoryRouter>)
    expect(await screen.findByRole('alert')).toHaveTextContent('当前项目的文件暂时无法读取')
    expect(screen.queryByRole('region', { name: '材料列表为空' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('region', { name: '材料列表为空' })).toBeVisible()
    expect(screen.getByText('0 份文件')).toBeVisible()
  })

  it('opens a selected material directly without another research workspace layer', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname
      if (path === '/api/research-tasks') return json({ items: [research], next_cursor: null })
      if (path === '/api/research-tasks/task-1/materials') return json({ task_id: 'task-1', items: [] })
      if (path === '/api/research-tasks/task-1/analysis') return json({ task_id: 'task-1', annotations: [], codes: [], memos: [], comparisons: [] })
      if (path === '/api/agent/conversations/conversation-1') return json({ conversation_id: 'conversation-1', title: '照护劳动研究', created_at: research.created_at, updated_at: research.updated_at, turn_count: 0, turns: [] })
      if (path === '/api/agent/conversations') return json({ items: [], next_cursor: null })
      return json({}, 404)
    }))

    render(
      <MemoryRouter initialEntries={['/research/materials?task_id=task-1&material_id=material-1']}>
        <LocationProbe />
        <ResearchMaterialsPage userId="user-1" />
      </MemoryRouter>,
    )

    expect(await screen.findByText('/research/task-1/workspace/materials?material_id=material-1')).toBeVisible()
  })
})

describe('research material style boundaries', () => {
  const source = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const page = 'app/research/ResearchMaterialsPage.tsx'
  const course = 'app/courses/CoursesPageView.tsx'
  const compatibility = 'research-materials-page.css'
  const workbench = 'research-materials-workbench.css'
  const styles = (name: string) => parse(readFileSync(join(source, 'app/research', name), 'utf8'))

  it('loads the workbench presentation only with the materials route', () => {
    const importers = (name: string) => globSync(['**/*.tsx', '**/*.ts', '**/*.css'], { cwd: source })
      .filter((file) => !/\.test\.[^/]+$/.test(file))
      .filter((file) => {
        const text = readFileSync(join(source, file), 'utf8')
        return [...text.matchAll(/(?:import\s*\(?|@import\s+)["']([^"']+)["']/g)]
          .some((match) => match[1].endsWith('/' + name))
      })
      .map((file) => file.replaceAll('\\', '/'))
      .sort()
    expect(importers(workbench)).toEqual([page])
    expect(importers(compatibility)).toEqual([course, page])
  })

  it('keeps project-only rules out of the course style owner and consumes semantic theme roles', () => {
    const common = styles(compatibility)
    const local = styles(workbench)
    const selectors = (sheet: ReturnType<typeof styles>) => {
      const values: string[] = []
      sheet.walkRules((rule) => { values.push(...rule.selectors) })
      return values
    }
    const commonSelectors = selectors(common)
    const localSelectors = selectors(local)
    const projectOnly = /research-project-card|research-library-bot|research-hub__(?:tabs|filters)|material-files__(?:upload-anchor|actions)/
    expect(commonSelectors.filter((selector) => projectOnly.test(selector))).toEqual([])
    for (const selector of ['.research-project-card', '.research-library-bot', '.research-hub__tabs', '.research-hub__filters', '.material-files__actions button']) {
      expect(localSelectors).toContain(selector)
    }
    for (const selector of ['.research-hub__toolbar', '.research-hub__search', '.research-hub__new', '.research-hub__notice', '.material-files table']) {
      expect(commonSelectors).toContain(selector)
      expect(localSelectors).not.toContain(selector)
    }
    const localPalette: string[] = []
    for (const sheet of [common, local]) {
      sheet.walkDecls((declaration) => {
        if (/var\(\s*--(?:app-(?!focus\b)|sans\b|serif\b)/.test(declaration.value)) localPalette.push(declaration.value)
      })
    }
    // App-shell focus is the one differently colored legacy role; keep it.
    expect(localPalette).toEqual([])
  })
})

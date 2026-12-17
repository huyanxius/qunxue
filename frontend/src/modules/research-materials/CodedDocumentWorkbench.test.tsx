import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CodedDocumentWorkbench } from './CodedDocumentWorkbench'
import type { AnalysisAnnotation, AnalysisCode } from './researchAnalysisModel'
import type { ResearchMaterial, ResearchMaterialSegment } from './researchMaterialsModel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const material: ResearchMaterial = {
  materialId: 'material-1',
  taskId: 'task-1',
  filename: '访谈-01.txt',
  mediaType: 'text/plain',
  sizeBytes: 120,
  status: 'ready',
  version: 1,
  parseVersion: 1,
  segmentCount: 1,
  updatedAt: '2026-09-04T00:00:00Z',
  errorCode: null,
  materialKind: 'interview_transcript',
}

const segment: ResearchMaterialSegment = {
  segmentId: 'segment-1',
  materialId: 'material-1',
  parseId: 'parse-1',
  ordinal: 0,
  kind: 'paragraph',
  text: '家庭成员重新分配了照护责任。',
  locator: {
    blockIndex: null,
    charEnd: 15,
    charStart: 0,
    headingPath: ['访谈'],
    lineEnd: 1,
    lineStart: 1,
    page: null,
    paragraph: 1,
  },
}

const annotation: AnalysisAnnotation = {
  annotation_id: 'annotation-1',
  annotation_kind: 'descriptive',
  case_label: null,
  created_at: '2026-09-04T00:00:00Z',
  locator: { block_index: null, char_end: 15, char_start: 0, line_end: 1, line_start: 1, page: null, paragraph: 1, section_path: ['访谈'] },
  material_id: 'material-1',
  note: '责任发生变化',
  observed_at: null,
  parse_id: 'parse-1',
  quote: '重新分配了照护责任',
  quote_end: 12,
  quote_hash: 'a'.repeat(64),
  quote_start: 4,
  reflection: null,
  segment_content_hash: 'b'.repeat(64),
  segment_id: 'segment-1',
  source_available: true,
  task_id: 'task-1',
  unavailable_reason: null,
}

const code: AnalysisCode = {
  agent_run_id: null,
  agent_turn_id: null,
  annotation_ids: ['annotation-1'],
  code_id: 'code-1',
  conversation_id: null,
  created_at: '2026-09-04T00:00:00Z',
  decided_at: null,
  decision_reason: null,
  definition: '责任安排发生变化',
  label: '照护责任重组',
  rationale: '原文明确描述重新分配',
  source: 'researcher',
  status: 'confirmed',
  task_id: 'task-1',
  tool_call_id: null,
  version: 1,
}

function reader(extra: Partial<React.ComponentProps<typeof CodedDocumentWorkbench>> = {}) {
  return (
    <CodedDocumentWorkbench
      material={material}
      segments={[segment]}
      allSegments={[segment]}
      totalSegmentCount={1}
      headings={[]}
      selectedSegmentId={null}
      detailLoading={false}
      note={null}
      outlineOpen
      searchOpen={false}
      query=""
      matchCount={1}
      page={0}
      pageCount={1}
      annotations={[annotation]}
      codes={[code]}
      registerSegment={vi.fn()}
      onBack={vi.fn()}
      onToggleOutline={vi.fn()}
      onToggleSearch={vi.fn()}
      onQueryChange={vi.fn()}
      onOpenArchive={vi.fn()}
      onSelectSegment={vi.fn()}
      onTextSelection={vi.fn()}
      onPageChange={vi.fn()}
      {...extra}
    />
  )
}

function renderReader(extra: Partial<React.ComponentProps<typeof CodedDocumentWorkbench>> = {}) {
  return render(reader(extra))
}

function motionPreference(initial: boolean) {
  const media = Object.assign(new EventTarget(), { matches: initial })
  vi.stubGlobal('matchMedia', vi.fn((query: string) => (
    query === '(prefers-reduced-motion: reduce)' ? media : { matches: false }
  )))
  return (matches: boolean) => act(() => {
    media.matches = matches
    media.dispatchEvent(new Event('change'))
  })
}

function startRetrievedJump() {
  const onLocateSegment = vi.fn()
  const { rerender } = renderReader({ onLocateSegment })
  const target = screen.getByRole('button', { name: /定位到访谈/ }).closest('[data-segment-id]')
  expect(target).not.toBeNull()
  const scrollIntoView = vi.fn()
  Object.defineProperty(target!, 'scrollIntoView', { value: scrollIntoView })

  fireEvent.click(screen.getByRole('button', { name: /检索/ }))
  const retrieved = screen.getByRole('complementary', { name: '检索编码片段' })
  fireEvent.click(within(retrieved).getByRole('button', { name: /访谈/ }))
  expect(onLocateSegment).toHaveBeenCalledExactlyOnceWith(segment)
  expect(scrollIntoView).not.toHaveBeenCalled()

  const commitSelection = () => {
    rerender(reader({ onLocateSegment, selectedSegmentId: segment.segmentId }))
    expect(target).toHaveAttribute('aria-current', 'location')
    expect(screen.getByRole('complementary', { name: '编码证据检查器' })).toBeVisible()
  }

  return { scrollIntoView, commitSelection }
}

describe('coded document workbench', () => {
  it('opens the evidence inspector from a coding stripe', () => {
    renderReader()
    fireEvent.click(screen.getByRole('button', { name: '照护责任重组 · 已确认' }))
    const inspector = screen.getByRole('complementary', { name: '编码证据检查器' })
    expect(within(inspector).getByText('重新分配了照护责任')).toBeVisible()
    expect(within(inspector).getByText('责任发生变化')).toBeVisible()
  })

  it('opens retrieved segments as a source-linked result view', () => {
    renderReader()
    fireEvent.click(screen.getByRole('button', { name: /检索/ }))
    const retrieved = screen.getByRole('complementary', { name: '检索编码片段' })
    expect(within(retrieved).getByText('检索编码片段')).toBeVisible()
    expect(within(retrieved).getByText('重新分配了照护责任')).toBeVisible()
  })

  it.each([
    { reduce: true, behavior: 'instant' },
    { reduce: false, behavior: 'smooth' },
  ])('uses $behavior for a retrieved jump with reduce=$reduce', ({ reduce, behavior }) => {
    motionPreference(reduce)
    const jump = startRetrievedJump()

    jump.commitSelection()

    expect(jump.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ behavior, block: 'center' })
  })

  it('applies a live preference at the next committed jump without scrolling on the change itself', () => {
    const setReducedMotion = motionPreference(false)
    const jump = startRetrievedJump()

    setReducedMotion(true)
    expect(jump.scrollIntoView).not.toHaveBeenCalled()

    jump.commitSelection()
    expect(jump.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ behavior: 'instant', block: 'center' })

    setReducedMotion(false)
    expect(jump.scrollIntoView).toHaveBeenCalledTimes(1)
  })
})


it('keeps the document and Agent draft mounted while switching the integrated inspector', () => {
  renderReader({
    agentPanel: <textarea aria-label="Agent 草稿" defaultValue="比较这两段" />,
    analysisPanel: <div>当前研究的代码本</div>,
  })
  fireEvent.click(screen.getByRole('tab', { name: 'Agent' }))
  const draft = screen.getByRole('textbox', { name: 'Agent 草稿' })
  fireEvent.change(draft, { target: { value: '保留我的编码讨论' } })
  fireEvent.click(screen.getByRole('tab', { name: '分析' }))
  expect(screen.getByText('当前研究的代码本')).toBeVisible()
  expect(screen.getByLabelText('Agent 草稿')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('tab', { name: 'Agent' }))
  expect(draft).toHaveValue('保留我的编码讨论')
  expect(screen.getByRole('region', { name: '材料阅读台' })).toBeVisible()
})

it.each([
  { from: '证据', platformKey: { ctrlKey: true } },
  { from: '分析', platformKey: { ctrlKey: true } },
  { from: 'Agent', platformKey: { metaKey: true } },
])('opens keyboard retrieval from $from without remounting either draft', ({ from, platformKey }) => {
  renderReader({
    agentPanel: <textarea aria-label="Agent 草稿" />,
    analysisPanel: <textarea aria-label="分析备忘草稿" />,
  })
  const tabs = within(screen.getByRole('tablist', { name: '编码协作工具' }))
  const evidence = tabs.getByRole('tab', { name: '证据' })
  fireEvent.click(tabs.getByRole('tab', { name: '分析' }))
  const analysisDraft = screen.getByRole('textbox', { name: '分析备忘草稿' })
  fireEvent.change(analysisDraft, { target: { value: '未提交的分析备忘' } })
  fireEvent.click(tabs.getByRole('tab', { name: 'Agent' }))
  const agentDraft = screen.getByRole('textbox', { name: 'Agent 草稿' })
  fireEvent.change(agentDraft, { target: { value: '未发送的编码讨论' } })

  const launchTab = tabs.getByRole('tab', { name: from })
  fireEvent.click(launchTab)
  act(() => { launchTab.focus() })
  fireEvent.keyDown(launchTab, { key: 'R', shiftKey: true, ...platformKey })
  expect(evidence).toHaveAttribute('aria-selected', 'true')
  expect(evidence).toHaveFocus()
  expect(screen.getByText('检索编码片段', { exact: true })).toBeVisible()
  expect(screen.getByLabelText('分析备忘草稿')).toBe(analysisDraft)
  expect(screen.getByLabelText('Agent 草稿')).toBe(agentDraft)
  expect(analysisDraft).toHaveValue('未提交的分析备忘')
  expect(agentDraft).toHaveValue('未发送的编码讨论')
  fireEvent.click(screen.getByRole('button', { name: '关闭检索结果' }))
  expect(screen.queryByText('检索编码片段', { exact: true })).not.toBeInTheDocument()
  const list = screen.getByRole('tablist', { name: '编码协作工具' })
  act(() => { tabs.getByRole('tab', { name: 'Agent' }).focus() })
  const toolbar = screen.getByTitle('检索编码片段（⌘⇧R）')
  act(() => { toolbar.focus() })
  fireEvent.click(toolbar)
  expect(toolbar).toHaveFocus()
  expect(list).toHaveAttribute('tabindex', '-1')
  expect(tabs.getAllByRole('tab').filter((tab) => tab.tabIndex === 0)).toEqual([evidence])
  expect(tabs.getByRole('tab', { name: 'Agent' })).toHaveAttribute('tabindex', '-1')
  expect(screen.getByText('检索编码片段', { exact: true })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '关闭检索结果' }))
  expect(screen.getByLabelText('Agent 草稿')).toBe(agentDraft)
  expect(screen.getByLabelText('分析备忘草稿')).toBe(analysisDraft)
})

it('shows already-selected evidence on another explicit inspect command', () => {
  const locate = vi.fn()
  renderReader({ onLocateSegment: locate, agentPanel: <textarea aria-label="Agent 草稿" />, analysisPanel: <div>分析面板</div> })
  const tabs = within(screen.getByRole('tablist', { name: '编码协作工具' }))
  const evidence = tabs.getByRole('tab', { name: '证据' })
  const stripe = screen.getByRole('button', { name: '照护责任重组 · 已确认' })
  fireEvent.click(stripe)
  expect(evidence).toHaveAttribute('aria-selected', 'true')

  for (const contextEvent of [{ button: 2, clientX: 25, clientY: 19 }, { button: 0, detail: 0 }]) {
    fireEvent.click(tabs.getByRole('tab', { name: 'Agent' }))
    expect(evidence).toHaveAttribute('aria-selected', 'false')
    fireEvent.contextMenu(stripe, contextEvent)
    fireEvent.click(screen.getByRole('menuitem', { name: '查看证据' }))
    expect(evidence).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('重新分配了照护责任', { exact: true, selector: '.qx-inspector__quote blockquote' })).toBeVisible()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '关闭编码证据' }))
    expect(screen.queryByText('重新分配了照护责任', { exact: true, selector: '.qx-inspector__quote blockquote' })).not.toBeInTheDocument()
  }
  expect(locate).toHaveBeenCalledTimes(3)
  expect(locate).toHaveBeenLastCalledWith(segment)
})

it('keeps chapter selection independent of the collaboration tabs', () => {
  const onSelectSegment = vi.fn()
  const heading = { ...segment, kind: 'heading' as const, text: '访谈第一章' }
  renderReader({
    headings: [{ segment: heading, label: heading.text }],
    onSelectSegment,
    agentPanel: <textarea aria-label="Agent 草稿" defaultValue="保留讨论" />,
    analysisPanel: <div>分析面板</div>,
  })
  const tabs = within(screen.getByRole('tablist', { name: '编码协作工具' }))
  fireEvent.click(tabs.getByRole('tab', { name: 'Agent' }))
  const draft = screen.getByRole('textbox', { name: 'Agent 草稿' })
  fireEvent.click(screen.getByRole('button', { name: heading.text }))
  expect(onSelectSegment).toHaveBeenCalledExactlyOnceWith(heading)
  expect(tabs.getByRole('tab', { name: 'Agent' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('textbox', { name: 'Agent 草稿' })).toBe(draft)
})

it('does not capture retrieval keys while an unrelated editable region has focus', () => {
  render(<>
    <textarea aria-label="独立编辑区" defaultValue="另一个工作区的文本" />
    {reader({ agentPanel: <div>Agent 对话内容</div>, analysisPanel: <div>分析面板</div> })}
  </>)
  const list = within(screen.getByRole('tablist', { name: '编码协作工具' }))
  fireEvent.click(list.getByRole('tab', { name: '分析' }))
  const outside = screen.getByRole('textbox', { name: '独立编辑区' })
  act(() => { outside.focus() })
  expect(fireEvent.keyDown(outside, { key: 'R', ctrlKey: true, shiftKey: true })).toBe(true)
  expect(outside).toHaveFocus()
  expect(outside).toHaveValue('另一个工作区的文本')
  expect(list.getByRole('tab', { name: '分析' })).toHaveAttribute('aria-selected', 'true')
  fireEvent.click(list.getByRole('tab', { name: '证据' }))
  expect(screen.queryByText('检索编码片段', { exact: true })).not.toBeInTheDocument()
})

it('automatically selects the focused collaboration tab with arrows, Home and End', async () => {
  renderReader({ agentPanel: <div>Agent 对话内容</div>, analysisPanel: <div>分析面板</div> })
  const list = within(screen.getByRole('tablist', { name: '编码协作工具' }))
  const evidence = list.getByRole('tab', { name: '证据' })
  const analysis = list.getByRole('tab', { name: '分析' })
  const agent = list.getByRole('tab', { name: 'Agent' })
  act(() => { evidence.focus() })
  expect(list.getAllByRole('tab').filter((button) => button.tabIndex === 0)).toHaveLength(1)
  fireEvent.keyDown(evidence, { key: 'ArrowRight' })
  await waitFor(() => {
    expect(analysis).toHaveFocus()
    expect(analysis).toHaveAttribute('aria-selected', 'true')
  })
  fireEvent.keyDown(analysis, { key: 'End' })
  await waitFor(() => expect(agent).toHaveFocus())
  expect(agent).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(agent, { key: 'Home' })
  await waitFor(() => expect(evidence).toHaveFocus())
  expect(evidence).toHaveAttribute('aria-selected', 'true')
  expect(list.getAllByRole('tab').filter((button) => button.tabIndex === 0)).toHaveLength(1)
})

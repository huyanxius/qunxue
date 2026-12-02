import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { KnowledgeGraph, ObsidianKnowledgeGraph } from './index'

const runtime = vi.hoisted(() => {
  let releaseClassic!: () => void
  const classicReady = new Promise<void>((resolve) => { releaseClassic = resolve })
  return {
    loadClassic: vi.fn(),
    loadObsidian: vi.fn(),
    releaseClassic,
    classicReady,
  }
})

vi.mock('./KnowledgeGraph', async () => {
  runtime.loadClassic()
  await runtime.classicReady
  return {
    KnowledgeGraph: ({ onSelectKnowledge }: { onSelectKnowledge: (id: string) => void }) => (
      <button type="button" onClick={() => onSelectKnowledge('D1:C001')}>知识节点</button>
    ),
  }
})

vi.mock('./ObsidianKnowledgeGraph', () => {
  runtime.loadObsidian()
  throw new Error('Graph chunk unavailable')
})

const projection = { releaseId: 'release-test', nodes: [], edges: [] }

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('loads only the mounted renderer and forwards selection after loading', async () => {
  expect(runtime.loadClassic).not.toHaveBeenCalled()
  expect(runtime.loadObsidian).not.toHaveBeenCalled()

  const onSelectKnowledge = vi.fn()
  const graph = render(<KnowledgeGraph projection={projection} onSelectKnowledge={onSelectKnowledge} />)
  expect(screen.getByRole('status')).toHaveTextContent('正在加载图谱画布')
  expect(screen.queryByRole('button', { name: '知识节点' })).not.toBeInTheDocument()

  await act(async () => { runtime.releaseClassic() })
  fireEvent.click(await screen.findByRole('button', { name: '知识节点' }))
  expect(onSelectKnowledge).toHaveBeenCalledWith('D1:C001')
  expect(runtime.loadClassic).toHaveBeenCalledTimes(1)
  expect(runtime.loadObsidian).not.toHaveBeenCalled()

  graph.unmount()
  render(<KnowledgeGraph projection={projection} onSelectKnowledge={onSelectKnowledge} />)
  expect(await screen.findByRole('button', { name: '知识节点' })).toBeVisible()
  expect(runtime.loadClassic).toHaveBeenCalledTimes(1)
})

it('contains a failed module import inside the graph and leaves the sibling usable', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const search = vi.fn()
  render(<>
    <ObsidianKnowledgeGraph projection={projection} onSelectKnowledge={vi.fn()} />
    <button type="button" onClick={search}>继续搜索知识</button>
  </>)
  const fallback = await screen.findByRole('alert')
  expect(within(fallback).getByRole('heading')).toHaveTextContent('图谱画布暂时无法加载')
  expect(fallback).toHaveTextContent('请刷新浏览器后重试')
  expect(within(fallback).queryByRole('button')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '继续搜索知识' }))
  expect(search).toHaveBeenCalledOnce()
  expect(runtime.loadObsidian).toHaveBeenCalledTimes(1)
})

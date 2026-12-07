import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import type { ResearchCanvasProjection } from '../../modules/research-workspace'
import { ResearchMapCanvas } from './ResearchMapCanvas'

const loader = vi.hoisted(() => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => { finish = resolve })
  return { pending, finish, started: vi.fn() }
})

vi.mock('./ResearchMapGraph', async () => {
  loader.started()
  await loader.pending
  return { ResearchMapGraph: ({ visible }: { visible: boolean }) => visible ? <div>合成地图</div> : null }
})

const empty: ResearchCanvasProjection = { status: 'empty', question: '', nodes: [], edges: [] }
const populated: ResearchCanvasProjection = {
  ...empty,
  status: 'ready',
  nodes: [{ id: 'node', kind: 'document', title: '合成文稿', status: 'developing', provenance: 'user', citationIds: [] }],
}

function focused() {
  return <ResearchMapCanvas projection={populated} expandedNodeContent={{ node: <input aria-label="文稿" defaultValue="草稿" /> }} />
}

it('loads graph code only for the graph, and keeps a focused draft mounted during the load', async () => {
  const { rerender } = render(<ResearchMapCanvas projection={empty} idleActions={<button>选择材料</button>} />)
  expect(screen.getByRole('button', { name: '选择材料' })).toBeVisible()
  expect(loader.started).not.toHaveBeenCalled()

  rerender(focused())
  expect(screen.getByRole('textbox', { name: '文稿' })).toHaveValue('草稿')
  expect(loader.started).not.toHaveBeenCalled()

  rerender(<ResearchMapCanvas projection={populated} />)
  expect(screen.getByText('正在打开研究地图…')).toBeVisible()
  await vi.waitFor(() => expect(loader.started).toHaveBeenCalledTimes(1))
  rerender(focused())
  const draft = screen.getByRole('textbox', { name: '文稿' })
  fireEvent.change(draft, { target: { value: '刚输入的一句' } })
  await act(async () => loader.finish())
  expect(screen.getByRole('textbox', { name: '文稿' })).toBe(draft)
  expect(draft).toHaveValue('刚输入的一句')
  expect(screen.queryByText('合成地图')).not.toBeInTheDocument()
  rerender(<ResearchMapCanvas projection={populated} />)
  expect(await screen.findByText('合成地图')).toBeVisible()
})

import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import type { ResearchCanvasProjection } from '../../modules/research-workspace'
import { ResearchMapCanvas } from './ResearchMapCanvas'

vi.mock('./ResearchMapGraph', () => { throw new Error('Synthetic graph module load failure') })

const empty: ResearchCanvasProjection = { status: 'empty', question: '', nodes: [], edges: [] }
const populated: ResearchCanvasProjection = {
  ...empty,
  status: 'ready',
  nodes: [{ id: 'node', kind: 'document', title: '合成文稿', status: 'developing', provenance: 'user', citationIds: [] }],
}

it('keeps the failed graph notice out of a new empty research workspace in the same tab', async () => {
  const { rerender } = render(<ResearchMapCanvas projection={populated} />)
  const failure = '研究地图暂时无法加载'
  expect(await screen.findByText(failure)).toBeVisible()
  rerender(<ResearchMapCanvas projection={empty} idleActions={<button>选择材料</button>} />)
  expect(screen.getByLabelText('空白研究画布')).toBeVisible()
  expect(screen.getByRole('button', { name: '选择材料' })).toBeVisible()
  expect(screen.queryByText(failure)).not.toBeInTheDocument()
})

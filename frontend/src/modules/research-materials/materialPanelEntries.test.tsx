import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MaterialReaderViewProps } from './MaterialReaderView'
import { MaterialReaderView } from './index'

const stub = vi.hoisted(() => ({ load: vi.fn(), seen: vi.fn() }))
vi.mock('./MaterialReaderView', () => {
  stub.load()
  return {
    MaterialReaderView(props: MaterialReaderViewProps) {
      stub.seen(props)
      return <h2>Standalone compatibility reader</h2>
    },
  }
})

afterEach(cleanup)

describe('private coded reader compatibility export', () => {
  it('does not evaluate private workbench until rendering the public entry, preserving all supplied props', async () => {
    const original: MaterialReaderViewProps = {
      material: { materialId: 'fixture', } as MaterialReaderViewProps['material'],
      segments: [], headings: [], totalSegmentCount: 0, selectedSegmentId: null, detailLoading: false,
      note: null, outlineOpen: false, searchOpen: false, query: '', matchCount: 0, page: 0, pageCount: 1,
      workspaceNavigation: <nav aria-label="fixture">Fixture nav</nav>,
      registerSegment: vi.fn(), onBack: vi.fn(), onToggleOutline: vi.fn(), onToggleSearch: vi.fn(),
      onQueryChange: vi.fn(), onOpenArchive: vi.fn(), onSelectSegment: vi.fn(), onTextSelection: vi.fn(), onPageChange: vi.fn(),
    }
    expect(stub.load).not.toHaveBeenCalled()
    render(<MaterialReaderView {...original} />)
    expect(screen.getByRole('navigation', { name: 'fixture' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Standalone compatibility reader' })).toBeInTheDocument()
    expect(stub.load).toHaveBeenCalledOnce()
    expect(stub.seen.mock.calls.at(-1)?.[0]).toEqual(original)
  })
})

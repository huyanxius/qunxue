import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  cleanup()
  vi.doUnmock('./ResearchDocumentWorkbench')
  vi.resetModules()
})

describe('deferred research document center', () => {
  it('loads only on first mount and leaves the existing shell visible', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const load = vi.fn(async () => {
      await held
      return { ResearchDocumentWorkbench: ({ initialDocumentId }: { initialDocumentId: string }) => (
        <article aria-label="测试文稿">{initialDocumentId}</article>
      ) }
    })
    vi.doMock('./ResearchDocumentWorkbench', load)
    const { ResearchDocumentCenter } = await import('./ResearchDocumentCenter')
    expect(load).not.toHaveBeenCalled()
    render(<><nav aria-label="现有研究工具" /><ResearchDocumentCenter initialDocumentId="doc-2" /></>)
    expect(screen.getByRole('navigation', { name: '现有研究工具' })).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent('正在打开研究文稿…')
    expect(screen.queryByRole('article', { name: '测试文稿' })).not.toBeInTheDocument()
    await act(async () => release())
    expect(await screen.findByRole('article', { name: '测试文稿' })).toHaveTextContent('doc-2')
    expect(screen.queryByText('正在打开研究文稿…')).not.toBeInTheDocument()
    expect(load).toHaveBeenCalledOnce()
  })

  it('keeps navigation available and focuses real reload when the first chunk fails', async () => {
    vi.doMock('./ResearchDocumentWorkbench', async () => { throw new Error('Synthetic chunk fetch failure') })
    const { ResearchDocumentCenter } = await import('./ResearchDocumentCenter')
    render(<><nav aria-label="现有研究工具" /><ResearchDocumentCenter /></>)
    const retry = await screen.findByRole('button', { name: '重新加载页面' })
    expect(screen.getByRole('alert')).toHaveTextContent('已保存的文稿仍然保留')
    expect(retry).toHaveFocus()
    expect(screen.getByRole('navigation', { name: '现有研究工具' })).toBeVisible()
  })
})

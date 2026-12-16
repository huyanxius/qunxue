import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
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

it('shows the English opening state without preloading the writing editor', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const load = vi.fn(async () => {
    await held
    return { ResearchDocumentWorkbench: ({ initialDocumentId }: { initialDocumentId: string }) => (
      <article>{initialDocumentId}</article>
    ) }
  })
  vi.doMock('./ResearchDocumentWorkbench', load)
  const { AppLocaleContext } = await import('../../i18n/appLocale')
  const { ResearchDocumentCenter } = await import('./ResearchDocumentCenter')
  expect(load).not.toHaveBeenCalled()
  render(<AppLocaleContext.Provider value={{ locale: 'en-US', setLocale: () => {}, text: (_zh, en) => en }}>
    <nav aria-label="Project tools" /><ResearchDocumentCenter initialDocumentId="original-research-document" />
  </AppLocaleContext.Provider>)
  expect(screen.getByRole('navigation', { name: 'Project tools' })).toBeVisible()
  expect(screen.getByRole('status')).toHaveTextContent('Opening the research document…')
  expect(screen.queryByRole('article')).not.toBeInTheDocument()
  await act(async () => release())
  expect(await screen.findByRole('article')).toHaveTextContent('original-research-document')
  expect(load).toHaveBeenCalledOnce()
})

it('changes the failure instructions with the locale without requesting the failed chunk again or losing retry focus', async () => {
  const load = vi.fn(async () => { throw new Error('Synthetic chunk fetch failure') })
  vi.doMock('./ResearchDocumentWorkbench', load)
  const { AppLocaleContext } = await import('../../i18n/appLocale')
  const { ResearchDocumentCenter } = await import('./ResearchDocumentCenter')
  const view = (locale: 'en-US' | 'zh-CN') => (
    <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
      <nav aria-label="Project tools" /><ResearchDocumentCenter />
    </AppLocaleContext.Provider>
  )
  const { rerender } = render(view('en-US'))
  const retry = await screen.findByRole('button', { name: 'Reload page' })
  expect(screen.getByRole('heading', { name: 'Couldn’t open the research document' })).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Your saved document is still there. Reload this page or use another research tool.',
  )
  expect(retry).toHaveFocus()
  expect(screen.getByRole('navigation', { name: 'Project tools' })).toBeVisible()
  rerender(view('zh-CN'))
  expect(screen.getByRole('button', { name: '重新加载页面' })).toBe(retry)
  expect(screen.getByRole('heading', { name: '研究文稿暂时打不开' })).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent('已保存的文稿仍然保留。可以重新加载当前页面，或先使用其他研究工具。')
  expect(retry).toHaveFocus()
  expect(load).toHaveBeenCalledOnce()
})

it('contains a loaded workbench failure, preserves sibling input and returns keyboard focus after retry', async () => {
  const diagnosis = vi.spyOn(console, 'error').mockImplementation(() => {})
  let failed = false
  vi.doMock('./ResearchDocumentWorkbench', () => ({
    ResearchDocumentWorkbench: function StubWorkbench() {
      const [, update] = useState(0)
      if (failed) throw new Error('Synthetic workbench render failure')
      return <button type="button" onClick={() => { failed = true; update((value) => value + 1) }}>触发合成异常</button>
    },
  }))
  try {
    const { ResearchDocumentCenter } = await import('./ResearchDocumentCenter')
    function Workspace() {
      const region = useRef<HTMLElement | null>(null)
      return <>
        <nav aria-label="研究中心工具" />
        <textarea aria-label="同项目 Agent 草稿" />
        <section aria-label="文稿区" ref={region} tabIndex={-1}>
          <ResearchDocumentCenter initialDocumentId="test-doc" recoveryScope="test-project" returnFocusRef={region} />
        </section>
      </>
    }
    render(<Workspace />)
    const draft = screen.getByRole('textbox', { name: '同项目 Agent 草稿' })
    fireEvent.change(draft, { target: { value: '需要保留的合成草稿' } })
    fireEvent.click(await screen.findByRole('button', { name: '触发合成异常' }))
    const retry = await screen.findByRole('button', { name: '重试文稿区' })
    expect(retry).toHaveFocus()
    expect(screen.queryByRole('button', { name: '重新加载页面' })).toBeNull()
    expect(screen.getByRole('navigation', { name: '研究中心工具' })).toBeVisible()
    expect(screen.getByRole('textbox', { name: '同项目 Agent 草稿' })).toBe(draft)
    failed = false
    fireEvent.click(retry)
    expect(await screen.findByRole('button', { name: '触发合成异常' })).toBeVisible()
    expect(screen.getByRole('region', { name: '文稿区' })).toHaveFocus()
    expect(draft).toHaveValue('需要保留的合成草稿')
  } finally {
    diagnosis.mockRestore()
  }
})

it('opens a different document in the same project after a render failure without remounting a healthy workbench', async () => {
  const diagnosis = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.doMock('./ResearchDocumentWorkbench', () => ({
    ResearchDocumentWorkbench: function StubWorkbench({ initialDocumentId }: { initialDocumentId: string }) {
      const [seed] = useState(initialDocumentId)
      if (initialDocumentId === 'unavailable-doc') throw new Error('Synthetic workbench render failure')
      return <article>{initialDocumentId} / {seed}</article>
    },
  }))
  try {
    const { ResearchDocumentCenter } = await import('./ResearchDocumentCenter')
    const view = (id: string) => <ResearchDocumentCenter initialDocumentId={id} recoveryScope="test-project" />
    const { rerender } = render(view('unavailable-doc'))
    expect(await screen.findByRole('button', { name: '重试文稿区' })).toBeVisible()
    rerender(view('other-doc'))
    expect(await screen.findByRole('article')).toHaveTextContent('other-doc / other-doc')
    rerender(view('third-doc'))
    expect(screen.getByRole('article')).toHaveTextContent('third-doc / other-doc')
  } finally {
    diagnosis.mockRestore()
  }
})

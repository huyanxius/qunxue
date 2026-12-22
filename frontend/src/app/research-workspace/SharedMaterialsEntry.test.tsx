import { Suspense } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  cleanup()
  vi.doUnmock('./SharedMaterialsPilot')
  vi.resetModules()
})

describe('deferred materials workspace entry', () => {
  it('loads on first use without changing the selected material or hiding project navigation', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const load = vi.fn(async () => {
      await held
      return { default: ({ initialMaterialId, initialParseId, initialSegmentId }: {
        initialMaterialId?: string
        initialParseId?: string
        initialSegmentId?: string
      }) => <output aria-label="loaded materials">{initialMaterialId}:{initialParseId}:{initialSegmentId}</output> }
    })
    vi.doMock('./SharedMaterialsPilot', load)
    const { SharedMaterialsEntry } = await import('./SharedMaterialsEntry')
    expect(load).not.toHaveBeenCalled()
    render(<>
      <nav aria-label="Project tools" />
      <Suspense fallback={<span>Loading materials</span>}>
        <SharedMaterialsEntry
          taskId="task"
          initialMaterialId="material"
          initialParseId="parse"
          initialSegmentId="segment"
        />
      </Suspense>
    </>)
    expect(screen.getByRole('navigation', { name: 'Project tools' })).toBeVisible()
    expect(screen.getByText('Loading materials')).toBeVisible()
    await act(async () => release())
    expect(await screen.findByLabelText('loaded materials')).toHaveTextContent('material:parse:segment')
    expect(load).toHaveBeenCalledOnce()
  })

  it('contains a rejected import, keeps coding navigation, and names and focuses a real reload', async () => {
    const load = vi.fn(async () => { throw new Error('Synthetic chunk fetch failure') })
    vi.doMock('./SharedMaterialsPilot', load)
    const { AppLocaleContext } = await import('../../i18n/appLocale')
    const { SharedMaterialsEntry } = await import('./SharedMaterialsEntry')
    const view = (locale: 'zh-CN' | 'en-US') => (
      <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'zh-CN' ? zh : en }}>
        <Suspense fallback={null}>
          <SharedMaterialsEntry
            taskId="task"
            workspaceNavigation={<nav aria-label="Coding tools"><a href="/research/materials">Material library</a></nav>}
          />
        </Suspense>
      </AppLocaleContext.Provider>
    )
    const { rerender } = render(view('en-US'))
    const reload = await screen.findByRole('button', { name: 'Reload page' })
    await waitFor(() => expect(reload).toHaveFocus())
    expect(screen.getByRole('heading', { name: 'Couldn’t open the materials workspace' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Material library' })).toHaveAttribute('href', '/research/materials')
    expect(screen.queryByText('Synthetic chunk fetch failure')).not.toBeInTheDocument()
    rerender(view('zh-CN'))
    expect(screen.getByRole('button', { name: '重新加载页面' })).toBe(reload)
    expect(screen.getByRole('heading', { name: '材料工作区暂时打不开' })).toBeVisible()
    expect(reload).toHaveFocus()
    expect(load).toHaveBeenCalledOnce()
  })

  it('leaves a loaded component render error to the route’s existing boundary', async () => {
    const load = vi.fn(async () => ({
      default: () => { throw new Error('Synthetic render error') },
    }))
    vi.doMock('./SharedMaterialsPilot', load)
    const { RecoveryBoundary } = await import('../../ui/RecoveryBoundary')
    const { SharedMaterialsEntry } = await import('./SharedMaterialsEntry')
    const onError = vi.fn()
    render(<RecoveryBoundary onError={onError} renderFallback={() => <span>Existing route recovery</span>}>
      <Suspense fallback={null}><SharedMaterialsEntry taskId="task" /></Suspense>
    </RecoveryBoundary>)
    expect(await screen.findByText('Existing route recovery')).toBeVisible()
    expect(onError).toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '重新加载页面' })).not.toBeInTheDocument()
  })
})

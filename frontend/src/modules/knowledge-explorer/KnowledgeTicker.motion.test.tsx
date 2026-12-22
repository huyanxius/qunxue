import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useReducedMotion } from '../../styles/useReducedMotion'
import { KnowledgeTicker } from './KnowledgePreview'
import type { KnowledgeEntryDetail } from './types'

const releaseId = 'motion-fixture'
const entry: KnowledgeEntryDetail = {
  knowledgeId: 'D1:C001',
  knowledgeReleaseId: releaseId,
  contentVersion: 1,
  title: '合成知识',
  content: '静态解释。',
  category: '合成分类',
  categoryId: 'C001',
  dimension: '合成维度',
  dimensionId: 'D1',
  directoryPath: [],
  reviewStatus: 'reviewed',
  aliases: [],
  sources: [],
  relations: [],
}

function MotionWitness() {
  return <output>{String(useReducedMotion())}</output>
}

function tickerFixture(initialReduced: boolean) {
  let reduced = initialReduced
  const mediaListeners = new Set<() => void>()
  const matchMedia = vi.fn(() => ({
    get matches() { return reduced },
    addEventListener: (_event: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_event: string, listener: () => void) => mediaListeners.delete(listener),
  }))
  vi.stubGlobal('matchMedia', matchMedia)
  const scrollListeners = new Set<EventListenerOrEventListenerObject>()
  const add = window.addEventListener.bind(window)
  const remove = window.removeEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    if (type === 'scroll') scrollListeners.add(listener)
    add(type, listener, options)
  })
  vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
    if (type === 'scroll') scrollListeners.delete(listener)
    remove(type, listener, options)
  })

  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('scrollY', 0)
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(['knowledge', 'home-preview'], { releaseId, entries: [entry] })
  client.setQueryData(['knowledge', 'ticker-detail', releaseId, entry.knowledgeId], entry)
  const view = render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <KnowledgeTicker />
        <MotionWitness />
      </QueryClientProvider>
    </StrictMode>,
  )
  const ticker = screen.getByRole('region', { name: /知识索引流/ })
  const track = ticker.querySelector<HTMLElement>('.knowledge-ticker__track')!
  Object.defineProperty(track, 'scrollWidth', { value: 1200 })
  const first = screen.getAllByRole('link', { name: entry.title })[0]
  const setReduced = (value: boolean) => act(() => {
    reduced = value
    mediaListeners.forEach((listener) => listener())
  })
  const scroll = (y: number) => {
    vi.stubGlobal('scrollY', y)
    fireEvent.scroll(window)
  }
  return { view, track, first, setReduced, scroll, scrollListeners, mediaListeners, fetch }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Foundation knowledge ticker motion', () => {
  it('stops scroll-driven work and preserves the focused explanation after live Reduce Motion', () => {
    const f = tickerFixture(false)
    f.scroll(100)
    expect(f.track.style.transform).toBe('translate3d(-320px, 0, 0)')
    act(() => f.first.focus())
    expect(f.first).toHaveFocus()
    const detail = screen.getByRole('complementary', { name: '合成知识知识解释' })

    f.setReduced(true)
    f.scroll(200)
    f.scroll(300)

    expect(f.scrollListeners.size).toBe(0)
    expect(f.track.style.transform).toBe('translate3d(-320px, 0, 0)')
    expect(f.first).toHaveFocus()
    expect(screen.getByRole('complementary', { name: '合成知识知识解释' })).toBe(detail)
    expect(f.mediaListeners.size).toBe(1)
    expect(f.fetch).not.toHaveBeenCalled()

    f.setReduced(false)
    expect(f.scrollListeners.size).toBe(1)
    f.scroll(325)
    expect(f.track.style.transform).toBe('translate3d(-400px, 0, 0)')
    expect(screen.queryByRole('complementary', { name: '合成知识知识解释' })).not.toBeInTheDocument()
    expect(f.first).toHaveAttribute('href', '/knowledge/D1%3AC001?knowledge_release_id=motion-fixture')
    f.view.unmount()
    expect(f.scrollListeners.size).toBe(0)
    expect(f.mediaListeners.size).toBe(0)
  })

  it('starts without a scroll listener in reduced mode and enables just one listener after live changes', () => {
    const f = tickerFixture(true)
    f.scroll(100)
    expect(f.scrollListeners.size).toBe(0)
    expect(f.track.style.transform).toBe('')
    f.setReduced(false)
    f.scroll(110)
    expect(f.track.style.transform).toBe('translate3d(-32px, 0, 0)')
    f.setReduced(true)
    f.scroll(130)
    f.setReduced(false)
    f.scroll(140)
    expect(f.track.style.transform).toBe('translate3d(-64px, 0, 0)')
    expect(f.scrollListeners.size).toBe(1)
    expect(f.mediaListeners.size).toBe(1)
    expect(f.fetch).not.toHaveBeenCalled()
    f.view.unmount()
    expect(f.scrollListeners.size).toBe(0)
    expect(f.mediaListeners.size).toBe(0)
  })
})

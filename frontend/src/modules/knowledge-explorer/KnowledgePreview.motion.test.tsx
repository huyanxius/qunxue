import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { KnowledgePreview } from './KnowledgePreview'
import type { KnowledgeEntryDetail } from './types'

const ownedStyles = [
  '--path-x', '--path-y', '--path-r', '--path-counter-r',
  '--path-scale', '--path-opacity', 'z-index', 'pointer-events',
]
const releaseId = 'release fixture/?'
const entries = Array.from({ length: 4 }, (_, index): KnowledgeEntryDetail => ({
  knowledgeId: `D1:C00${index + 1}`,
  contentVersion: 3,
  title: `合成知识 ${index + 1}`,
  content: '正文。',
  category: '合成分类',
  categoryId: 'C001',
  dimension: '合成维度',
  dimensionId: 'D1',
  directoryPath: [],
  reviewStatus: 'pending',
  knowledgeReleaseId: releaseId,
  aliases: [],
  sources: [],
  relations: [],
}))

function deckFixture(initialReduced: boolean) {
  let reduced = initialReduced
  const mediaListeners = new Set<() => void>()
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return reduced },
    addEventListener: (_event: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_event: string, listener: () => void) => mediaListeners.delete(listener),
  }))
  const setReduced = (value: boolean) => act(() => {
    reduced = value
    mediaListeners.forEach((listener) => listener())
  })

  let nextFrame = 1
  const frames = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++
    frames.set(id, callback)
    return id
  })
  const cancelFrame = vi.fn((id: number) => frames.delete(id))
  vi.stubGlobal('cancelAnimationFrame', cancelFrame)
  const flush = () => act(() => {
    for (const [id, callback] of frames) {
      frames.delete(id)
      callback(16)
    }
  })

  const observers = new Set<ResizeObserverStub>()
  class ResizeObserverStub {
    readonly callback: () => void
    constructor(callback: () => void) { this.callback = callback }
    observe() { observers.add(this) }
    disconnect() { observers.delete(this) }
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  const add = vi.spyOn(window, 'addEventListener')
  const remove = vi.spyOn(window, 'removeEventListener')
  const live = (type: 'scroll' | 'resize') => add.mock.calls.filter(([event, listener]) =>
    event === type && !remove.mock.calls.some(([removedType, removedListener]) =>
      removedType === event && removedListener === listener),
  ).length

  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(['knowledge', 'home-preview'], { releaseId, entries })
  client.setQueryData(['knowledge', 'home-showcase', releaseId], entries)
  const view = render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <KnowledgePreview />
      </QueryClientProvider>
    </StrictMode>,
  )
  const cards = screen.getAllByRole('link')
  expect(cards).toHaveLength(4)
  const journey = view.container.querySelector<HTMLElement>('.knowledge-preview--journey')!
  return { view, cards, journey, setReduced, mediaListeners, observers, frames, cancelFrame, flush, live, fetch }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('KnowledgePreview card motion preference', () => {
  it('repaints at the current position when motion is restored without replacing or refetching the focused deck', () => {
    const f = deckFixture(true)
    const [first] = f.cards
    const href = '/knowledge/D1%3AC001?knowledge_release_id=release%20fixture%2F%3F'
    act(() => first.focus())
    const geometry = vi.spyOn(f.journey, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 280, 390, 570))

    expect(f.cards.every((card) => ownedStyles.every((key) => !card.style.getPropertyValue(key)))).toBe(true)
    expect(f.live('scroll')).toBe(0)
    expect(f.observers.size).toBe(0)

    f.setReduced(false)

    expect(geometry).toHaveBeenCalledTimes(1)
    expect(f.mediaListeners.size).toBe(1)
    expect(f.cards.map((card) => card.style.getPropertyValue('--path-opacity'))).toEqual(['1', '1', '1', '1'])
    expect(f.live('scroll')).toBe(1)
    expect(f.live('resize')).toBe(1)
    expect(f.observers.size).toBe(1)
    screen.getAllByRole('link').forEach((link, index) => expect(link).toBe(f.cards[index]))
    expect(first).toHaveFocus()
    expect(first).toHaveAttribute('href', href)
    expect(first).toHaveClass('is-foreground')
    expect(f.cards.map((card) => card.style.getPropertyValue('--knowledge-card-order'))).toEqual(['0', '1', '2', '3'])
    expect(f.fetch).not.toHaveBeenCalled()
  })

  it('clears only deck-owned styles and tears down pending work through repeated preference changes and unmount', () => {
    const f = deckFixture(false)
    const [first] = f.cards
    first.style.setProperty('--test-unrelated', 'preserved')
    const geometry = vi.spyOn(f.journey, 'getBoundingClientRect')

    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('resize'))
    for (const observer of f.observers) observer.callback()
    expect(f.frames.size).toBe(1)
    const [pending] = f.frames.keys()

    f.setReduced(true)

    expect(f.cancelFrame).toHaveBeenCalledWith(pending)
    expect(f.frames.size).toBe(0)
    expect(f.observers.size).toBe(0)
    expect(f.live('scroll')).toBe(0)
    expect(f.live('resize')).toBe(0)
    expect(f.cards.every((card) => ownedStyles.every((key) => !card.style.getPropertyValue(key)))).toBe(true)
    expect(first.style.getPropertyValue('--test-unrelated')).toBe('preserved')
    expect(f.cards.map((card) => card.style.getPropertyValue('--knowledge-card-order'))).toEqual(['0', '1', '2', '3'])
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('resize'))
    expect(f.frames.size).toBe(0)
    expect(geometry).not.toHaveBeenCalled()

    f.setReduced(false)
    f.setReduced(true)
    f.setReduced(false)
    expect(f.live('scroll')).toBe(1)
    expect(f.live('resize')).toBe(1)
    expect(f.observers.size).toBe(1)
    expect(f.mediaListeners.size).toBe(1)
    window.dispatchEvent(new Event('scroll'))
    expect(f.frames.size).toBe(1)
    f.flush()
    expect(f.frames.size).toBe(0)
    window.dispatchEvent(new Event('resize'))
    expect(f.frames.size).toBe(1)

    f.view.unmount()

    expect(f.frames.size).toBe(0)
    expect(f.observers.size).toBe(0)
    expect(f.live('scroll')).toBe(0)
    expect(f.live('resize')).toBe(0)
    expect(f.mediaListeners.size).toBe(0)
    expect(f.cards.every((card) => ownedStyles.every((key) => !card.style.getPropertyValue(key)))).toBe(true)
    expect(f.fetch).not.toHaveBeenCalled()
  })
})

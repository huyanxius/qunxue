import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isResolvedSchemeDark,
  prefersReducedMotion,
  subscribeToReducedMotion,
  subscribeToResolvedScheme,
} from './appearanceSubscriptions'

const darkQuery = '(prefers-color-scheme: dark)'
const motionQuery = '(prefers-reduced-motion: reduce)'

function mediaList() {
  const listeners = new Set<() => void>()
  let matches = false
  return {
    get matches() { return matches },
    addEventListener: vi.fn((_type: string, listener: () => void) => listeners.add(listener)),
    removeEventListener: vi.fn((_type: string, listener: () => void) => listeners.delete(listener)),
    change(next: boolean) {
      matches = next
      listeners.forEach((listener) => listener())
    },
  }
}

const cleanups: (() => void)[] = []
const track = (release: () => void) => {
  cleanups.push(release)
  return release
}

afterEach(() => {
  cleanups.splice(0).forEach((release) => release())
  document.documentElement.style.removeProperty('color-scheme')
  document.documentElement.removeAttribute('data-theme')
  vi.unstubAllGlobals()
})

describe('appearance subscriptions', () => {
  it('shares one theme listener, keeps remaining consumers live, and stops after last unsubscribe', async () => {
    const system = mediaList()
    vi.stubGlobal('matchMedia', vi.fn((query: string) => query === darkQuery ? system : undefined))
    const first = vi.fn()
    const second = vi.fn()
    const removeFirst = track(subscribeToResolvedScheme(first))
    const removeSecond = track(subscribeToResolvedScheme(second))

    expect(system.addEventListener).toHaveBeenCalledTimes(1)
    expect(isResolvedSchemeDark()).toBe(false)
    system.change(true)
    expect(isResolvedSchemeDark()).toBe(true)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)

    removeFirst()
    expect(system.removeEventListener).not.toHaveBeenCalled()
    document.documentElement.style.colorScheme = 'light'
    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(2))
    expect(first).toHaveBeenCalledTimes(1)
    expect(isResolvedSchemeDark()).toBe(false)

    document.documentElement.setAttribute('data-theme', 'dark')
    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(3))
    expect(isResolvedSchemeDark()).toBe(false) // The attribute alone does not override CSS.

    removeSecond()
    expect(system.removeEventListener).toHaveBeenCalledTimes(1)
    system.change(false)
    document.documentElement.style.colorScheme = 'dark'
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(second).toHaveBeenCalledTimes(3)
  })

  it('shares an independent live motion list and reattaches after the last consumer leaves', () => {
    const dark = mediaList()
    const motion = mediaList()
    vi.stubGlobal('matchMedia', vi.fn((query: string) => query === darkQuery ? dark : query === motionQuery ? motion : undefined))
    const themeListener = vi.fn()
    track(subscribeToResolvedScheme(themeListener))
    const notify = vi.fn()
    const removeFirst = track(subscribeToReducedMotion(notify))
    const removeSecond = track(subscribeToReducedMotion(notify))

    expect(motion.addEventListener).toHaveBeenCalledTimes(1)
    expect(prefersReducedMotion()).toBe(false)
    motion.change(true)
    expect(prefersReducedMotion()).toBe(true)
    expect(notify).toHaveBeenCalledTimes(2)
    expect(themeListener).not.toHaveBeenCalled()

    removeFirst()
    motion.change(false)
    expect(notify).toHaveBeenCalledTimes(3)
    removeSecond()
    expect(motion.removeEventListener).toHaveBeenCalledTimes(1)
    motion.change(true)
    expect(notify).toHaveBeenCalledTimes(3)
    expect(prefersReducedMotion()).toBe(true)

    track(subscribeToReducedMotion(notify))
    expect(motion.addEventListener).toHaveBeenCalledTimes(2)
    motion.change(false)
    expect(prefersReducedMotion()).toBe(false)
    expect(notify).toHaveBeenCalledTimes(4)
  })
})

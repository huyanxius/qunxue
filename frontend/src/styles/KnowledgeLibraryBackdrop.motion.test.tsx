import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { KnowledgeLibraryBackdrop } from './KnowledgeLibraryBackdrop'
import { useReducedMotion } from './useReducedMotion'

// Substitute only the GPU adapter so the listener owner and React state are real.
vi.mock('@paper-design/shaders-react', () => ({
  Warp: ({ colors, speed }: { colors: string[]; speed: number }) => (
    <div data-testid="backdrop-warp" data-speed={speed} data-colors={colors.join(' ')} />
  ),
}))

function mediaList() {
  const listeners = new Set<() => void>()
  let matches = false
  return {
    listeners,
    get matches() { return matches },
    addEventListener: vi.fn((_type: string, listener: () => void) => listeners.add(listener)),
    removeEventListener: vi.fn((_type: string, listener: () => void) => listeners.delete(listener)),
    change(next: boolean) {
      matches = next
      for (const listener of listeners) listener()
    },
  }
}

let motion: ReturnType<typeof mediaList>
beforeEach(() => {
  motion = mediaList()
  const dark = mediaList()
  vi.stubGlobal('WebGL2RenderingContext', class {})
  vi.stubGlobal('matchMedia', (query: string) => query === '(prefers-reduced-motion: reduce)' ? motion : dark)
})
afterEach(() => {
  cleanup()
  document.documentElement.style.removeProperty('color-scheme')
  vi.unstubAllGlobals()
})

function OtherConsumer() {
  return <output data-testid="other-motion">{String(useReducedMotion())}</output>
}

it('shares the live browser listener with another consumer and detaches only when the last leaves', () => {
  const scene = (showBackdrop: boolean) => (
    <>{showBackdrop && <KnowledgeLibraryBackdrop key="backdrop" />}<OtherConsumer key="other" /></>
  )
  const view = render(scene(true))
  const warp = screen.getByTestId('backdrop-warp')

  expect(motion.addEventListener).toHaveBeenCalledTimes(1)
  expect(motion.listeners.size).toBe(1)
  expect(warp).toHaveAttribute('data-speed', '0.08')
  expect(screen.getByTestId('other-motion')).toHaveTextContent('false')

  act(() => motion.change(true))
  expect(screen.getByTestId('backdrop-warp')).toBe(warp)
  expect(warp).toHaveAttribute('data-speed', '0')
  expect(screen.getByTestId('other-motion')).toHaveTextContent('true')
  act(() => motion.change(false))
  expect(warp).toHaveAttribute('data-speed', '0.08')

  view.rerender(scene(false))
  expect(motion.removeEventListener).not.toHaveBeenCalled()
  act(() => motion.change(true))
  expect(screen.getByTestId('other-motion')).toHaveTextContent('true')
  view.unmount()

  expect(motion.removeEventListener).toHaveBeenCalledTimes(1)
  expect(motion.listeners.size).toBe(0)
})

it('preserves the light and dark palettes and starts at rest with reduced motion already enabled', async () => {
  motion.change(true)
  document.documentElement.style.colorScheme = 'light'
  render(<KnowledgeLibraryBackdrop />)
  const warp = screen.getByTestId('backdrop-warp')
  expect(warp).toHaveAttribute('data-speed', '0')
  expect(warp).toHaveAttribute('data-colors', '#f3f5f8 #d7e0eb #8fa4bf #e8edf3')
  document.documentElement.style.colorScheme = 'dark'
  await waitFor(() => expect(warp).toHaveAttribute('data-colors', '#20262b #34434f #566d81 #414f5b'))
  document.documentElement.style.colorScheme = 'light'
  await waitFor(() => expect(warp).toHaveAttribute('data-colors', '#f3f5f8 #d7e0eb #8fa4bf #e8edf3'))
})

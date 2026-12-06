import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useReducedMotion } from '../../styles/useReducedMotion'
import { ResearchMapIdleShader } from './ResearchMapIdleShader'

vi.mock('@paper-design/shaders-react', () => ({
  MeshGradient: ({ speed, frame, colors }: { speed: number; frame: number; colors: string[] }) => (
    <canvas data-testid="idle-canvas" data-speed={speed} data-frame={frame} data-palette={JSON.stringify(colors)} />
  ),
}))

const motionQuery = '(prefers-reduced-motion: reduce)'
const colorQuery = '(prefers-color-scheme: dark)'
const matches = new Map<string, boolean>()
const listeners = new Map<string, Set<() => void>>()

function change(query: string, value: boolean) {
  act(() => {
    matches.set(query, value)
    for (const listener of listeners.get(query) ?? []) listener()
  })
}

function MotionConsumer() {
  return <output data-testid="motion-consumer">{useReducedMotion() ? 'reduced' : 'animated'}</output>
}

function Scene({ graph = true, companion = true }) {
  return <>{graph && <ResearchMapIdleShader />}{companion && <MotionConsumer />}</>
}

beforeEach(() => {
  matches.clear()
  listeners.clear()
  vi.stubGlobal('WebGL2RenderingContext', class {})
  vi.stubGlobal('matchMedia', (query: string) => {
    const activeListeners = listeners.get(query) ?? new Set<() => void>()
    listeners.set(query, activeListeners)
    return {
      get matches() { return matches.get(query) ?? false },
      addEventListener: (event: string, fn: () => void) => { if (event === 'change') activeListeners.add(fn) },
      removeEventListener: (event: string, fn: () => void) => { if (event === 'change') activeListeners.delete(fn) },
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('shares one live motion listener with a sibling and releases the listener after the last unmount', () => {
  const view = render(<Scene />)
  const canvas = view.getByTestId('idle-canvas')
  expect(listeners.get(motionQuery)?.size).toBe(1)
  expect(listeners.get(colorQuery)?.size).toBe(1)
  expect(canvas).toHaveAttribute('data-speed', '0.16')
  expect(canvas).toHaveAttribute('data-frame', '980')
  const light = canvas.getAttribute('data-palette')

  change(motionQuery, true)
  expect(canvas).toHaveAttribute('data-speed', '0')
  expect(view.getByTestId('motion-consumer')).toHaveTextContent('reduced')
  change(colorQuery, true)
  expect(view.getByTestId('idle-canvas')).toBe(canvas)
  expect(canvas.getAttribute('data-palette')).not.toBe(light)
  expect(canvas).toHaveAttribute('data-frame', '980')

  view.rerender(<Scene companion={false} />)
  expect(listeners.get(motionQuery)?.size).toBe(1)
  change(motionQuery, false)
  change(colorQuery, false)
  expect(canvas).toHaveAttribute('data-speed', '0.16')
  expect(canvas.getAttribute('data-palette')).toBe(light)
  view.rerender(<Scene graph={false} />)
  expect(listeners.get(motionQuery)?.size).toBe(1)
  expect(listeners.get(colorQuery)?.size).toBe(0)
  view.unmount()
  expect(listeners.get(motionQuery)?.size).toBe(0)
})

it('keeps the fallback free of a canvas when WebGL2 is not available', () => {
  Reflect.deleteProperty(window, 'WebGL2RenderingContext')
  const view = render(<Scene />)
  expect(view.queryByTestId('idle-canvas')).not.toBeInTheDocument()
  change(motionQuery, true)
  expect(view.queryByTestId('idle-canvas')).not.toBeInTheDocument()
  expect(view.getByTestId('motion-consumer')).toHaveTextContent('reduced')
})

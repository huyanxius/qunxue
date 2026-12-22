import { StrictMode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SurfaceShader, type SkyPalette } from './SurfaceShader'

type Resource = { generation: number }

function setupSky({ supported = true, reduced = false } = {}) {
  let generation = 0, contextLost = false, dark = false
  let frameId = 0, now = 0
  const frames = new Map<number, FrameRequestCallback>()
  const observers = new Set<ResizeObserverCallback>()
  const media = new Map<string, Set<() => void>>()
  const addListener = vi.spyOn(HTMLCanvasElement.prototype, 'addEventListener')
  const removeListener = vi.spyOn(HTMLCanvasElement.prototype, 'removeEventListener')
  const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)

  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback)
    return frameId
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.stubGlobal('ResizeObserver', class {
    private readonly callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) { this.callback = callback }
    observe() { observers.add(this.callback) }
    disconnect() { observers.delete(this.callback) }
  })
  vi.stubGlobal('matchMedia', (query: string) => {
    const listeners = media.get(query) ?? new Set<() => void>()
    media.set(query, listeners)
    return {
      get matches() { return query.includes('color-scheme') ? dark : reduced },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    }
  })

  const check = (resource?: Resource) => {
    expect(contextLost).toBe(false)
    if (resource) expect(resource.generation).toBe(generation)
  }
  const allocate = () => { check(); return { generation } }
  const checkContext = () => check()
  const gl = {
    isContextLost: () => contextLost,
    createProgram: vi.fn(allocate),
    createShader: vi.fn(allocate),
    createBuffer: vi.fn(allocate),
    createTexture: vi.fn(allocate),
    shaderSource: vi.fn(check),
    compileShader: vi.fn(check),
    attachShader: vi.fn((program: Resource, shader: Resource) => { check(program); check(shader) }),
    bindAttribLocation: vi.fn(check),
    linkProgram: vi.fn(check),
    getProgramParameter: vi.fn((program: Resource) => { check(program); return true }),
    useProgram: vi.fn(check),
    bindBuffer: vi.fn((_: number, buffer: Resource) => check(buffer)),
    bufferData: vi.fn(checkContext),
    enableVertexAttribArray: vi.fn(checkContext),
    vertexAttribPointer: vi.fn(checkContext),
    activeTexture: vi.fn(checkContext),
    bindTexture: vi.fn((_: number, texture: Resource) => check(texture)),
    texImage2D: vi.fn(checkContext),
    texParameteri: vi.fn(checkContext),
    getUniformLocation: vi.fn((program: Resource, name: string) => { check(program); return name }),
    uniform1i: vi.fn(checkContext),
    uniform1f: vi.fn((_: string, __: number) => check()),
    uniform2f: vi.fn(checkContext),
    uniform3f: vi.fn((_: string, _r: number, _g: number, _b: number) => check()),
    viewport: vi.fn(checkContext),
    drawArrays: vi.fn(checkContext),
    deleteProgram: vi.fn(check),
    deleteShader: vi.fn(check),
    deleteBuffer: vi.fn(check),
    deleteTexture: vi.fn(check),
  }
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(supported ? gl as unknown as WebGLRenderingContext : null)

  return {
    frames, gl, getContext, observers, addListener, removeListener, media, visibility,
    tick() {
      const pending = [...frames.values()]
      frames.clear()
      now += 16
      pending.forEach(cb => cb(now))
      return pending.length
    },
    lose(canvas: HTMLCanvasElement) {
      contextLost = true
      return canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
    },
    restore(canvas: HTMLCanvasElement) {
      contextLost = false
      generation += 1
      canvas.dispatchEvent(new Event('webglcontextrestored'))
    },
    setMedia({ color, motion }: { color?: boolean; motion?: boolean }) {
      act(() => {
        if (color !== undefined) {
          dark = color
          media.get('(prefers-color-scheme: dark)')?.forEach(notify => notify())
        }
        if (motion !== undefined) {
          reduced = motion
          media.get('(prefers-reduced-motion: reduce)')?.forEach(notify => notify())
        }
      })
    },
  }
}

afterEach(() => {
  cleanup()
  document.documentElement.style.removeProperty('color-scheme')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const canvasFrom = (container: HTMLElement) => container.querySelector('canvas')!

describe('native surface shader lifecycle', () => {
  it('keeps one GL owner and restores fresh resources with current appearance across repeated losses', () => {
    const sky = setupSky()
    const view = render(<SurfaceShader className="sky" />)
    const canvas = canvasFrom(view.container)
    const palette: SkyPalette = ['#FFEECC', '#123456', '#7799AA', '#443399']
    expect(sky.getContext).toHaveBeenCalledExactlyOnceWith('webgl')
    expect(sky.tick()).toBe(1)
    expect(sky.tick()).toBe(1)
    expect(sky.gl.drawArrays).toHaveBeenCalledTimes(2)
    expect(sky.gl.uniform1f.mock.calls.at(-1)?.[1]).toBeGreaterThan(20.75)

    for (let cycle = 1; cycle <= 3; cycle++) {
      const beforeLoss = sky.gl.drawArrays.mock.calls.length
      expect(sky.lose(canvas)).toBe(false)
      expect(sky.frames.size).toBe(0)
      sky.setMedia({ color: true, motion: true })
      view.rerender(<SurfaceShader className="sky" lightPalette={palette} lightYshift={0.18} />)
      // No MutationObserver/React commit yet: restoration must read CSS itself.
      document.documentElement.style.colorScheme = 'light'
      expect(sky.tick()).toBe(0)
      expect(sky.gl.drawArrays).toHaveBeenCalledTimes(beforeLoss)
      expect(sky.gl.createProgram).toHaveBeenCalledTimes(cycle)

      sky.restore(canvas)
      expect(sky.gl.createProgram).toHaveBeenCalledTimes(cycle + 1)
      expect(sky.gl.createBuffer).toHaveBeenCalledTimes(cycle + 1)
      expect(sky.gl.createTexture).toHaveBeenCalledTimes(cycle + 1)
      expect(sky.gl.uniform3f).toHaveBeenCalledWith('u_main', 0x12 / 255, 0x34 / 255, 0x56 / 255)
      expect(sky.gl.uniform1f).toHaveBeenCalledWith('u_yshift', 0.18)
      expect(sky.tick()).toBe(1)
      expect(sky.tick()).toBe(0)
      expect(sky.gl.drawArrays).toHaveBeenCalledTimes(beforeLoss + 1)

      document.documentElement.style.removeProperty('color-scheme')
      sky.setMedia({ color: false, motion: false })
      expect(sky.tick()).toBe(1)
      expect(sky.tick()).toBe(1)
    }

    expect(sky.getContext).toHaveBeenCalledTimes(1)
    expect(sky.gl.createShader).toHaveBeenCalledTimes(8)
    expect(sky.observers.size).toBe(1)
    const contextCalls = (calls: unknown[][]) => calls.map(([type]) => type)
      .filter(type => type === 'webglcontextlost' || type === 'webglcontextrestored')
    expect(contextCalls(sky.addListener.mock.calls)).toEqual(['webglcontextlost', 'webglcontextrestored'])
    view.unmount()
    expect(contextCalls(sky.removeListener.mock.calls)).toEqual(['webglcontextlost', 'webglcontextrestored'])
    expect(sky.observers.size).toBe(0)
    expect([...sky.media.values()].map(listeners => listeners.size)).toEqual([0, 0])
    expect(sky.tick()).toBe(0)
    expect(sky.gl.useProgram).toHaveBeenLastCalledWith(null)
    expect(sky.gl.deleteProgram).toHaveBeenCalledTimes(1)
    expect(sky.gl.deleteTexture).toHaveBeenCalledTimes(1)
    expect(sky.gl.deleteBuffer).toHaveBeenCalledTimes(1)
  })

  it('updates a healthy palette without recreating the GPU resources', () => {
    const sky = setupSky({ reduced: true })
    const view = render(<SurfaceShader className="sky" />)
    expect(sky.tick()).toBe(1)
    sky.setMedia({ color: true })
    expect(canvasFrom(view.container)).toHaveAttribute('data-color-scheme', 'dark')
    expect(sky.gl.uniform3f).toHaveBeenCalledWith('u_main', 0x51 / 255, 0x5B / 255, 0x6D / 255)
    expect(sky.tick()).toBe(1)
    expect(sky.tick()).toBe(0)
    expect(sky.getContext).toHaveBeenCalledTimes(1)
    expect(sky.gl.createProgram).toHaveBeenCalledTimes(1)
  })

  it('does not revive a lost canvas after unmount, including a StrictMode effect replay', () => {
    const sky = setupSky()
    const view = render(<StrictMode><SurfaceShader className="sky" /></StrictMode>)
    const canvas = canvasFrom(view.container)
    expect(sky.observers.size).toBe(1)
    expect(sky.frames.size).toBe(1)
    expect(sky.lose(canvas)).toBe(false)
    const disposals = sky.gl.deleteProgram.mock.calls.length
    view.unmount()
    expect(sky.observers.size).toBe(0)
    expect(sky.gl.deleteProgram).toHaveBeenCalledTimes(disposals)
    const initialPrograms = sky.gl.createProgram.mock.calls.length
    sky.restore(canvas)
    expect(sky.lose(canvas)).toBe(true)
    expect(sky.gl.createProgram).toHaveBeenCalledTimes(initialPrograms)
    expect(sky.tick()).toBe(0)
  })

  it('preserves the fallback without reopening unavailable WebGL on theme and motion changes', () => {
    const sky = setupSky({ supported: false })
    const view = render(<SurfaceShader className="sky" />)
    const canvas = canvasFrom(view.container)
    sky.setMedia({ color: true, motion: true })
    expect(canvas).toHaveAttribute('data-color-scheme', 'dark')
    view.rerender(<SurfaceShader className="sky" lightYshift={0.18} />)
    sky.setMedia({ color: false, motion: false })
    expect(canvas).toHaveAttribute('data-color-scheme', 'light')
    expect(sky.getContext).toHaveBeenCalledExactlyOnceWith('webgl')
    expect(sky.observers.size).toBe(0)
    expect(sky.tick()).toBe(0)
  })

  it('renders a single reduced-motion frame on a real resize or once the restored canvas is visible', () => {
    const sky = setupSky({ reduced: true })
    const view = render(<SurfaceShader className="sky" />)
    const canvas = canvasFrom(view.container)
    expect(sky.tick()).toBe(1)

    const notifyResize = () => sky.observers.forEach(observer => observer([], {} as ResizeObserver))
    notifyResize()
    expect(sky.tick()).toBe(0)
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ width: 640, height: 480 } as DOMRect)
    notifyResize()
    expect(sky.tick()).toBe(1)
    expect(canvas.width).toBe(640)
    expect(canvas.height).toBe(480)
    expect(sky.tick()).toBe(0)

    sky.visibility.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    sky.lose(canvas)
    sky.restore(canvas)
    expect(sky.tick()).toBe(0)
    sky.visibility.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sky.tick()).toBe(1)
    expect(sky.tick()).toBe(0)
  })
})

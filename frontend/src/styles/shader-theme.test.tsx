import { createElement } from 'react'
import { act, cleanup, render, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ResearchMapIdleShader } from '../app/research-workspace/ResearchMapIdleShader'
import { ResearchMaterialsShader } from '../app/research/ResearchMaterialsShader'
import { ResearchToolsShader } from '../app/research-tools/ResearchToolsShader'
import { ResearchAgentShader } from '../app/agent/ResearchAgentShader'
import { FoundationLightPaperShader } from '../app/foundation/FoundationLightPaperShader'
import { FoundationAgentShader } from '../app/foundation/FoundationAgentShader'

// Assert the colors passed across the WebGL boundary; real canvas rendering is checked in Chrome.
vi.mock('@paper-design/shaders-react', () => {
  const Shader = ({ colors, colorBack, colorFront, colorMid, uniforms, speed }: Record<string, unknown>) => createElement('div', {
    'data-testid': 'shader',
    'data-speed': speed,
    'data-palette': JSON.stringify({ colors, colorBack, colorFront, colorMid, uniforms }),
  })
  return { warpPresets: [{ name: 'Nectar', params: {} }], GrainGradient: Shader, MeshGradient: Shader, NeuroNoise: Shader, Warp: Shader, PaperTexture: Shader, ShaderMount: Shader }
})

let dark = false
let reduced = false
const motionQuery = '(prefers-reduced-motion: reduce)'
const motionSubscribers = new Set<() => void>()
const subscribers = new Set<() => void>()
beforeEach(() => {
  dark = false
  reduced = false
  subscribers.clear()
  motionSubscribers.clear()
  vi.stubGlobal('WebGL2RenderingContext', class {})
  vi.stubGlobal('matchMedia', (query: string) => {
    const current = query === motionQuery ? motionSubscribers : subscribers
    return {
      get matches() { return query === motionQuery ? reduced : dark },
      addEventListener: (_: string, fn: () => void) => current.add(fn),
      removeEventListener: (_: string, fn: () => void) => current.delete(fn),
    }
  })
})
afterEach(() => { cleanup(); document.documentElement.style.removeProperty('color-scheme'); vi.unstubAllGlobals() })

const shaders = { ResearchMapIdleShader, ResearchMaterialsShader, ResearchToolsShader, ResearchAgentShader, FoundationLightPaperShader, FoundationAgentShader }
describe.each(Object.entries(shaders))('%s', (_, Component) => {
  it('updates every shader palette in place when system appearance changes and restores the light palette', () => {
    const screen = render(createElement('section', { id: 'knowledge-preview' }, createElement(Component)))
    const elements = screen.getAllByTestId('shader')
    const light = elements.map(el => el.getAttribute('data-palette'))
    act(() => { dark = true; subscribers.forEach(fn => fn()) })
    elements.forEach((el, i) => {
      expect(screen.getAllByTestId('shader')[i]).toBe(el)
      expect(el.getAttribute('data-palette')).not.toBe(light[i])
    })
    act(() => { dark = false; subscribers.forEach(fn => fn()) })
    expect(elements.map(el => el.getAttribute('data-palette'))).toEqual(light)
  })
})

it('keeps the shader consistent with an explicitly selected preview appearance', async () => {
  const screen = render(createElement(ResearchMapIdleShader))
  const el = screen.getByTestId('shader')
  const light = el.getAttribute('data-palette')
  document.documentElement.style.colorScheme = 'dark'
  await waitFor(() => expect(el.getAttribute('data-palette')).not.toBe(light))
  document.documentElement.style.colorScheme = 'light'
  await waitFor(() => expect(el.getAttribute('data-palette')).toBe(light))
})

it('shares one live motion subscription and updates the visible landing shaders without changing their mounting policy', () => {
  const parts = [
    ['tools', ResearchToolsShader],
    ['agent', ResearchAgentShader],
    ['foundation-agent', FoundationAgentShader],
    ['foundation-paper', FoundationLightPaperShader],
  ] as const
  const scene = (visible: readonly (typeof parts[number][0])[]) => createElement('section', { id: 'knowledge-preview' },
    parts.filter(([name]) => visible.includes(name)).map(([name, Shader]) =>
      createElement('div', { 'data-testid': name, key: name }, createElement(Shader)),
    ),
  )
  const screen = render(scene(parts.map(([name]) => name)))
  const get = (name: string) => within(screen.getByTestId(name))
  const setMotion = (value: boolean) => act(() => {
    reduced = value
    for (const subscriber of [...motionSubscribers]) subscriber()
  })
  expect(motionSubscribers.size).toBe(1)
  expect(get('foundation-paper').getByTestId('shader')).toHaveAttribute('data-speed', '0.2')
  expect(get('foundation-agent').getByTestId('shader')).toHaveAttribute('data-speed', '0.62')

  setMotion(true)
  for (const name of ['tools', 'agent', 'foundation-agent']) {
    expect(get(name).getByTestId('shader')).toHaveAttribute('data-speed', '0')
  }
  expect(get('foundation-paper').queryByTestId('shader')).not.toBeInTheDocument()
  expect(motionSubscribers.size).toBe(1)

  screen.rerender(scene(['foundation-agent', 'foundation-paper']))
  expect(motionSubscribers.size).toBe(1)
  setMotion(false)
  expect(get('foundation-agent').getByTestId('shader')).toHaveAttribute('data-speed', '0.62')
  expect(get('foundation-paper').getByTestId('shader')).toHaveAttribute('data-speed', '0.2')
  screen.unmount()
  expect(motionSubscribers.size).toBe(0)
})

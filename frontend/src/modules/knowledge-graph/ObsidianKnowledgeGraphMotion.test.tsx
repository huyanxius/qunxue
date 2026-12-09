import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ObsidianKnowledgeGraph } from './ObsidianKnowledgeGraph'
import type { KnowledgeGraphProjection } from './types'

const cytoscapeMock = vi.hoisted(() => vi.fn())
vi.mock('cytoscape', () => ({ default: cytoscapeMock }))

const projection: KnowledgeGraphProjection = {
  releaseId: 'release-a',
  nodes: [
    { id: 'D1', label: '社会研究', nodeType: 'dimension' },
    { id: 'entry-a', label: '社会资本', nodeType: 'entry' },
    { id: 'entry-b', label: '关系资源', nodeType: 'entry' },
  ],
  edges: [
    { id: 'edge-a', source: 'D1', target: 'entry-a', relationType: 'contains', direction: 'outbound', layer: 'structure' },
    { id: 'edge-b', source: 'D1', target: 'entry-b', relationType: 'contains', direction: 'outbound', layer: 'structure' },
  ],
}

function mockCore() {
  const nodes = projection.nodes.map((data) => {
    const classes = new Set<string>()
    return {
      id: () => data.id,
      data: (key: 'nodeType' | 'label') => data[key],
      degree: () => 1,
      empty: () => false,
      neighborhood: () => [],
      renderedPosition: () => ({ x: 13, y: 25 }),
      addClass: (value: string) => value.split(' ').forEach((name) => classes.add(name)),
      removeClass: (value: string) => value.split(' ').forEach((name) => classes.delete(name)),
      hasClass: (name: string) => classes.has(name),
    }
  })
  const collection = {
    addClass: (value: string) => nodes.forEach((node) => node.addClass(value)),
    removeClass: (value: string) => nodes.forEach((node) => node.removeClass(value)),
    stop: vi.fn(),
  }
  const run = vi.fn()
  return {
    nodes: () => nodes,
    edges: () => [],
    elements: () => collection,
    getElementById: (id: string) => nodes.find((node) => node.id() === id)!,
    batch: (callback: () => void) => callback(),
    on: vi.fn(),
    one: vi.fn(),
    destroy: vi.fn(),
    layout: vi.fn(() => ({ run })),
    animated: vi.fn(() => false),
    stop: vi.fn(),
    resize: vi.fn(),
  }
}

const query = '(prefers-reduced-motion: reduce)'
let media: EventTarget & { matches: boolean; media: string }

function changeMotion(enabled: boolean) {
  act(() => {
    media.matches = enabled
    media.dispatchEvent(new Event('change'))
  })
}

describe('Obsidian graph follows the live shared motion preference', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    cytoscapeMock.mockReset()
    media = Object.assign(new EventTarget(), { matches: false, media: query })
    vi.stubGlobal('matchMedia', vi.fn(() => media))
    vi.stubGlobal('ResizeObserver', undefined)
    vi.stubGlobal('IntersectionObserver', class {
      readonly observeVisible: (entries: Array<{ isIntersecting: boolean }>) => void
      constructor(observeVisible: (entries: Array<{ isIntersecting: boolean }>) => void) {
        this.observeVisible = observeVisible
      }
      observe() { this.observeVisible([{ isIntersecting: true }]) }
      disconnect() {}
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('stops and resumes an in-view tour on the same initialized graph', () => {
    const core = mockCore()
    cytoscapeMock.mockReturnValue(core)
    render(<ObsidianKnowledgeGraph projection={projection} variant="preview" onSelectKnowledge={vi.fn()} />)

    act(() => { vi.advanceTimersByTime(4100) })
    expect(screen.getByText('正在巡游')).toBeVisible()
    const focused = core.nodes().find((node) => node.hasClass('node--focus'))
    expect(focused).toBeDefined()

    changeMotion(true)
    expect(screen.getByText('拖动节点探索')).toBeVisible()
    expect(screen.queryByText('正在巡游')).not.toBeInTheDocument()
    expect(core.nodes().every((node) => node.hasClass('is-reduced-motion'))).toBe(true)
    act(() => { vi.advanceTimersByTime(5100) })
    expect(core.nodes().find((node) => node.hasClass('node--focus'))).toBe(focused)
    expect(core.destroy).not.toHaveBeenCalled()
    expect(core.layout).not.toHaveBeenCalled()
    expect(cytoscapeMock).toHaveBeenCalledTimes(1)

    changeMotion(false)
    expect(screen.getByText('自动巡游 · 移入接管')).toBeVisible()
    act(() => { vi.advanceTimersByTime(850) })
    expect(screen.getByText('正在巡游')).toBeVisible()
    expect(core.nodes().find((node) => node.hasClass('node--focus'))).not.toBe(focused)
    expect(core.nodes().some((node) => node.hasClass('is-reduced-motion'))).toBe(false)
    expect(cytoscapeMock).toHaveBeenCalledTimes(1)
  })

  it('changes the canvas scheme without replacing the graph or restarting layout', async () => {
    const core = mockCore()
    cytoscapeMock.mockReturnValue(core)
    render(<ObsidianKnowledgeGraph projection={projection} onSelectKnowledge={vi.fn()} />)
    const canvas = screen.getByRole('img', { name: 'Obsidian 式节点知识图谱' })
    try {
      await act(async () => { document.documentElement.style.colorScheme = 'dark' })
      expect(canvas).toHaveAttribute('data-color-scheme', 'dark')
      await act(async () => { document.documentElement.style.colorScheme = 'light' })
      expect(canvas).toHaveAttribute('data-color-scheme', 'light')
      expect(screen.getByRole('img', { name: 'Obsidian 式节点知识图谱' })).toBe(canvas)
      expect(cytoscapeMock).toHaveBeenCalledTimes(1)
      expect(core.destroy).not.toHaveBeenCalled()
      expect(core.layout).not.toHaveBeenCalled()
    } finally {
      document.documentElement.style.removeProperty('color-scheme')
    }
  })

  it('reveals initial nodes and finishes the untouched first fit without scheduling a tour', () => {
    const core = mockCore()
    core.animated.mockReturnValue(true)
    cytoscapeMock.mockReturnValue(core)
    render(<ObsidianKnowledgeGraph projection={projection} variant="preview" onSelectKnowledge={vi.fn()} />)
    expect(core.nodes().every((node) => node.hasClass('is-awaiting-reveal'))).toBe(true)

    changeMotion(true)
    expect(screen.getByText('拖动节点探索')).toBeVisible()
    expect(core.nodes().some((node) => node.hasClass('is-awaiting-reveal'))).toBe(false)
    expect(core.stop).toHaveBeenCalledWith(true, true)
    expect(core.elements().stop).toHaveBeenCalledWith(true, true)
    act(() => { vi.advanceTimersByTime(7600) })
    expect(screen.queryByText('正在巡游')).not.toBeInTheDocument()
    expect(cytoscapeMock).toHaveBeenCalledTimes(1)
  })

  it('does not jump a preview camera already taken over by the user', () => {
    const core = mockCore()
    core.animated.mockReturnValue(true)
    cytoscapeMock.mockReturnValue(core)
    render(<ObsidianKnowledgeGraph projection={projection} variant="preview" onSelectKnowledge={vi.fn()} />)
    fireEvent.pointerDown(screen.getByRole('img', { name: '节点式知识图谱画布' }))

    changeMotion(true)
    expect(screen.getByText('拖动节点探索')).toBeVisible()
    expect(core.stop).not.toHaveBeenCalled()
    expect(core.elements().stop).not.toHaveBeenCalled()
    expect(cytoscapeMock).toHaveBeenCalledTimes(1)
  })

  it('preserves workspace selection and changes only the next manual relayout behavior', () => {
    const core = mockCore()
    const select = vi.fn()
    cytoscapeMock.mockReturnValue(core)
    render(<ObsidianKnowledgeGraph projection={projection} onSelectKnowledge={select} />)
    const edgeTap = core.on.mock.calls.find(([type, selector]) => type === 'tap' && selector === 'node')?.[2]
    expect(edgeTap).toBeTypeOf('function')

    fireEvent.click(screen.getByRole('button', { name: '重新布局' }))
    expect(core.layout).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'cose', animate: 'end' }))
    core.animated.mockReturnValue(true)
    changeMotion(true)
    expect(core.stop).not.toHaveBeenCalled()
    expect(core.elements().stop).not.toHaveBeenCalled()
    core.animated.mockReturnValue(false)
    fireEvent.click(screen.getByRole('button', { name: '重新布局' }))
    expect(core.layout).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'cose', animate: false }))
    act(() => { edgeTap({ target: core.getElementById('entry-a') }) })
    expect(select).toHaveBeenLastCalledWith('entry-a')
    expect(document.querySelector('.obsidian-knowledge-graph__activation')).toBeNull()

    changeMotion(false)
    fireEvent.click(screen.getByRole('button', { name: '重新布局' }))
    expect(core.layout).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'cose', animate: 'end' }))
    act(() => { edgeTap({ target: core.getElementById('entry-b') }) })
    expect(select).toHaveBeenLastCalledWith('entry-b')
    expect(document.querySelector('.obsidian-knowledge-graph__activation')).toBeInTheDocument()
    expect(core.destroy).not.toHaveBeenCalled()
    expect(cytoscapeMock).toHaveBeenCalledTimes(1)
  })
})

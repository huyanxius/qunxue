import { StrictMode, type ReactNode } from 'react'
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
} from '@testing-library/react'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  knowledgeListContextKey,
  readKnowledgeListScroll,
  saveKnowledgeListScroll,
} from './listContext'
import {
  useListScroll,
  type UseListScrollInput,
} from './useListScroll'

function createFrameScheduler() {
  let nextId = 0
  let timestamp = 0
  const callbacks = new Map<number, FrameRequestCallback>()

  const request = vi.fn((callback: FrameRequestCallback): number => {
    nextId += 1
    callbacks.set(nextId, callback)
    return nextId
  })

  const cancel = vi.fn((id: number): void => {
    callbacks.delete(id)
  })

  return {
    request,
    cancel,
    pending: () => callbacks.size,
    runFrame() {
      timestamp += 16
      const batch = Array.from(callbacks.entries())

      act(() => {
        for (const [id, callback] of batch) {
          if (!callbacks.delete(id)) continue
          callback(timestamp)
        }
      })
    },
    runFrames(count: number) {
      for (let index = 0; index < count; index += 1) {
        this.runFrame()
      }
    },
  }
}

function input(
  overrides: Partial<UseListScrollInput> = {},
): UseListScrollInput {
  return {
    state: {
      releaseId: 'release-a',
      query: '概念',
    },
    locationKey: 'location-a',
    readyToRestore: false,
    ...overrides,
  }
}

let frames: ReturnType<typeof createFrameScheduler>
let scrollY: number
let scrollHeight: number
let viewportHeight: number

const scrollTo = vi.fn<(options?: ScrollToOptions) => void>()

beforeEach(() => {
  window.sessionStorage.clear()
  frames = createFrameScheduler()
  scrollY = 0
  scrollHeight = 3000
  viewportHeight = 600
  scrollTo.mockReset()

  vi.stubGlobal('requestAnimationFrame', frames.request)
  vi.stubGlobal('cancelAnimationFrame', frames.cancel)
  vi.stubGlobal('scrollTo', scrollTo)

  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY)
  vi.spyOn(window, 'innerHeight', 'get').mockImplementation(
    () => viewportHeight,
  )
  vi.spyOn(
    document.documentElement,
    'scrollHeight',
    'get',
  ).mockImplementation(() => scrollHeight)
  vi.spyOn(
    document.body,
    'scrollHeight',
    'get',
  ).mockImplementation(() => scrollHeight)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
})

describe('useListScroll', () => {
  it('protects a saved position from clamp-to-zero scroll and flush before restoration', () => {
    const props = input()
    saveKnowledgeListScroll(props.state, 864)

    const { result, rerender } = renderHook(
      (value: UseListScrollInput) => useListScroll(value),
      { initialProps: props },
    )

    fireEvent.scroll(window)
    result.current.flushScroll()
    frames.runFrames(2)

    expect(readKnowledgeListScroll(props.state)).toBe(864)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(frames.pending()).toBe(0)

    rerender({ ...props, readyToRestore: true })
    fireEvent.scroll(window)
    expect(readKnowledgeListScroll(props.state)).toBe(864)

    frames.runFrame()

    expect(scrollTo).toHaveBeenCalledWith({
      top: 864,
      behavior: 'auto',
    })
  })

  it('waits for readiness and document height, then restores without deleting storage', () => {
    const props = input()
    const key = knowledgeListContextKey(props.state)
    saveKnowledgeListScroll(props.state, 864)
    scrollHeight = 700

    const { rerender } = renderHook(
      (value: UseListScrollInput) => useListScroll(value),
      { initialProps: props },
    )

    expect(frames.pending()).toBe(0)

    rerender({ ...props, readyToRestore: true })
    frames.runFrame()

    expect(scrollTo).not.toHaveBeenCalled()
    expect(frames.pending()).toBe(1)

    scrollHeight = 1600
    frames.runFrame()

    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({
      top: 864,
      behavior: 'auto',
    })
    expect(window.sessionStorage.getItem(key)).toBe('864')
    expect(readKnowledgeListScroll(props.state)).toBe(864)
    expect(frames.pending()).toBe(0)
  })

  it('restores at most once per active locationKey, and restores again when revisiting that locationKey via history', () => {
    const props = input({ readyToRestore: true })
    saveKnowledgeListScroll(props.state, 400)

    const { rerender } = renderHook(
      (value: UseListScrollInput) => useListScroll(value),
      { initialProps: props },
    )

    frames.runFrame()
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 400, behavior: 'auto' })

    rerender({
      ...props,
      state: { ...props.state, loadedPages: 3 },
      readyToRestore: false,
    })
    rerender({
      ...props,
      state: { ...props.state, loadedPages: 3 },
      readyToRestore: true,
    })

    const otherState = { ...props.state, query: '理论' }
    saveKnowledgeListScroll(otherState, 700)
    rerender({ ...props, state: otherState })
    frames.runFrames(10)

    expect(scrollTo).toHaveBeenCalledTimes(1)

    rerender({
      ...props,
      state: otherState,
      locationKey: 'location-b',
    })
    frames.runFrame()
    expect(scrollTo).toHaveBeenCalledTimes(2)
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 700, behavior: 'auto' })

    // 浏览器后退回到 location-a（组件未卸载）时，应再次恢复 location-a 的滚动位置
    rerender(props)
    frames.runFrame()
    expect(scrollTo).toHaveBeenCalledTimes(3)
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 400, behavior: 'auto' })
  })

  it.each(['wheel', 'touchstart', 'keydown'])(
    'abandons restoration on %s and permits subsequent scroll saving',
    (eventType) => {
      const props = input({ readyToRestore: true })
      saveKnowledgeListScroll(props.state, 864)

      const { rerender } = renderHook(
        (value: UseListScrollInput) => useListScroll(value),
        { initialProps: props },
      )

      expect(frames.pending()).toBe(1)
      fireEvent(window, new Event(eventType))
      expect(frames.pending()).toBe(0)

      frames.runFrames(10)
      expect(scrollTo).not.toHaveBeenCalled()

      scrollY = 240
      fireEvent.scroll(window)
      frames.runFrame()
      expect(readKnowledgeListScroll(props.state)).toBe(240)

      rerender({ ...props, readyToRestore: false })
      rerender(props)
      frames.runFrames(10)
      expect(scrollTo).not.toHaveBeenCalled()
    },
  )

  it('abandons restoration on an external nonzero scroll while waiting', () => {
    const props = input()
    saveKnowledgeListScroll(props.state, 864)

    const { rerender } = renderHook(
      (value: UseListScrollInput) => useListScroll(value),
      { initialProps: props },
    )

    scrollY = 180
    fireEvent.scroll(window)
    frames.runFrame()

    expect(readKnowledgeListScroll(props.state)).toBe(180)

    rerender({ ...props, readyToRestore: true })
    frames.runFrames(10)
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('bounds insufficient-height waiting to eight frames and calls scrollTo as a fallback', () => {
    const props = input({ readyToRestore: true })
    saveKnowledgeListScroll(props.state, 864)
    scrollHeight = 0
    viewportHeight = 0

    renderHook(() => useListScroll(props))

    frames.runFrames(7)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(frames.pending()).toBe(1)

    frames.runFrame()
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({
      top: 864,
      behavior: 'auto',
    })
    expect(frames.pending()).toBe(0)

    frames.runFrames(20)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(frames.request).toHaveBeenCalledTimes(8)
    expect(readKnowledgeListScroll(props.state)).toBe(864)
  })

  it('skips restoration when disabled and supports passive throttled saving and synchronous flush', () => {
    const props = input({
      shouldRestore: false,
      readyToRestore: true,
    })
    saveKnowledgeListScroll(props.state, 864)
    const addEventListener = vi.spyOn(window, 'addEventListener')

    const { result } = renderHook(() => useListScroll(props))

    expect(addEventListener).toHaveBeenCalledWith(
      'scroll',
      expect.any(Function),
      { passive: true },
    )
    expect(frames.pending()).toBe(0)
    expect(scrollTo).not.toHaveBeenCalled()

    scrollY = 100
    fireEvent.scroll(window)
    scrollY = 220
    fireEvent.scroll(window)

    expect(frames.pending()).toBe(1)
    expect(readKnowledgeListScroll(props.state)).toBe(864)

    frames.runFrame()
    expect(readKnowledgeListScroll(props.state)).toBe(220)

    scrollY = 330
    fireEvent.scroll(window)
    expect(frames.pending()).toBe(1)

    result.current.flushScroll()

    expect(readKnowledgeListScroll(props.state)).toBe(330)
    expect(frames.pending()).toBe(0)
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('allows normal saving when there is no saved position', () => {
    const props = input()

    const { result } = renderHook(() => useListScroll(props))

    scrollY = 120
    result.current.flushScroll()
    expect(readKnowledgeListScroll(props.state)).toBe(120)

    scrollY = 240
    fireEvent.scroll(window)
    frames.runFrame()

    expect(readKnowledgeListScroll(props.state)).toBe(240)
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('finishes safely if scrollTo is unavailable', () => {
    vi.stubGlobal('scrollTo', undefined)

    const props = input({ readyToRestore: true })
    saveKnowledgeListScroll(props.state, 864)

    const { result } = renderHook(() => useListScroll(props))

    expect(frames.pending()).toBe(0)

    scrollY = 120
    result.current.flushScroll()
    expect(readKnowledgeListScroll(props.state)).toBe(120)
  })

  it('cancels an obsolete location frame and restores the new location only', () => {
    const props = input({ readyToRestore: true })
    const nextState = { ...props.state, query: '理论' }

    saveKnowledgeListScroll(props.state, 400)
    saveKnowledgeListScroll(nextState, 700)

    const { rerender } = renderHook(
      (value: UseListScrollInput) => useListScroll(value),
      { initialProps: props },
    )

    rerender({
      ...props,
      state: nextState,
      locationKey: 'location-b',
    })
    frames.runFrame()

    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({
      top: 700,
      behavior: 'auto',
    })
    expect(readKnowledgeListScroll(props.state)).toBe(400)
  })

  it('cleans up pending restoration and listeners on unmount', () => {
    const props = input({ readyToRestore: true })
    saveKnowledgeListScroll(props.state, 864)

    const removeEventListener = vi.spyOn(window, 'removeEventListener')
    const { result, unmount } = renderHook(() => useListScroll(props))
    const flushScroll = result.current.flushScroll

    unmount()

    expect(frames.pending()).toBe(0)

    for (const eventType of ['scroll', 'wheel', 'touchstart', 'keydown']) {
      expect(removeEventListener).toHaveBeenCalledWith(
        eventType,
        expect.any(Function),
      )
    }

    scrollY = 200
    fireEvent.scroll(window)
    flushScroll()
    frames.runFrames(10)

    expect(scrollTo).not.toHaveBeenCalled()
    expect(readKnowledgeListScroll(props.state)).toBe(864)
    expect(frames.pending()).toBe(0)
  })

  it('cleans up pending save frames on unmount', () => {
    const props = input({ shouldRestore: false })
    saveKnowledgeListScroll(props.state, 864)

    const { unmount } = renderHook(() => useListScroll(props))

    scrollY = 200
    fireEvent.scroll(window)
    expect(frames.pending()).toBe(1)

    unmount()
    frames.runFrames(2)

    expect(frames.pending()).toBe(0)
    expect(readKnowledgeListScroll(props.state)).toBe(864)
  })

  it('survives StrictMode setup-cleanup-setup without losing restoration', () => {
    const props = input({ readyToRestore: true })
    saveKnowledgeListScroll(props.state, 864)

    function Wrapper({ children }: { children: ReactNode }) {
      return <StrictMode>{children}</StrictMode>
    }

    renderHook(() => useListScroll(props), { wrapper: Wrapper })

    frames.runFrame()

    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({
      top: 864,
      behavior: 'auto',
    })
    expect(frames.pending()).toBe(0)
  })

  it('saves and restores scrollTop on a dedicated scrollable containerRef when overflow-y is auto', () => {
    const container = document.createElement('div')
    container.style.overflowY = 'auto'
    let containerScrollTop = 0
    let containerScrollHeight = 2400
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      get: () => containerScrollTop,
      set: (value: number) => {
        containerScrollTop = value
      },
    })
    Object.defineProperty(container, 'scrollHeight', {
      configurable: true,
      get: () => containerScrollHeight,
    })
    Object.defineProperty(container, 'clientHeight', {
      configurable: true,
      get: () => 800,
    })
    container.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
      if (typeof options === 'object' && typeof options?.top === 'number') {
        containerScrollTop = options.top
      }
    })
    document.body.appendChild(container)

    const containerRef = { current: container }
    const props = input({
      shouldRestore: false,
      readyToRestore: true,
      containerRef,
    })

    const { result, unmount } = renderHook(() => useListScroll(props))
    containerScrollTop = 920
    fireEvent.scroll(container)
    frames.runFrame()
    expect(readKnowledgeListScroll(props.state)).toBe(920)

    containerScrollTop = 1140
    result.current.flushScroll()
    expect(readKnowledgeListScroll(props.state)).toBe(1140)
    unmount()

    containerScrollTop = 0
    containerScrollHeight = 2400
    const restoreProps = input({
      locationKey: 'location-container-return',
      shouldRestore: true,
      readyToRestore: true,
      containerRef,
    })
    renderHook(() => useListScroll(restoreProps))
    frames.runFrame()

    expect(container.scrollTo).toHaveBeenCalledWith({
      top: 1140,
      behavior: 'auto',
    })
    expect(containerScrollTop).toBe(1140)
    expect(scrollTo).not.toHaveBeenCalled()
    container.remove()
  })
})
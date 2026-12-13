import { createRef } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { ProjectPopover } from './ProjectPopover'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('repositions enlarged project controls within the visual viewport and releases all observers', () => {
  const viewport = Object.assign(new EventTarget(), { width: 352, height: 490, offsetLeft: 17, offsetTop: 30 })
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('visualViewport', viewport)
  const measure = vi.fn(() => new DOMRect(306, 512, 44, 44))
  const anchor = document.createElement('button')
  anchor.getBoundingClientRect = measure
  const panel = createRef<HTMLDivElement>()
  const observe = vi.fn()
  const disconnect = vi.fn()
  let notify: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notify = callback }
    observe = observe
    disconnect = disconnect
  })
  const size = { width: 244, height: 150 }
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => size.width)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => size.height)
  const { unmount } = render(
    <ProjectPopover anchor={anchor} panelRef={panel} variant="delete" error={null}>
      <button type="button">取消</button>
    </ProjectPopover>,
  )
  expect(observe).toHaveBeenCalledWith(panel.current, { box: 'border-box' })
  expect(panel.current).toHaveStyle({ left: '117px', top: '362px' })
  const button = screen.getByRole('button', { name: '取消' })
  button.focus()

  // Content can grow while open without any window resize or variant change.
  size.width = 306
  size.height = 380
  act(() => notify())
  expect(panel.current).toHaveStyle({ left: '55px', top: '132px' })
  viewport.offsetTop += 12
  act(() => { viewport.dispatchEvent(new Event('scroll')) })
  expect(panel.current).toHaveStyle({ left: '55px', top: '144px' })
  expect(button).toHaveFocus()

  unmount()
  expect(disconnect).toHaveBeenCalledOnce()
  measure.mockClear()
  viewport.dispatchEvent(new Event('resize'))
  viewport.dispatchEvent(new Event('scroll'))
  window.dispatchEvent(new Event('resize'))
  expect(measure).not.toHaveBeenCalled()
})

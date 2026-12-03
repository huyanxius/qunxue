import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TeachingSource } from '../teachingApi'
import { TeacherSources } from './TeacherSources'

const source: TeachingSource = {
  items: [{
    title: '课程讲义',
    material_id: null,
    document_id: 'doc',
    segments: [
      { segment_id: 'opening', text: '课文开头' },
      { segment_id: 'cited', text: '引用所在段落' },
    ],
  }],
}

const scroll = vi.fn()
const nativeScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')

function mediaPreference(initial: boolean) {
  let matches = initial
  const media = Object.defineProperty(new EventTarget(), 'matches', { get: () => matches })
  vi.stubGlobal('matchMedia', () => media)
  return (value: boolean) => {
    matches = value
    act(() => { media.dispatchEvent(new Event('change')) })
  }
}

beforeEach(() => {
  scroll.mockClear()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  if (nativeScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', nativeScroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

it('keeps normal scrolling and uses reduced motion only on the next selected source', () => {
  const changePreference = mediaPreference(false)
  const view = render(<TeacherSources source={source} selected={null} />)
  expect(scroll).not.toHaveBeenCalled()
  view.rerender(<TeacherSources source={source} selected="cited" />)
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ behavior: 'smooth', block: 'nearest' })

  changePreference(true)
  expect(scroll).toHaveBeenCalledTimes(1)
  view.rerender(<TeacherSources source={source} selected="opening" />)
  expect(scroll).toHaveBeenCalledTimes(2)
  expect(scroll).toHaveBeenLastCalledWith({ behavior: 'instant', block: 'nearest' })
  expect(scroll.mock.contexts.at(-1)).toHaveAttribute('aria-current', 'location')
  expect(scroll.mock.contexts.at(-1)).toHaveAttribute('data-segment-id', 'opening')
})

it('lands instantly for an initial reduced-motion visit and preserves a fresh read of the same citation', () => {
  const changePreference = mediaPreference(true)
  const view = render(<TeacherSources source={source} selected="cited" />)
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ behavior: 'instant', block: 'nearest' })

  changePreference(false)
  expect(scroll).toHaveBeenCalledTimes(1)
  view.rerender(<TeacherSources source={{ items: [...source.items] }} selected="cited" />)
  expect(scroll).toHaveBeenCalledTimes(2)
  expect(scroll).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'nearest' })
})

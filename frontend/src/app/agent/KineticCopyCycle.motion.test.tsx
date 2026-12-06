import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { KineticCopyCycle } from './KineticCopyCycle'
import { ResearchPromptCarousel } from './ResearchPromptCarousel'

const firstTopic = '为什么同一课堂里有人总是沉默？'
const secondTopic = '为什么短视频越刷越难停下来？'
const intro = '你想研究什么？'
const phaseNode = () => document.querySelector('[data-copy-phase]')
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

function mockMotion(initial = false) {
  let reduced = initial
  const media = new EventTarget()
  const on = vi.spyOn(media, 'addEventListener')
  const off = vi.spyOn(media, 'removeEventListener')
  const query = '(prefers-reduced-motion: reduce)'
  Object.defineProperty(media, 'matches', { get: () => reduced })
  vi.stubGlobal('matchMedia', vi.fn((name: string) => name === query ? media : undefined))

  return {
    set(value: boolean, publish = true) {
      reduced = value
      if (publish) act(() => { media.dispatchEvent(new Event('change')) })
    },
    attached: () => on.mock.calls.length,
    detached: () => off.mock.calls.length,
  }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Agent prompt motion preferences', () => {
  it('stabilizes the same active choice during its pending exit and keeps it selectable', () => {
    const motion = mockMotion()
    const onSelect = vi.fn()
    render(<ResearchPromptCarousel onSelect={onSelect} />)
    advance(5_460)
    const chosen = screen.getByRole('button', { name: firstTopic })
    chosen.focus()
    advance(3_740)
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'exiting')

    motion.set(true)
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'resting')
    expect(screen.getByRole('button', { name: firstTopic })).toBe(chosen)
    expect(chosen).toHaveFocus()
    advance(10_000)
    expect(screen.getByRole('button', { name: firstTopic })).toBeEnabled()
    fireEvent.click(chosen)
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(firstTopic)
  })

  it('keeps the cold reduced invitation still, then starts the usual first cycle in the open page', () => {
    const motion = mockMotion(true)
    render(<ResearchPromptCarousel onSelect={vi.fn()} />)
    expect(screen.getByRole('button', { name: intro })).toBeDisabled()
    advance(10_000)
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'resting')

    motion.set(false)
    expect(screen.getByRole('button', { name: intro })).toBeDisabled()
    advance(4_999)
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'resting')
    advance(1)
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'exiting')
    advance(460)
    expect(screen.getByRole('button', { name: firstTopic })).toBeEnabled()
  })

  it('resumes from an already shown choice without resetting through the invitation', () => {
    const motion = mockMotion()
    render(<ResearchPromptCarousel onSelect={vi.fn()} />)
    advance(6_220)
    motion.set(true)
    advance(10_000)
    expect(screen.getByRole('button', { name: firstTopic })).toBeEnabled()

    motion.set(false)
    expect(screen.getByRole('button', { name: firstTopic })).toBeEnabled()
    advance(3_739)
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'resting')
    advance(1)
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'exiting')
    advance(460)
    expect(screen.getByRole('button', { name: secondTopic })).toBeEnabled()
  })

  it('does not swap a due topic while the media change notification is still queued', () => {
    const motion = mockMotion()
    render(<ResearchPromptCarousel onSelect={vi.fn()} />)
    advance(9_200)
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'exiting')
    motion.set(true, false)
    advance(460)
    expect(screen.getByRole('button', { name: firstTopic })).toBeEnabled()
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'resting')
    motion.set(true)
    advance(8_100)
    expect(screen.getByRole('button', { name: firstTopic })).toBeEnabled()
  })

  it('settles a pending message replacement immediately and releases its timer and subscription', () => {
    const motion = mockMotion()
    const original = [['first'], ['second']]
    const replacement = [['replacement'], ['replacement continuation']]
    const { rerender, unmount } = render(<KineticCopyCycle messages={original} />)
    advance(760)
    expect(screen.getByText('first')).toBeVisible()
    rerender(<KineticCopyCycle messages={replacement} />)
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'exiting')
    motion.set(true)
    expect(screen.getByText('replacement', { exact: true })).toBeVisible()
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'resting')
    expect(screen.queryByText('first')).not.toBeInTheDocument()
    advance(9_000)
    expect(screen.getByText('replacement', { exact: true })).toBeVisible()
    motion.set(false)
    expect(vi.getTimerCount()).toBe(1)
    expect(motion.attached()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(motion.detached()).toBe(1)
  })

  it('starts a fresh sequence for different messages or a new active session without changing ordinary timings', () => {
    mockMotion()
    const original = [['first'], ['second']]
    const replacement = [['new first'], ['new second']]
    const { rerender } = render(<KineticCopyCycle messages={original} />)
    advance(4_660)
    expect(screen.getByText('second')).toBeVisible()

    rerender(<KineticCopyCycle messages={replacement} />)
    expect(phaseNode()).toHaveAttribute('data-copy-phase', 'exiting')
    advance(459)
    expect(screen.getByText('second')).toBeVisible()
    advance(1)
    expect(screen.getByText('new first')).toBeVisible()
    advance(4_660)
    expect(screen.getByText('new second')).toBeVisible()

    rerender(<KineticCopyCycle active={false} messages={replacement} />)
    expect(screen.getByText('new first')).toBeVisible()
    advance(5_000)
    expect(screen.getByText('new first')).toBeVisible()
    rerender(<KineticCopyCycle messages={replacement} />)
    advance(4_660)
    expect(screen.getByText('new second')).toBeVisible()
  })
})

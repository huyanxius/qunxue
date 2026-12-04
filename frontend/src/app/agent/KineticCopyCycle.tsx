import { useEffect, useMemo, useRef, useState, type CSSProperties, type ElementType } from 'react'

import { prefersReducedMotion } from '../../styles/appearanceSubscriptions'
import { useReducedMotion } from '../../styles/useReducedMotion'

import './kinetic-copy-cycle.css'

export type KineticCopyMessage =
  | readonly string[]
  | {
      lines: readonly string[]
      prefix?: string
      className?: string
      prefixClassName?: string
    }

export interface KineticCopyCycleProps {
  messages: readonly KineticCopyMessage[]
  active?: boolean
  as?: ElementType
  ariaLabel?: string
  className?: string
  firstCycleMs?: number
  cycleMs?: number
  loopStartIndex?: number
  motionMode?: 'line' | 'characters'
  onMessageChange?: (index: number) => void
}

type CopyPhase = 'entering' | 'resting' | 'exiting'

const ENTER_DURATION_MS = 760
const EXIT_DURATION_MS = 460
const DEFAULT_CYCLE_MS = 4_200

function messageParts(message: KineticCopyMessage) {
  return Array.isArray(message)
    ? { lines: message as readonly string[] }
    : (message as Exclude<KineticCopyMessage, readonly string[]>)
}

/** 裁切字幕完整退场后再换文案，避免相邻研究题目重叠或跳字。 */
export function KineticCopyCycle({
  messages,
  active = true,
  as: Tag = 'div',
  ariaLabel,
  className = '',
  firstCycleMs = DEFAULT_CYCLE_MS,
  cycleMs = DEFAULT_CYCLE_MS,
  loopStartIndex = 0,
  motionMode = 'line',
  onMessageChange,
}: KineticCopyCycleProps) {
  const [renderedMessages, setRenderedMessages] = useState(messages)
  const [copyIndex, setCopyIndex] = useState(0)
  const [phase, setPhase] = useState<CopyPhase>('entering')
  const reducedMotion = useReducedMotion()
  const visiblePhase = reducedMotion ? 'resting' : phase

  // A change of content or timing starts a new sequence. A change of OS preference only pauses it.
  const sequence = useMemo(
    () => ({ active, cycleMs, firstCycleMs, loopStartIndex, renderedMessages }),
    [active, cycleMs, firstCycleMs, loopStartIndex, renderedMessages],
  )
  const rotationRef = useRef<{ sequence: typeof sequence; hasAdvanced: boolean } | null>(null)

  useEffect(() => {
    onMessageChange?.(copyIndex)
  }, [copyIndex, onMessageChange])

  useEffect(() => {
    if (messages === renderedMessages) return

    if (!active || reducedMotion) {
      setRenderedMessages(messages)
      setCopyIndex(0)
      setPhase('resting')
      return
    }

    setPhase('exiting')
    const replacementTimer = window.setTimeout(() => {
      setRenderedMessages(messages)
      setCopyIndex(0)
      setPhase(prefersReducedMotion() ? 'resting' : 'entering')
    }, EXIT_DURATION_MS)

    return () => window.clearTimeout(replacementTimer)
  }, [active, messages, reducedMotion, renderedMessages])

  useEffect(() => {
    const { active, cycleMs, firstCycleMs, loopStartIndex, renderedMessages } = sequence
    if (messages !== renderedMessages) return

    const previous = rotationRef.current
    const rotation = previous?.sequence === sequence ? previous : { sequence, hasAdvanced: false }
    const starting = rotation !== previous
    rotationRef.current = rotation

    if (starting) setCopyIndex(0)
    const entering = active && !reducedMotion && starting
    setPhase(entering ? 'entering' : 'resting')
    if (!active || reducedMotion || renderedMessages.length < 2) return

    let exitTimer: number | null = null
    let swapTimer: number | null = null
    let restTimer = entering ? window.setTimeout(() => setPhase('resting'), ENTER_DURATION_MS) : null
    const nextExitDelay = Math.max(0, cycleMs - EXIT_DURATION_MS)

    // A timer already due must also consult the live preference if the media event is still queued.
    const settleIfReduced = () => {
      if (!prefersReducedMotion()) return false
      setPhase('resting')
      return true
    }

    const scheduleExit = (delay: number) => {
      exitTimer = window.setTimeout(() => {
        if (settleIfReduced()) return
        setPhase('exiting')
        swapTimer = window.setTimeout(() => {
          if (settleIfReduced()) return
          rotation.hasAdvanced = true
          setCopyIndex((current) =>
            current + 1 < renderedMessages.length ? current + 1 : loopStartIndex,
          )
          setPhase('entering')
          restTimer = window.setTimeout(() => setPhase('resting'), ENTER_DURATION_MS)
          scheduleExit(nextExitDelay)
        }, EXIT_DURATION_MS)
      }, delay)
    }

    scheduleExit(rotation.hasAdvanced ? nextExitDelay : firstCycleMs)

    return () => {
      if (exitTimer !== null) window.clearTimeout(exitTimer)
      if (swapTimer !== null) window.clearTimeout(swapTimer)
      if (restTimer !== null) window.clearTimeout(restTimer)
    }
  }, [messages, reducedMotion, sequence])

  if (renderedMessages.length === 0) return null

  const message = messageParts(renderedMessages[copyIndex % renderedMessages.length])

  return (
    <Tag
      aria-hidden={ariaLabel ? undefined : true}
      aria-label={ariaLabel}
      data-copy-index={copyIndex}
      data-copy-phase={visiblePhase}
      data-copy-motion-mode={motionMode}
      className={`kinetic-copy-cycle kinetic-copy-cycle-${visiblePhase} ${className}`}
    >
      {message.lines.map((line, lineIndex) => (
        <span key={`${copyIndex}-${line}`} className="kinetic-copy-line">
          <span
            className={`kinetic-copy-line-inner ${message.prefix ? 'kinetic-copy-line-inner-prefixed' : ''} ${message.className ?? ''}`}
            style={
              {
                '--kinetic-copy-line-index': lineIndex,
                '--kinetic-copy-line-reverse-index': message.lines.length - lineIndex - 1,
              } as CSSProperties
            }
          >
            {lineIndex === 0 && message.prefix ? (
              <span className={`kinetic-copy-prefix ${message.prefixClassName ?? ''}`}>
                {message.prefix}
              </span>
            ) : null}
            {motionMode === 'characters'
              ? Array.from(line).map((character, characterIndex, characters) => (
                  <span
                    key={`${character}-${characterIndex}`}
                    aria-hidden="true"
                    className="kinetic-copy-character"
                    style={
                      {
                        '--kinetic-copy-character-index': characterIndex,
                        '--kinetic-copy-character-reverse-index':
                          characters.length - characterIndex - 1,
                      } as CSSProperties
                    }
                  >
                    {character === ' ' ? '\u00a0' : character}
                  </span>
                ))
              : line}
          </span>
        </span>
      ))}
    </Tag>
  )
}

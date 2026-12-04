import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'

import {
  knowledgeListContextKey,
  readKnowledgeListScroll,
  saveKnowledgeListScroll,
} from './listContext'
import type { KnowledgeUrlState } from './urlState'

export interface UseListScrollInput {
  state: KnowledgeUrlState
  /** 由 app/ 路由层注入；未提供时使用稳定默认值。 */
  locationKey?: string
  /** 当前历史条目是否允许恢复；缺省为 true。 */
  shouldRestore?: boolean
  /** 目录和当前列表已达到可以恢复的位置。 */
  readyToRestore: boolean
  /** 列表主滚动容器（桌面工作台下为 `.knowledge-library__content`，移动端回退 window）。 */
  containerRef?: RefObject<HTMLElement | null>
}

interface ScrollController {
  flush: () => void
  updateReady: () => void
}

const DEFAULT_LOCATION_KEY = 'knowledge-list-default'
const MAX_RESTORE_FRAMES = 8

function isElementScrollable(element: HTMLElement | null | undefined): element is HTMLElement {
  if (!element || typeof window === 'undefined') return false
  if (element.scrollTop > 0) return true
  const overflowY = window.getComputedStyle(element).overflowY
  if (overflowY !== 'auto' && overflowY !== 'scroll' && overflowY !== 'overlay') {
    return false
  }
  return element.scrollHeight > element.clientHeight
}

export function useListScroll({
  state,
  locationKey = DEFAULT_LOCATION_KEY,
  shouldRestore = true,
  readyToRestore,
  containerRef,
}: UseListScrollInput): { flushScroll: () => void } {
  const latestStateRef = useRef(state)
  const readyRef = useRef(readyToRestore)
  const handledLocationKeyRef = useRef<string | undefined>(undefined)
  const controllerRef = useRef<ScrollController | undefined>(undefined)
  const contextKey = knowledgeListContextKey(state)

  useLayoutEffect(() => {
    latestStateRef.current = state
    readyRef.current = readyToRestore
  })

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return

    let active = true
    let restoreFrame: number | undefined
    let saveFrame: number | undefined
    let restoreAttempts = 0

    const container = containerRef?.current ?? null

    function activeScrollContainer(): HTMLElement | null {
      const current = containerRef?.current ?? container
      return isElementScrollable(current) ? current : null
    }

    function currentScrollY(): number {
      const target = activeScrollContainer()
      return target ? target.scrollTop : window.scrollY
    }

    function availableScrollHeight(): number {
      const target = activeScrollContainer()
      if (target) {
        return Math.max(0, target.scrollHeight - target.clientHeight)
      }
      const scrollHeight = Math.max(
        document.documentElement.scrollHeight,
        document.body?.scrollHeight ?? 0,
      )
      return Math.max(0, scrollHeight - window.innerHeight)
    }

    function canScroll(): boolean {
      const target = activeScrollContainer()
      return Boolean(target) || typeof window.scrollTo === 'function'
    }

    function applyScroll(top: number): void {
      const target = activeScrollContainer()
      if (target) {
        if (typeof target.scrollTo === 'function') {
          target.scrollTo({ top, behavior: 'auto' })
        } else {
          target.scrollTop = top
        }
        return
      }
      window.scrollTo({ top, behavior: 'auto' })
    }

    if (handledLocationKeyRef.current !== locationKey) {
      handledLocationKeyRef.current = undefined
    }

    const initialScrollY = currentScrollY()
    const targetY = shouldRestore &&
      handledLocationKeyRef.current !== locationKey
      ? readKnowledgeListScroll(latestStateRef.current)
      : undefined
    let waiting = targetY !== undefined

    function cancelRestoreFrame() {
      if (restoreFrame === undefined) return
      window.cancelAnimationFrame(restoreFrame)
      restoreFrame = undefined
    }

    function cancelSaveFrame() {
      if (saveFrame === undefined) return
      window.cancelAnimationFrame(saveFrame)
      saveFrame = undefined
    }

    function removeInterruptListeners() {
      window.removeEventListener('wheel', abandonRestore)
      window.removeEventListener('touchstart', abandonRestore)
      window.removeEventListener('keydown', abandonRestore)
    }

    function finishRestore() {
      waiting = false
      handledLocationKeyRef.current = locationKey
      cancelRestoreFrame()
      removeInterruptListeners()
    }

    function abandonRestore() {
      if (!active || !waiting) return
      finishRestore()
    }

    function flush() {
      if (!active || waiting) return

      cancelSaveFrame()
      saveKnowledgeListScroll(
        latestStateRef.current,
        currentScrollY(),
      )
    }

    function saveOnFrame() {
      saveFrame = undefined
      if (!active || waiting) return

      saveKnowledgeListScroll(
        latestStateRef.current,
        currentScrollY(),
      )
    }

    function onScroll() {
      if (!active) return

      const scrollY = currentScrollY()

      if (waiting) {
        // 列表尚未撑开时，浏览器可能把位置钳回 0。
        // 此类事件既不能覆盖旧位置，也不能提前终止恢复。
        // 本 Hook 的 scrollTo 只在 finishRestore 后调用，
        // 因而等待阶段实际发生的非零位移视为外部滚动打断。
        if (
          scrollY === 0 ||
          scrollY === initialScrollY
        ) {
          return
        }

        abandonRestore()
      }

      if (saveFrame === undefined) {
        saveFrame = window.requestAnimationFrame(saveOnFrame)
      }
    }

    function restoreOnFrame() {
      restoreFrame = undefined

      if (
        !active ||
        !waiting ||
        !readyRef.current ||
        targetY === undefined
      ) {
        return
      }

      if (!canScroll()) {
        finishRestore()
        return
      }

      restoreAttempts += 1

      const availableScrollY = availableScrollHeight()

      if (
        availableScrollY >= targetY ||
        restoreAttempts >= MAX_RESTORE_FRAMES
      ) {
        // 先解除等待，避免自身 scrollTo 产生的滚动事件被当作打断。
        // 最后一帧仍请求目标位置，由浏览器负责钳制到可达高度。
        finishRestore()

        try {
          applyScroll(targetY)
        } catch {
          // 不支持滚动的运行环境也必须结束恢复，不能持续锁住保存。
        }
        return
      }

      restoreFrame = window.requestAnimationFrame(restoreOnFrame)
    }

    function updateReady() {
      if (!active || !waiting) return

      if (!readyRef.current) {
        cancelRestoreFrame()
        return
      }

      if (!canScroll()) {
        finishRestore()
        return
      }

      if (restoreFrame === undefined) {
        restoreFrame = window.requestAnimationFrame(restoreOnFrame)
      }
    }

    const controller: ScrollController = {
      flush,
      updateReady,
    }
    controllerRef.current = controller

    window.addEventListener('scroll', onScroll, { passive: true })
    container?.addEventListener('scroll', onScroll, { passive: true })

    if (waiting) {
      window.addEventListener('wheel', abandonRestore, {
        passive: true,
      })
      window.addEventListener('touchstart', abandonRestore, {
        passive: true,
      })
      window.addEventListener('keydown', abandonRestore, {
        passive: true,
      })
      updateReady()
    }

    return () => {
      active = false
      cancelRestoreFrame()
      cancelSaveFrame()
      removeInterruptListeners()
      window.removeEventListener('scroll', onScroll)
      container?.removeEventListener('scroll', onScroll)

      if (controllerRef.current === controller) {
        controllerRef.current = undefined
      }
    }
  }, [containerRef, contextKey, locationKey, shouldRestore])

  useLayoutEffect(() => {
    controllerRef.current?.updateReady()
  }, [contextKey, locationKey, readyToRestore, shouldRestore])

  const flushScroll = useCallback(() => {
    controllerRef.current?.flush()
  }, [])

  return { flushScroll }
}
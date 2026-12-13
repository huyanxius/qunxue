import { useLayoutEffect, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

const mobileWidth = 760
const inset = 8

/** Project creation, actions and confirmation share one anchor and keyboard-aware viewport policy. */
export function ProjectPopover({ anchor, panelRef, variant, error, children }: {
  anchor: HTMLElement | null
  panelRef: RefObject<HTMLDivElement | null>
  variant: 'menu' | 'rename' | 'delete'
  error: string | null
  children: ReactNode
}) {
  const [position, setPosition] = useState({ left: 0, top: 0 })
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!anchor || !panel) return
    const viewport = window.visualViewport
    const place = () => {
      const rect = anchor.getBoundingClientRect()
      const visible = window.innerWidth <= mobileWidth ? viewport : null
      const x = visible?.offsetLeft ?? 0
      const y = visible?.offsetTop ?? 0
      const width = visible?.width ?? window.innerWidth
      const height = visible?.height ?? window.innerHeight
      const left = Math.max(x + inset, Math.min(rect.right + inset, x + width - (panel.offsetWidth || 244) - inset))
      const top = Math.max(y + inset, Math.min(rect.top, y + height - (panel.offsetHeight || 180) - inset))
      setPosition((last) => last.left === left && last.top === top ? last : { left, top })
    }
    place()
    // Enlarged controls or reflowed text can change the panel without a viewport resize.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    observer?.observe(panel, { box: 'border-box' })
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    return () => {
      observer?.disconnect()
      viewport?.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
    }
  }, [anchor, panelRef, variant, error])

  const drawer = window.innerWidth <= mobileWidth ? anchor?.closest('.desktop-rail') : null
  return createPortal(
    <div ref={panelRef} className={`agent-conversation-history__popover is-${variant}`} style={position}>
      {children}
      {error ? <p role="alert">{error}</p> : null}
    </div>,
    drawer ?? anchor?.closest('.app-frame') ?? document.body,
  )
}

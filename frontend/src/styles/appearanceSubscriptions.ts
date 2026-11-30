type Subscribe = (notify: () => void) => () => void

/** Only the first consumer attaches browser listeners; the last releases them. */
function shareSubscription(attach: Subscribe): Subscribe {
  const listeners = new Set<() => void>()
  let detach: (() => void) | undefined

  return (notify) => {
    // Two subscriptions of the same callback still have independent lifetimes.
    const listener = () => notify()
    listeners.add(listener)
    if (listeners.size === 1) detach = attach(() => listeners.forEach((next) => next()))

    return () => {
      if (listeners.delete(listener) && listeners.size === 0) {
        detach?.()
        detach = undefined
      }
    }
  }
}

function createMediaPreference(query: string) {
  const readMedia = () => typeof window === 'undefined' ? undefined : window.matchMedia?.(query)
  let activeMedia: MediaQueryList | undefined

  return {
    getSnapshot: () => (activeMedia ?? readMedia())?.matches ?? false,
    subscribe: shareSubscription((notify) => {
      const media = readMedia()
      activeMedia = media
      media?.addEventListener?.('change', notify)
      return () => {
        media?.removeEventListener?.('change', notify)
        activeMedia = undefined
      }
    }),
  }
}

const systemDark = createMediaPreference('(prefers-color-scheme: dark)')
const reducedMotion = createMediaPreference('(prefers-reduced-motion: reduce)')

export const subscribeToResolvedScheme = shareSubscription((notify) => {
  const stopMedia = systemDark.subscribe(notify)
  const observer = new MutationObserver(notify)
  // CSS owns the scheme; explicit previews may use a root style, class or data-theme.
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] })
  return () => {
    observer.disconnect()
    stopMedia()
  }
})

export function isResolvedSchemeDark() {
  if (typeof window === 'undefined') return false
  const scheme = window.getComputedStyle(document.documentElement).colorScheme
  if (scheme === 'dark' || scheme === 'light') return scheme === 'dark'
  return systemDark.getSnapshot()
}

export const subscribeToReducedMotion = reducedMotion.subscribe
export const prefersReducedMotion = reducedMotion.getSnapshot

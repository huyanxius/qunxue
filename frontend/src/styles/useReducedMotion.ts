import { useSyncExternalStore } from 'react'
import { prefersReducedMotion, subscribeToReducedMotion } from './appearanceSubscriptions'

/** React consumers share the same browser subscription as imperative surfaces. */
export function useReducedMotion() {
  return useSyncExternalStore(subscribeToReducedMotion, prefersReducedMotion, () => false)
}

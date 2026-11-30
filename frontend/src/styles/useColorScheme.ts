import { useSyncExternalStore } from 'react'
import { isResolvedSchemeDark, subscribeToResolvedScheme } from './appearanceSubscriptions'

/** CSS handles surface colors; WebGL uniforms need the same resolved appearance as a boolean. */
export function useColorScheme() {
  return useSyncExternalStore(subscribeToResolvedScheme, isResolvedSchemeDark, () => false)
}

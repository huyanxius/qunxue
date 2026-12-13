import { createContext } from 'react'

// The hosting page owns navigation. An embedded section without a reload
// action can still report an unavailable module without a dead button.
export const SectionReloadContext = createContext<(() => void) | undefined>(undefined)

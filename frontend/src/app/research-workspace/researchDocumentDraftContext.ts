import { createContext } from 'react'

import type { DocumentDraftRuntime } from './documentDraftRuntime'

export const ResearchDocumentDraftContext = createContext<DocumentDraftRuntime | null>(null)

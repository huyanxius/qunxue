import { type PropsWithChildren, useLayoutEffect, useState } from 'react'

import { useAccount } from '../../modules/account'
import { draftPrincipal } from './documentDraftRuntime'
import { createResearchDocumentExportRuntime, ResearchDocumentExportContext } from './researchDocumentExportRuntime'

// An already-requested download may outlive the Workbench, but never its login.
export function ResearchDocumentExportProvider({ children }: PropsWithChildren) {
  const { sessionState } = useAccount()
  const [runtime] = useState(createResearchDocumentExportRuntime)
  const principal = sessionState.status === 'authenticated'
    ? draftPrincipal(sessionState.session.user.userId, sessionState.session.sessionId)
    : null
  useLayoutEffect(() => {
    runtime.activate(principal)
    return () => { runtime.activate(null) }
  }, [principal, runtime])
  return <ResearchDocumentExportContext.Provider value={runtime}>{children}</ResearchDocumentExportContext.Provider>
}

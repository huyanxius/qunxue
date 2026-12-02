import { type PropsWithChildren, useEffect, useLayoutEffect, useState } from 'react'

import { useAccount } from '../../modules/account'
import { createDocumentDraftRuntime, draftPrincipal } from './documentDraftRuntime'
import { ResearchDocumentDraftContext } from './researchDocumentDraftContext'

export function ResearchDocumentDraftProvider({ children }: PropsWithChildren) {
  const { sessionState } = useAccount()
  const [runtime] = useState(createDocumentDraftRuntime)
  const principal = sessionState.status === 'authenticated'
    ? draftPrincipal(sessionState.session.user.userId, sessionState.session.sessionId)
    : null
  const temporary = sessionState.status === 'loading' || sessionState.status === 'error'

  useLayoutEffect(() => runtime.activate(principal, temporary), [principal, runtime, temporary])

  useEffect(() => {
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    function sync() {
      if (runtime.hasDrafts()) window.addEventListener('beforeunload', warn)
      else window.removeEventListener('beforeunload', warn)
    }
    const unsubscribe = runtime.subscribe(sync)
    sync()
    return () => {
      unsubscribe()
      window.removeEventListener('beforeunload', warn)
    }
  }, [runtime])

  return <ResearchDocumentDraftContext.Provider value={runtime}>{children}</ResearchDocumentDraftContext.Provider>
}

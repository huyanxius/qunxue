import { useEffect, useMemo, type PropsWithChildren } from 'react'

import { usePrivateQueryKey } from '../../query/privateQueryKey'
import { ResearchMaterialLibrarySessionContext, type ResearchMaterialLibraryReceiptStore } from './researchMaterialLibraryReturn'

export function ResearchMaterialLibrarySessionProvider({ children }: PropsWithChildren) {
  const [, account, session] = usePrivateQueryKey()
  // Give each continuous login its own private in-memory store, without remounting its children.
  const store = useMemo<ResearchMaterialLibraryReceiptStore | null>(() => account && session ? new Map() : null, [account, session])
  useEffect(() => () => store?.clear(), [store])
  return <ResearchMaterialLibrarySessionContext.Provider value={store}>{children}</ResearchMaterialLibrarySessionContext.Provider>
}

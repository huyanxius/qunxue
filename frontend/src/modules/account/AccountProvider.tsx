import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PropsWithChildren } from 'react'

import { privateQueryPrefix, PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { AccountContext, type AccountContextValue } from './accountContext'
import {
  getCurrentSessionViaApi,
  loginViaApi,
  logoutViaApi,
  registerViaApi,
  sendRegistrationCodeViaApi,
  watchSessionRejection,
} from './accountApi'
import type { AccountSession, AccountSessionState } from './types'

const sessionQueryKey = ['account', 'session'] as const

function sessionOwner(session: AccountSession | null | undefined) {
  return session ? JSON.stringify([session.user.userId, session.sessionId]) : null
}

function clearPrivateQueries(queryClient: QueryClient) {
  const filters = { queryKey: privateQueryPrefix }
  void queryClient.cancelQueries(filters)
  queryClient.removeQueries(filters)
}

export function AccountProvider({ children }: PropsWithChildren) {
  const queryClient = useQueryClient()
  const [expired, setExpired] = useState(false)
  const pendingLogouts = useRef(new Map<string, Promise<boolean>>())
  const sessionQuery = useQuery({
    queryKey: sessionQueryKey,
    queryFn: async ({ signal }) => {
      const session = await getCurrentSessionViaApi(signal)
      signal.throwIfAborted()
      const previous = queryClient.getQueryData<AccountSession | null>(sessionQueryKey)
      if (previous && sessionOwner(previous) !== sessionOwner(session)) clearPrivateQueries(queryClient)
      return session
    },
    retry: false,
  })
  const loginMutation = useMutation({ mutationFn: ({ email, password }: { email: string; password: string }) => loginViaApi(email, password) })
  const registerMutation = useMutation({ mutationFn: ({ email, password, verificationCode }: { email: string; password: string; verificationCode: string }) => registerViaApi(email, password, verificationCode) })
  const registrationCodeMutation = useMutation({ mutationFn: sendRegistrationCodeViaApi })
  const logoutMutation = useMutation({ mutationFn: logoutViaApi })

  const replaceSession = useCallback((session: AccountSession | null, expired: boolean) => {
    void queryClient.cancelQueries({ queryKey: sessionQueryKey })
    clearPrivateQueries(queryClient)
    setExpired(expired)
    queryClient.setQueryData(sessionQueryKey, session)
  }, [queryClient])

  useEffect(() => watchSessionRejection(() => {
    const established = queryClient.getQueryData<AccountSession | null>(sessionQueryKey)
    if (established) replaceSession(null, true)
  }), [queryClient, replaceSession])

  const sessionState: AccountSessionState = useMemo(() => expired
    ? { status: 'expired' }
    : sessionQuery.isPending
    ? { status: 'loading' }
    : sessionQuery.isError
      ? { status: 'error' }
      : sessionQuery.data
        ? { status: 'authenticated', session: sessionQuery.data }
        : { status: 'anonymous' }, [expired, sessionQuery.data, sessionQuery.isError, sessionQuery.isPending])

  const value = useMemo<AccountContextValue>(() => ({
    sessionState,
    async login(email, password) {
      const session = await loginMutation.mutateAsync({ email, password })
      replaceSession(session, false)
      return session
    },
    async register(email, password, verificationCode) {
      const session = await registerMutation.mutateAsync({ email, password, verificationCode })
      replaceSession(session, false)
      return session
    },
    sendRegistrationCode: (email) => registrationCodeMutation.mutateAsync(email),
    async logout(onSucceeded) {
      const currentOwner = () => sessionOwner(queryClient.getQueryData<AccountSession | null>(sessionQueryKey))
      const owner = currentOwner()
      const inFlight = pendingLogouts.current
      let pending = owner === null ? undefined : inFlight.get(owner)
      if (!pending) {
        const operation = logoutMutation.mutateAsync().then(() => {
          // A late success belongs to the session that started the request.
          if (currentOwner() !== owner) return false
          replaceSession(null, false)
          return true
        })
        pending = operation
        if (owner !== null) {
          inFlight.set(owner, operation)
          const release = () => { inFlight.delete(owner) }
          void operation.then(release, release)
        }
      }
      if (await pending) onSucceeded?.()
    },
    retrySession: () => void sessionQuery.refetch(),
    verifyCurrentSession: (signal) => getCurrentSessionViaApi(signal, true),
  }), [
    loginMutation,
    logoutMutation,
    registerMutation,
    registrationCodeMutation,
    queryClient,
    replaceSession,
    sessionQuery,
    sessionState,
  ])

  return (
    <AccountContext.Provider value={value}>
      <PrivateQuerySessionContext.Provider value={sessionState.status === 'authenticated' ? sessionState.session : null}>
        {children}
      </PrivateQuerySessionContext.Provider>
    </AccountContext.Provider>
  )
}

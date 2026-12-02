import { createContext, useContext } from 'react'

import type { AccountSession, AccountSessionState } from './types'

export type AccountContextValue = {
  sessionState: AccountSessionState
  login(email: string, password: string): Promise<AccountSession>
  register(email: string, password: string, verificationCode: string): Promise<AccountSession>
  sendRegistrationCode(email: string): Promise<{ resendAfterSeconds: number }>
  logout(onSucceeded?: () => void): Promise<void>
  retrySession(): void
  verifyCurrentSession(signal?: AbortSignal): Promise<AccountSession | null>
}

const anonymousAccount: AccountContextValue = {
  sessionState: { status: 'anonymous' },
  login: async () => {
    throw new Error('AccountProvider is missing.')
  },
  register: async () => {
    throw new Error('AccountProvider is missing.')
  },
  sendRegistrationCode: async () => {
    throw new Error('AccountProvider is missing.')
  },
  logout: async (_onSucceeded) => undefined,
  retrySession: () => undefined,
  verifyCurrentSession: async () => null,
}

export const AccountContext = createContext<AccountContextValue>(anonymousAccount)

export function useAccount() {
  return useContext(AccountContext)
}

import { AccountManagementRequestError, type AccountPreferences, type AccountProfile } from './accountManagementModels'

export type ErrorEnvelope = {
  error?: {
    code?: string
    message?: string
  }
}

// This structural seam is shared with the still-raw PATCH responses. The SDK
// read must also satisfy the same compatibility shape at compile time.
export type RawPreferences = {
  locale: string
  timezone: string
  research_updates_enabled: boolean
  model_improvement_allowed: boolean
  consent_policy_version: string
  consent_updated_at: string | null
  version: number
}

export type RawAccount = {
  user_id: string
  email: string
  display_name: string | null
  role: AccountProfile['role']
  status: AccountProfile['status']
  version: number
  created_at: string
  updated_at: string
  last_login_at: string | null
  is_protected_admin: boolean
  preferences: RawPreferences
}

export function accountJson<T>(result: { data?: T; error?: ErrorEnvelope; response?: Response }): T {
  if (result.data !== undefined) return result.data
  const failure = result.error
  throw new AccountManagementRequestError(
    failure?.error?.message ?? '账户服务暂时不可用。',
    result.response?.status,
    failure?.error?.code,
  )
}

export function toPreferences(value: RawPreferences): AccountPreferences {
  return {
    locale: value.locale,
    timezone: value.timezone,
    researchUpdatesEnabled: value.research_updates_enabled,
    modelImprovementAllowed: value.model_improvement_allowed,
    consentPolicyVersion: value.consent_policy_version,
    consentUpdatedAt: value.consent_updated_at,
    version: value.version,
  }
}

export function toAccount(value: RawAccount): AccountProfile {
  return {
    userId: value.user_id,
    email: value.email,
    displayName: value.display_name,
    role: value.role,
    status: value.status,
    version: value.version,
    createdAt: value.created_at,
    isProtectedAdmin: value.is_protected_admin,
    preferences: toPreferences(value.preferences),
  }
}

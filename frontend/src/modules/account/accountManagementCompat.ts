import { AccountManagementRequestError, type AccountPreferences, type AccountProfile } from './accountManagementModels'

export type ErrorEnvelope = {
  error?: {
    code?: string
    message?: string
  }
}

// Describe only the product fields consumed by the explicit mappers below.
// The generated SDK checks this projection at the transport boundary.
type WireKey<Key extends string> = Key extends `${infer Head}${infer Tail}`
  ? `${Head extends Lowercase<Head> ? Head : `_${Lowercase<Head>}`}${WireKey<Tail>}`
  : Key

type WireProjection<Model> = {
  [Key in keyof Model as WireKey<Key & string>]:
    Model[Key] extends object ? WireProjection<Model[Key]> : Model[Key]
}

export type RawPreferences = WireProjection<AccountPreferences>
type RawAccount = WireProjection<AccountProfile>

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

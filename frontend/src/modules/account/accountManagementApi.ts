import { apiClient } from '../../api/client'
import { getSystemHealth as requestSystemHealth } from '../../api/system'
import { getAccountCreditSummaryViaApi, getAccountProfileViaApi, listAccountDeviceSessionsViaApi } from './accountApi'
import {
  accountJson,
  toAccount,
  toPreferences,
  type ErrorEnvelope,
  type RawAccount,
  type RawPreferences,
} from './accountManagementCompat'
import type {
  AccountAuditEvent,
  AccountManagementApi,
  AccountSystemHealth,
  AdminUser,
  PersonalDataExport,
} from './accountManagementModels'

type RawAdminUser = {
  user_id: string
  email: string
  display_name: string | null
  role: AdminUser['role']
  status: AdminUser['status']
  version: number
  created_at: string
  last_active_at: string | null
  is_current_user: boolean
  is_protected_admin: boolean
}

function absoluteApiHref(href: string) {
  const apiOrigin = import.meta.env.VITE_API_BASE_URL
  return apiOrigin ? new URL(href, apiOrigin).toString() : href
}

async function requestJson<T>(
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  options: { body?: unknown; idempotencyKey?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey

  return accountJson(await apiClient.request<Record<number, T>, Record<number, ErrorEnvelope>>({
    method,
    url,
    headers,
    body: options.body,
    bodySerializer: options.body === undefined
      ? undefined
      : (body) => JSON.stringify(body),
  }))
}

function toAdminUser(value: RawAdminUser): AdminUser {
  return {
    userId: value.user_id,
    email: value.email,
    displayName: value.display_name,
    role: value.role,
    status: value.status,
    version: value.version,
    createdAt: value.created_at,
    lastActiveAt: value.last_active_at,
    isCurrentUser: value.is_current_user,
    isProtectedAdmin: value.is_protected_admin,
  }
}

export async function getAccountSystemHealth(): Promise<AccountSystemHealth> {
  return requestSystemHealth()
}

export const accountManagementApi: AccountManagementApi = {
  async getRuntimeSettings() {
    const result = await requestJson<{ model: string; reasoning_effort: string; provider_base_url: string; restart_required: boolean }>('GET', '/api/admin/runtime-settings')
    return { model: result.model, reasoningEffort: result.reasoning_effort, providerBaseUrl: result.provider_base_url, restartRequired: result.restart_required }
  },
  async updateRuntimeSettings(input) {
    const result = await requestJson<{ model: string; reasoning_effort: string; provider_base_url: string; restart_required: boolean }>('PATCH', '/api/admin/runtime-settings', { body: { model: input.model, reasoning_effort: input.reasoningEffort } })
    return { model: result.model, reasoningEffort: result.reasoning_effort, providerBaseUrl: result.provider_base_url, restartRequired: result.restart_required }
  },
  getAccount: getAccountProfileViaApi,

  getCreditSummary: getAccountCreditSummaryViaApi,

  async redeemCredits(input) {
    const result = await requestJson<{
      redeemed_points: number
      balance: number
    }>('POST', '/api/account/credit-redemptions', {
      idempotencyKey: input.idempotencyKey,
      body: { code: input.code },
    })
    return { redeemedPoints: result.redeemed_points, balance: result.balance }
  },

  async createCreditRedemptionCodes(input) {
    const result = await requestJson<{
      codes: string[]
      points: number
      expires_at: string
    }>('POST', '/api/admin/credit-redemption-codes', {
      idempotencyKey: input.idempotencyKey,
      body: {
        count: input.count,
        expires_in_days: input.expiresInDays,
      },
    })
    return {
      codes: result.codes,
      points: result.points,
      expiresAt: result.expires_at,
    }
  },

  async updateProfile(input) {
    const result = await requestJson<RawAccount>('PATCH', '/api/account/profile', {
      idempotencyKey: input.idempotencyKey,
      body: {
        display_name: input.displayName,
        expected_version: input.expectedVersion,
      },
    })
    return toAccount(result)
  },

  async updatePreferences(input) {
    const result = await requestJson<RawPreferences>('PATCH', '/api/account/preferences', {
      idempotencyKey: input.idempotencyKey,
      body: {
        locale: input.locale,
        timezone: input.timezone,
        research_updates_enabled: input.researchUpdatesEnabled,
        expected_version: input.expectedVersion,
      },
    })
    return toPreferences(result)
  },

  async updateModelDataAuthorization(input) {
    const result = await requestJson<RawPreferences>(
      'PATCH',
      '/api/account/model-data-authorization',
      {
        idempotencyKey: input.idempotencyKey,
        body: {
          allowed: input.allowed,
          policy_version: input.policyVersion,
          expected_version: input.expectedVersion,
        },
      },
    )
    return toPreferences(result)
  },

  async changePassword(input) {
    const result = await requestJson<{ revoked_session_count: number }>(
      'POST',
      '/api/account/password/change',
      {
        idempotencyKey: input.idempotencyKey,
        body: {
          current_password: input.currentPassword,
          new_password: input.newPassword,
          revoke_other_sessions: input.revokeOtherSessions,
        },
      },
    )
    return { revokedSessionCount: result.revoked_session_count }
  },

  listSessions: listAccountDeviceSessionsViaApi,

  async revokeSession(sessionId, intent) {
    await requestJson('POST', `/api/account/sessions/${encodeURIComponent(sessionId)}/revoke`, {
      idempotencyKey: intent.idempotencyKey,
    })
  },

  async requestDataExport(intent) {
    const result = await requestJson<{
      export_id: string
      status: PersonalDataExport['status']
      created_at: string
      expires_at: string
      download_href: string
    }>('POST', '/api/account/data-exports', {
      idempotencyKey: intent.idempotencyKey,
      body: { format: 'json' },
    })
    return {
      exportId: result.export_id,
      status: result.status,
      createdAt: result.created_at,
      expiresAt: result.expires_at,
      downloadHref: absoluteApiHref(result.download_href),
    }
  },

  async deactivateAccount(input) {
    return requestJson('POST', '/api/account/deactivate', {
      idempotencyKey: input.idempotencyKey,
      body: { current_password: input.currentPassword, reason: input.reason },
    })
  },

  async deleteAccount(input) {
    return requestJson('POST', '/api/account/delete', {
      idempotencyKey: input.idempotencyKey,
      body: {
        current_password: input.currentPassword,
        confirmation_email: input.confirmationEmail,
      },
    })
  },

  async listAdminUsers(input) {
    const search = new URLSearchParams()
    if (input.query) search.set('query', input.query)
    if (input.status) search.set('status', input.status)
    if (input.cursor) search.set('cursor', input.cursor)
    const suffix = search.size ? `?${search.toString()}` : ''
    const result = await requestJson<{
      items: RawAdminUser[]
      total: number
      next_cursor: string | null
    }>('GET', `/api/admin/users${suffix}`)
    return {
      items: result.items.map(toAdminUser),
      total: result.total,
      nextCursor: result.next_cursor,
    }
  },

  async updateUserRole(userId, input) {
    return toAdminUser(await requestJson<RawAdminUser>(
      'PATCH',
      `/api/admin/users/${encodeURIComponent(userId)}/role`,
      {
        idempotencyKey: input.idempotencyKey,
        body: {
          role: input.role,
          expected_version: input.expectedVersion,
          reason: input.reason,
        },
      },
    ))
  },

  async disableUser(userId, input) {
    return toAdminUser(await requestJson<RawAdminUser>(
      'POST',
      `/api/admin/users/${encodeURIComponent(userId)}/disable`,
      {
        idempotencyKey: input.idempotencyKey,
        body: { expected_version: input.expectedVersion, reason: input.reason },
      },
    ))
  },

  async enableUser(userId, input) {
    return toAdminUser(await requestJson<RawAdminUser>(
      'POST',
      `/api/admin/users/${encodeURIComponent(userId)}/enable`,
      {
        idempotencyKey: input.idempotencyKey,
        body: { expected_version: input.expectedVersion, reason: input.reason },
      },
    ))
  },

  async createPasswordReset(userId, intent) {
    const result = await requestJson<{
      reset_id: string
      expires_at: string
      reset_token: string | null
    }>('POST', `/api/admin/users/${encodeURIComponent(userId)}/password-reset-links`, {
      idempotencyKey: intent.idempotencyKey,
    })
    return {
      resetId: result.reset_id,
      resetUrl: result.reset_token
        ? `/password-reset/${encodeURIComponent(result.reset_token)}`
        : '',
      expiresAt: result.expires_at,
    }
  },

  async listAuditEvents(input = {}) {
    const search = new URLSearchParams()
    if (input.cursor) search.set('cursor', input.cursor)
    if (input.limit) search.set('limit', String(input.limit))
    const suffix = search.size ? `?${search.toString()}` : ''
    const result = await requestJson<{
      items: Array<{
        event_id: string
        action: string
        outcome: AccountAuditEvent['outcome']
        actor_email: string | null
        target_email: string | null
        reason: string | null
        occurred_at: string
      }>
      next_cursor: string | null
    }>('GET', `/api/admin/audit-events${suffix}`)
    return {
      items: result.items.map((event) => ({
        eventId: event.event_id,
        action: event.action,
        outcome: event.outcome,
        actorEmail: event.actor_email,
        targetEmail: event.target_email,
        reason: event.reason,
        occurredAt: event.occurred_at,
      })),
      nextCursor: result.next_cursor,
    }
  },

  async consumePasswordReset(input) {
    await requestJson('POST', '/api/account/password-resets/consume', {
      idempotencyKey: input.idempotencyKey,
      body: { token: input.token, new_password: input.newPassword },
    })
  },
}

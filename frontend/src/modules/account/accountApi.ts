import { apiClient } from '../../api/client'
import { ApiRequestError } from '../../api/error'
import { subscribeToSessionRejected } from '../../api/sessionEvents'
import {
  disableAdminUser,
  enableAdminUser,
  listAdminUsers as requestAdminUsers,
  updateAdminUserRole,
  type AdminUserResponse,
  type ListAdminUsersData,
  getAccount,
  getAccountCredits,
  getAdminRuntimeSettings,
  getCurrentSession,
  deleteResearchTask,
  listAccountSessions,
  revokeAccountSession,
  listResearchTasks,
  loginSession,
  logoutSession,
  registerSession,
  sendRegistrationCode,
  requestAccountPasswordReset,
  updateAccountPreferences,
  updateAccountProfile,
  type CreditSummaryResponse,
  type AccountSessionResponse,
  type SessionResponse,
} from '../../api/generated'
import type { AccountSession, MyResearchItem } from './types'
import type {
  AccountManagementApi,
  AccountPreferences,
  AccountProfile,
  AccountSession as AccountDeviceSession,
  AdminRuntimeSettings,
  CreditSummary,
} from './accountManagementModels'
import { accountJson, toAccount, toPreferences } from './accountManagementCompat'

export function watchSessionRejection(listener: () => void) {
  return subscribeToSessionRejected(listener)
}

function idempotencyKey() {
  return globalThis.crypto.randomUUID()
}

function toAccountSession(response: SessionResponse): AccountSession {
  return {
    sessionId: response.session_id,
    user: {
      userId: response.user.user_id,
      email: response.user.email,
      displayName: response.user.display_name,
    },
    expiresAt: response.expires_at,
  }
}

export async function getAccountProfileViaApi(signal?: AbortSignal): Promise<AccountProfile> {
  return toAccount(accountJson(await getAccount({
    client: apiClient,
    headers: { Accept: 'application/json' },
    signal,
  })))
}

type AccountDirectory = Pick<
  AccountManagementApi,
  'listAdminUsers' | 'updateUserRole' | 'disableUser' | 'enableUser'
>

const directoryFilters = ['query', 'status', 'cursor'] as const satisfies
  readonly (keyof NonNullable<ListAdminUsersData['query']>)[]

function directoryWrite(userId: string, idempotencyKey: string) {
  return {
    client: apiClient,
    headers: { Accept: 'application/json', 'Idempotency-Key': idempotencyKey || undefined },
    path: { user_id: userId },
  }
}

function toAdminUser(value: AdminUserResponse) {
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

export const accountDirectoryViaApi: AccountDirectory = {
  async listAdminUsers(input) {
    // next_cursor comes back as text even though the SDK query models an
    // integer. Preserve opaque / zero-padded cursors and form-encoded search.
    const search = new URLSearchParams()
    for (const key of directoryFilters) {
      if (input[key]) search.set(key, input[key])
    }
    const result = accountJson(await requestAdminUsers({
      client: apiClient,
      headers: { Accept: 'application/json' },
      query: {},
      querySerializer: () => search.toString(),
    }))
    return {
      items: result.items.map(toAdminUser),
      total: result.total,
      nextCursor: result.next_cursor,
    }
  },

  async updateUserRole(userId, input) {
    return toAdminUser(accountJson(await updateAdminUserRole({
      ...directoryWrite(userId, input.idempotencyKey),
      body: { role: input.role, expected_version: input.expectedVersion, reason: input.reason },
    })))
  },

  async disableUser(userId, input) {
    return toAdminUser(accountJson(await disableAdminUser({
      ...directoryWrite(userId, input.idempotencyKey),
      body: { expected_version: input.expectedVersion, reason: input.reason },
    })))
  },

  async enableUser(userId, input) {
    return toAdminUser(accountJson(await enableAdminUser({
      ...directoryWrite(userId, input.idempotencyKey),
      body: { expected_version: input.expectedVersion, reason: input.reason },
    })))
  },
}

export async function getAdminRuntimeSettingsViaApi(signal?: AbortSignal): Promise<AdminRuntimeSettings> {
  signal?.throwIfAborted()
  const response = await getAdminRuntimeSettings({
    client: apiClient,
    headers: { Accept: 'application/json' },
    signal,
  })
  // A late response from a transport that ignores abort no longer belongs to this page.
  signal?.throwIfAborted()
  const value = accountJson(response)
  return {
    model: value.model,
    reasoningEffort: value.reasoning_effort,
    providerBaseUrl: value.provider_base_url,
    restartRequired: value.restart_required ?? false,
  }
}

export async function updateAccountProfileViaApi(
  input: Parameters<AccountManagementApi['updateProfile']>[0],
): Promise<AccountProfile> {
  return toAccount(accountJson(await updateAccountProfile({
    client: apiClient,
    headers: { Accept: 'application/json', 'Idempotency-Key': input.idempotencyKey },
    body: {
      display_name: input.displayName,
      expected_version: input.expectedVersion,
    },
  })))
}

export async function updateAccountPreferencesViaApi(
  input: Parameters<AccountManagementApi['updatePreferences']>[0],
): Promise<AccountPreferences> {
  return toPreferences(accountJson(await updateAccountPreferences({
    client: apiClient,
    headers: { Accept: 'application/json', 'Idempotency-Key': input.idempotencyKey },
    body: {
      locale: input.locale,
      timezone: input.timezone,
      research_updates_enabled: input.researchUpdatesEnabled,
      expected_version: input.expectedVersion,
    },
  })))
}

export async function listAccountDeviceSessionsViaApi(signal?: AbortSignal): Promise<AccountDeviceSession[]> {
  const response = await listAccountSessions({
    client: apiClient,
    headers: { Accept: 'application/json' },
    signal,
  })
  return accountJson(response).items.map(toAccountDeviceSession)
}

export async function revokeAccountSessionViaApi(
  ...[sessionId, intent]: Parameters<AccountManagementApi['revokeSession']>
): Promise<void> {
  accountJson(await revokeAccountSession({
    client: apiClient,
    headers: { Accept: 'application/json', 'Idempotency-Key': intent.idempotencyKey },
    path: { session_id: sessionId },
  }))
}

function toAccountDeviceSession(value: AccountSessionResponse): AccountDeviceSession {
  return {
    sessionId: value.session_id,
    current: value.current,
    createdAt: value.created_at,
    lastSeenAt: value.last_seen_at,
    expiresAt: value.expires_at,
    deviceLabel: value.device_label,
    ipAddress: value.ip_address,
  }
}

function creditQueryOptions({ cursor, limit }: { cursor?: string; limit?: number }) {
  const offset = cursor ? Number(cursor) : undefined
  if (cursor && (!Number.isSafeInteger(offset) || String(offset) !== cursor)) {
    // The generated request uses an integer offset, but older callers pass
    // server cursor strings. Keep non-canonical tokens and validation intact.
    const search = new URLSearchParams({ cursor })
    if (limit) search.set('limit', String(limit))
    return { query: {}, querySerializer: () => search.toString() }
  }
  return { query: { cursor: offset, limit: limit || undefined } }
}

export async function getAccountCreditSummaryViaApi(
  input: { cursor?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<CreditSummary> {
  const response = await getAccountCredits({
    client: apiClient,
    headers: { Accept: 'application/json' },
    ...creditQueryOptions(input),
    signal,
  })
  return toAccountCreditSummary(accountJson(response))
}

function toAccountCreditSummary(value: CreditSummaryResponse): CreditSummary {
  return {
    balance: value.balance,
    creditLimit: value.credit_limit,
    grantAmount: value.grant_amount,
    isUnlimited: value.is_unlimited,
    entries: value.entries.map((entry) => ({
      entryId: entry.entry_id,
      kind: entry.kind,
      points: entry.points,
      balanceAfter: entry.balance_after,
      inputTokens: entry.input_tokens,
      outputTokens: entry.output_tokens,
      createdAt: entry.created_at,
    })),
    totalEntries: value.total_entries,
    nextCursor: value.next_cursor,
  }
}

export async function getCurrentSessionViaApi(signal?: AbortSignal, fresh = false): Promise<AccountSession | null> {
  const { data, response } = await getCurrentSession({ client: apiClient, signal, cache: fresh ? 'no-store' : undefined })
  if (data) return toAccountSession(data)
  if (response?.status === 401) return null
  throw new ApiRequestError('登录状态读取失败。', response?.status)
}

export async function loginViaApi(
  email: string,
  password: string,
): Promise<AccountSession> {
  const { data, response } = await loginSession({
    client: apiClient,
    headers: { 'Idempotency-Key': idempotencyKey() },
    body: { email, password },
  })
  if (!data) throw new ApiRequestError('邮箱或密码不正确。', response?.status)
  return toAccountSession(data)
}

export function isLoginServiceFailure(failure: unknown): boolean {
  return (
    failure instanceof ApiRequestError
    && failure.status !== 401
  )
}

export async function registerViaApi(
  email: string,
  password: string,
  verificationCode: string,
): Promise<AccountSession> {
  const { data, response } = await registerSession({
    client: apiClient,
    headers: { 'Idempotency-Key': idempotencyKey() },
    body: { email, password, display_name: null, verification_code: verificationCode },
  })
  if (!data) throw new ApiRequestError('账号创建失败，请稍后重试。', response?.status)
  return toAccountSession(data)
}

export async function sendRegistrationCodeViaApi(
  email: string,
): Promise<{ resendAfterSeconds: number }> {
  const { data, response } = await sendRegistrationCode({
    client: apiClient,
    headers: { 'Idempotency-Key': idempotencyKey() },
    body: { email },
  })
  if (!data) throw new ApiRequestError('验证码发送失败，请稍后重试。', response?.status)
  return { resendAfterSeconds: data.resend_after_seconds }
}

export function registrationFailureMessage(failure: unknown): string {
  if (failure instanceof ApiRequestError && failure.status === 422) {
    return '验证码无效或已过期，请重新获取。'
  }
  if (failure instanceof ApiRequestError && failure.status === 409) {
    return '该邮箱无法用于注册。'
  }
  return '账号创建失败，请稍后重试。'
}

export function registrationCodeFailureMessage(failure: unknown): string {
  if (failure instanceof ApiRequestError && failure.status === 429) {
    return '验证码发送过于频繁，请稍后再试。'
  }
  return '验证码暂时无法发送，请稍后再试。'
}

export async function logoutViaApi(): Promise<void> {
  const { data, response } = await logoutSession({
    client: apiClient,
    headers: { 'Idempotency-Key': idempotencyKey() },
  })
  if (!data) throw new ApiRequestError('退出失败，请稍后重试。', response?.status)
}

export async function listMyResearchViaApi(signal?: AbortSignal): Promise<MyResearchItem[]> {
  const { data, response } = await listResearchTasks({
    client: apiClient,
    query: { limit: 100 },
    signal,
  })
  if (!data) throw new ApiRequestError('研究列表读取失败。', response?.status)
  return data.items.map((item) => {
    return {
      taskId: item.task_id,
      ...(item.project_title?.trim() ? { projectTitle: item.project_title.trim() } : {}),
      stageLabel: item.stage_label,
      nextActionLabel: item.next_action_label,
      entryPath: item.resume_path,
      blocker: item.blocker
        ? {
            action: item.blocker.action ?? null,
            code: item.blocker.code,
            message: item.blocker.message,
            recoverable: item.blocker.recoverable,
          }
        : null,
      retry: item.retry
        ? {
            action: item.retry.action,
            method: item.retry.method,
            href: item.retry.href,
            label: item.retry.label,
          }
        : null,
      phenomenonSummary: item.phenomenon_summary?.phenomenon ?? '尚未确认现象',
      adoptedTheoryCount: item.adopted_theory_count,
      createdAt: item.created_at,
      updatedAt: item.updated_at,
    }
  })
}

export async function deleteMyResearchViaApi(taskId: string): Promise<void> {
  const { data, response } = await deleteResearchTask({
    client: apiClient,
    path: { task_id: taskId },
    headers: { 'Idempotency-Key': idempotencyKey() },
  })
  if (!data) throw new ApiRequestError('研究删除失败。', response?.status)
}

export async function requestPasswordResetViaApi(email: string): Promise<{ resendAfterSeconds: number }> {
  const { data, response } = await requestAccountPasswordReset({
    client: apiClient,
    headers: { 'Idempotency-Key': globalThis.crypto.randomUUID() },
    body: { email },
  })
  if (!data) throw new ApiRequestError('重置邮件暂时无法发送。', response?.status)
  return { resendAfterSeconds: data.resend_after_seconds }
}

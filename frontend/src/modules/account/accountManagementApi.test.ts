import { afterEach, describe, expect, it, vi } from 'vitest'

import { watchSessionRejection } from './accountApi'
import { accountManagementApi, getAccountSystemHealth } from './accountManagementApi'
import { AccountManagementRequestError } from './accountManagementModels'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const rawAccount = {
  user_id: '95306bf9-194d-4677-be2d-eef4f6aa86d1',
  email: 'researcher@example.com',
  display_name: '林研究员',
  role: 'member',
  status: 'active',
  version: 2,
  created_at: '2026-08-20T08:00:00Z',
  updated_at: '2026-08-22T08:00:00Z',
  last_login_at: '2026-08-22T07:00:00Z',
  is_protected_admin: false,
  preferences: {
    locale: 'zh-CN',
    timezone: 'Asia/Shanghai',
    research_updates_enabled: true,
    model_improvement_allowed: false,
    consent_policy_version: '2026-08-secondary-use-v1',
    consent_updated_at: null,
    version: 1,
  },
} as const

describe('account management API adapter', () => {
  it('keeps device revocation as one credentialed POST with a caller key and no JSON body', async () => {
    const sessionId = '570772ee-7b21-4c78-8557-77f7051e58ac'
    const fetchMock = vi.fn(async (_input: Request) => Response.json({
      session_id: sessionId, revoked: true,
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(accountManagementApi.revokeSession(sessionId, {
      idempotencyKey: 'own-device-intent',
    })).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledOnce()
    const request = fetchMock.mock.calls[0][0]
    expect(new URL(request.url).pathname).toBe(`/api/account/sessions/${sessionId}/revoke`)
    expect(request.method).toBe('POST')
    expect(request.credentials).toBe('include')
    expect(request.headers.get('Accept')).toBe('application/json')
    expect(request.headers.get('Idempotency-Key')).toBe('own-device-intent')
    expect(request.headers.get('Content-Type')).toBeNull()
    expect(await request.text()).toBe('')
  })

  it.each([
    [401, 'unauthenticated'],
    [404, 'not_found'],
    [409, 'idempotency_conflict'],
    [422, 'validation_error'],
  ] as const)('keeps a revoke %i / %s on the existing error and notification contract', async (status, code) => {
    const listener = vi.fn()
    const unsubscribe = watchSessionRejection(listener)
    const fetchMock = vi.fn(async (_input: Request) => Response.json({
      error: { code, message: 'original error' },
    }, { status }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      await expect(accountManagementApi.revokeSession('570772ee-7b21-4c78-8557-77f7051e58ac', {
        idempotencyKey: 'unchanged-device-intent',
      })).rejects.toMatchObject({ status, code, message: 'original error' })
      expect(listener).toHaveBeenCalledTimes(status === 401 ? 1 : 0)
      expect(fetchMock).toHaveBeenCalledOnce()
    } finally {
      unsubscribe()
    }
  })

  it.each([
    ['member', 'active'],
    ['admin', 'disabled'],
    ['member', 'deactivated'],
  ] as const)('preserves %s / %s, explicit nulls and false values in the generated read', async (role, status) => {
    const controller = new AbortController()
    const fetchMock = vi.fn(async (_input: Request) => Response.json({
      ...rawAccount, display_name: null, role, status,
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(accountManagementApi.getAccount(controller.signal)).resolves.toMatchObject({
      userId: rawAccount.user_id,
      role,
      status,
      displayName: null,
      isProtectedAdmin: false,
      preferences: { consentUpdatedAt: null, modelImprovementAllowed: false },
    })
    const request = fetchMock.mock.calls[0][0]
    expect(new URL(request.url).pathname).toBe('/api/account')
    expect(request.method).toBe('GET')
    expect(request.credentials).toBe('include')
    expect(request.headers.get('Accept')).toBe('application/json')
    controller.abort()
    expect(request.signal.aborted).toBe(true)
  })

  it('does not reinterpret absent fields in a legacy response as explicit nulls', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      ...rawAccount,
      display_name: undefined,
      preferences: { ...rawAccount.preferences, consent_updated_at: undefined },
    })))

    await expect(accountManagementApi.getAccount()).resolves.toMatchObject({
      displayName: undefined,
      preferences: { consentUpdatedAt: undefined },
    })
  })

  it('preserves the account error envelope outside statically documented SDK statuses', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { code: 'unauthenticated', message: '请先登录。' } }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(accountManagementApi.getAccount()).rejects.toMatchObject({
      name: 'AccountManagementRequestError', status: 401, code: 'unauthenticated', message: '请先登录。',
    })
    await expect(accountManagementApi.getAccount()).rejects.toMatchObject({
      name: 'AccountManagementRequestError', status: 503, message: '账户服务暂时不可用。',
    })
  })

  it.each([
    [undefined, undefined, ''],
    [undefined, 10, '?limit=10'],
    ['10', 10, '?cursor=10&limit=10'],
    ['0', 0, '?cursor=0'],
    ['00010', 10, '?cursor=00010&limit=10'],
    ['9007199254740993', 10, '?cursor=9007199254740993&limit=10'],
    ['older token/+?', 10, '?cursor=older+token%2F%2B%3F&limit=10'],
  ] as const)('preserves legacy credits cursor and limit encoding (%s, %s)', async (cursor, limit, search) => {
    const controller = new AbortController()
    const fetchMock = vi.fn(async (_request: Request) => Response.json({
      balance: 0, credit_limit: 100, grant_amount: 20, is_unlimited: false, total_entries: 3, next_cursor: '00002',
      entries: ['signup_grant', 'usage', 'redemption'].map((kind) => ({
        entry_id: kind, kind, points: 0, balance_after: 0, input_tokens: 0, output_tokens: 0,
        created_at: '2026-08-20T08:00:00Z',
      })),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await accountManagementApi.getCreditSummary({ cursor, limit }, controller.signal)
    expect(result).toMatchObject({ balance: 0, isUnlimited: false, nextCursor: '00002' })
    expect(result.entries.map(({ kind }) => kind)).toEqual(['signup_grant', 'usage', 'redemption'])
    const [request] = fetchMock.mock.calls[0]
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(new URL(request.url).pathname + new URL(request.url).search).toBe('/api/account/credits' + search)
    expect(request.credentials).toBe('include')
    expect(request.headers.get('Accept')).toBe('application/json')
    controller.abort()
    expect(request.signal.aborted).toBe(true)
  })

  it('reads the authenticated device-session list through the same cookie and cancellation settings', async () => {
    const controller = new AbortController()
    const at = '2026-08-20T08:00:00Z'
    const fetchMock = vi.fn(async (_request: Request) => Response.json({ items: [{
      session_id: 'test-session', current: false, created_at: at, last_seen_at: at,
      expires_at: at, device_label: 'Chrome', ip_address: null,
    }] }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await accountManagementApi.listSessions(controller.signal)).toEqual([{
      sessionId: 'test-session', current: false, createdAt: at, lastSeenAt: at,
      expiresAt: at, deviceLabel: 'Chrome', ipAddress: null,
    }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [request] = fetchMock.mock.calls[0]
    expect(new URL(request.url).pathname).toBe('/api/account/sessions')
    expect(request.credentials).toBe('include')
    expect(request.headers.get('Accept')).toBe('application/json')
    controller.abort()
    expect(request.signal.aborted).toBe(true)
  })

  it('exposes system health through the account module adapter', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify({
      capability: 'base',
      contract_version: 'v1',
      knowledge_release_id: 'release-1',
      model_version: 'deepseek-v4-flash',
      persistence: 'sqlite',
      provider: 'openai-compatible',
      runtime_mode: 'base',
      service: 'qunxue-api',
      status: 'ok',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getAccountSystemHealth()).resolves.toMatchObject({
      contractVersion: 'v1',
      knowledgeReleaseId: 'release-1',
      modelVersion: 'deepseek-v4-flash',
    })
    expect(new URL((fetchMock.mock.calls[0][0] as Request).url).pathname).toBe('/api/health')
  })

  it.each([rawAccount.display_name, null, undefined])(
    'uses the exact profile write request and preserves display name %s',
    async (displayName) => {
      const fetchMock = vi.fn(async (_input: Request) => Response.json({
        ...rawAccount, display_name: displayName,
      }))
      vi.stubGlobal('fetch', fetchMock)

      await expect(accountManagementApi.updateProfile({
        displayName: ' 林研究员 ',
        expectedVersion: 1,
        idempotencyKey: 'profile-intent-1',
      })).resolves.toStrictEqual({
        userId: rawAccount.user_id,
        email: rawAccount.email,
        displayName,
        role: 'member',
        status: 'active',
        version: 2,
        createdAt: rawAccount.created_at,
        isProtectedAdmin: false,
        preferences: {
          locale: 'zh-CN',
          timezone: 'Asia/Shanghai',
          researchUpdatesEnabled: true,
          modelImprovementAllowed: false,
          consentPolicyVersion: rawAccount.preferences.consent_policy_version,
          consentUpdatedAt: null,
          version: 1,
        },
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [request] = fetchMock.mock.calls[0]
      expect(request.method).toBe('PATCH')
      expect(new URL(request.url).pathname).toBe('/api/account/profile')
      expect(new URL(request.url).search).toBe('')
      expect(request.credentials).toBe('include')
      expect(request.headers.get('Accept')).toBe('application/json')
      expect(request.headers.get('Content-Type')).toBe('application/json')
      expect(request.headers.get('Idempotency-Key')).toBe('profile-intent-1')
      await expect(request.text()).resolves.toBe('{"display_name":" 林研究员 ","expected_version":1}')
    },
  )

  it.each([null, undefined])(
    'uses the exact preference write request and preserves consent timestamp %s',
    async (consentUpdatedAt) => {
      const fetchMock = vi.fn(async (_input: Request) => Response.json({
        ...rawAccount.preferences,
        locale: 'en-US',
        timezone: 'Etc/UTC',
        research_updates_enabled: false,
        consent_updated_at: consentUpdatedAt,
        version: 8,
      }))
      vi.stubGlobal('fetch', fetchMock)

      await expect(accountManagementApi.updatePreferences({
        locale: 'en-US',
        timezone: 'Etc/UTC',
        researchUpdatesEnabled: false,
        expectedVersion: 7,
        idempotencyKey: 'preferences-intent-1',
      })).resolves.toStrictEqual({
        locale: 'en-US',
        timezone: 'Etc/UTC',
        researchUpdatesEnabled: false,
        modelImprovementAllowed: false,
        consentPolicyVersion: rawAccount.preferences.consent_policy_version,
        consentUpdatedAt,
        version: 8,
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [request] = fetchMock.mock.calls[0]
      expect(request.method).toBe('PATCH')
      expect(new URL(request.url).pathname).toBe('/api/account/preferences')
      expect(new URL(request.url).search).toBe('')
      expect(request.credentials).toBe('include')
      expect(request.headers.get('Accept')).toBe('application/json')
      expect(request.headers.get('Content-Type')).toBe('application/json')
      expect(request.headers.get('Idempotency-Key')).toBe('preferences-intent-1')
      await expect(request.text()).resolves.toBe(
        '{"locale":"en-US","timezone":"Etc/UTC","research_updates_enabled":false,"expected_version":7}',
      )
    },
  )

  it.each([
    [401, 'unauthenticated', '请先登录。'],
    [409, 'conflict', '该信息已变更，请刷新后重试。'],
    [422, 'validation_error', '请输入有效的 IANA 时区。'],
  ] as const)('preserves preferences failure %s and the session rejection signal', async (status, code, message) => {
    const fetchMock = vi.fn(async (_input: Request) => Response.json({
      error: { code, message, trace_id: 'synthetic-mutation-trace' },
    }, { status }))
    vi.stubGlobal('fetch', fetchMock)
    const onRejected = vi.fn()
    const stop = watchSessionRejection(onRejected)
    try {
      const failure = await accountManagementApi.updatePreferences({
        locale: 'en-US',
        timezone: 'Etc/UTC',
        researchUpdatesEnabled: false,
        expectedVersion: 7,
        idempotencyKey: 'preferences-intent-1',
      }).catch((error: unknown) => error)

      expect(failure).toBeInstanceOf(AccountManagementRequestError)
      expect(failure).toMatchObject({ status, code, message })
      expect(onRejected).toHaveBeenCalledTimes(status === 401 ? 1 : 0)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      stop()
    }
  })

  it('preserves the stable server error code for conflict recovery', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: {
        code: 'idempotency_conflict',
        message: '该请求标识已用于另一项操作，请重新提交。',
        trace_id: 'trace-1',
      },
    }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    })))

    const failure = await accountManagementApi.updateProfile({
      displayName: '另一个名称',
      expectedVersion: 1,
      idempotencyKey: 'profile-intent-1',
    }).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(AccountManagementRequestError)
    expect(failure).toMatchObject({
      status: 409,
      code: 'idempotency_conflict',
    })
  })

  it('resolves export downloads against the API origin in split-port deployments', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'http://127.0.0.1:8017')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      export_id: 'export-1',
      status: 'ready',
      created_at: '2026-08-22T08:00:00Z',
      expires_at: '2026-08-29T08:00:00Z',
      download_href: '/api/account/data-exports/export-1/download',
    }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    })))

    const result = await accountManagementApi.requestDataExport({
      idempotencyKey: 'export-intent-1',
    })

    expect(result.downloadHref).toBe(
      'http://127.0.0.1:8017/api/account/data-exports/export-1/download',
    )
  })

  it('keeps export downloads relative for same-origin deployments', async () => {
    vi.stubEnv('VITE_API_BASE_URL', '')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      export_id: 'export-2',
      status: 'ready',
      created_at: '2026-08-22T08:00:00Z',
      expires_at: '2026-08-29T08:00:00Z',
      download_href: '/api/account/data-exports/export-2/download',
    }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    })))

    const result = await accountManagementApi.requestDataExport({
      idempotencyKey: 'export-intent-2',
    })

    expect(result.downloadHref).toBe(
      '/api/account/data-exports/export-2/download',
    )
  })
})

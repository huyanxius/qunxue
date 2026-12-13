import { afterEach, describe, expect, it, vi } from 'vitest'

import { accountManagementApi as directory } from './accountManagementApi'

const row = {
  user_id: 'member 甲/乙', display_name: null, email: 'example@example.invalid',
  role: 'member', status: 'active', version: 6,
  last_active_at: null, created_at: '2026-01-15T12:00:00Z',
  is_current_user: false, is_protected_admin: false,
} as const

const item = {
  userId: row.user_id, displayName: null, email: row.email,
  role: 'member', status: 'active', version: 6,
  lastActiveAt: null, createdAt: row.created_at,
  isCurrentUser: false, isProtectedAdmin: false,
}

function fixture(data: unknown, status = 200) {
  const requests: Request[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    requests.push(request)
    return Response.json(data, { status })
  })
  return requests
}

function onlyRequest(requests: Request[], method: string, address: string) {
  expect(requests).toHaveLength(1)
  const [request] = requests
  const url = new URL(request.url)
  expect(url.pathname + url.search).toBe(address)
  expect(request.method).toBe(method)
  expect(request.credentials).toBe('include')
  expect(request.headers.get('Accept')).toBe('application/json')
  return request
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('account directory contract', () => {
  it.each([
    [{}, ''],
    [{ query: '', cursor: '' }, ''],
    [{ cursor: '0' }, '?cursor=0'],
    [{ cursor: '00010' }, '?cursor=00010'],
    [{ cursor: '9007199254740993' }, '?cursor=9007199254740993'],
    [{ query: '甲 乙+?', status: 'disabled', cursor: 'next /+?' },
      '?query=%E7%94%B2+%E4%B9%99%2B%3F&status=disabled&cursor=next+%2F%2B%3F'],
  ] as const)('preserves paging and search in one list read: %s', async (input, suffix) => {
    const requests = fixture({ items: [row], total: 4, next_cursor: '00002' })
    expect(await directory.listAdminUsers(input)).toEqual({ items: [item], total: 4, nextCursor: '00002' })
    const request = onlyRequest(requests, 'GET', '/api/admin/users' + suffix)
    expect(request.headers.has('Idempotency-Key')).toBe(false)
    expect(request.body).toBeNull()
  })

  it('preserves server flags, status and the final page', async () => {
    const requests = fixture({
      items: [{ ...row, display_name: '甲', role: 'admin', status: 'deactivated',
        is_current_user: true, is_protected_admin: true, last_active_at: row.created_at }],
      total: 1, next_cursor: null,
    })
    expect(await directory.listAdminUsers({ status: 'deactivated' })).toEqual({
      items: [{ ...item, displayName: '甲', role: 'admin', status: 'deactivated',
        isCurrentUser: true, isProtectedAdmin: true, lastActiveAt: row.created_at }],
      total: 1, nextCursor: null,
    })
    onlyRequest(requests, 'GET', '/api/admin/users?status=deactivated')
  })

  it.each([
    ['updateUserRole', 'PATCH', 'role'],
    ['disableUser', 'POST', 'disable'],
    ['enableUser', 'POST', 'enable'],
  ] as const)('uses the caller’s version and intent once for %s', async (action, method, path) => {
    const requests = fixture(row)
    const intent = { expectedVersion: 5, reason: '核对 A / B', idempotencyKey: 'test-intent' }
    const updated = action === 'updateUserRole'
      ? await directory.updateUserRole(row.user_id, { ...intent, role: 'member' })
      : await directory[action](row.user_id, intent)
    expect(updated).toEqual(item)
    const request = onlyRequest(requests, method, `/api/admin/users/member%20%E7%94%B2%2F%E4%B9%99/${path}`)
    expect(request.headers.get('Idempotency-Key')).toBe(intent.idempotencyKey)
    expect(request.headers.get('Content-Type')).toBe('application/json')
    expect(await request.json()).toEqual({
      ...(path === 'role' ? { role: 'member' } : {}),
      expected_version: 5, reason: intent.reason,
    })
  })

  it('returns a version conflict without a second attempt', async () => {
    const requests = fixture({ error: { code: 'version_conflict', message: '请重新读取列表' } }, 409)
    await expect(directory.enableUser('fixture', {
      expectedVersion: 5, reason: '核对', idempotencyKey: 'same-intent',
    })).rejects.toMatchObject({
      name: 'AccountManagementRequestError', status: 409, code: 'version_conflict', message: '请重新读取列表',
    })
    onlyRequest(requests, 'POST', '/api/admin/users/fixture/enable')
  })
})

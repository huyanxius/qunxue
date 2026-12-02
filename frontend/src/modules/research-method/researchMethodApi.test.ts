import { afterEach, describe, expect, it, vi } from 'vitest'

import { MethodClientError } from './methodClientError'
import { createMethodPlan, getCurrentMethodPlan, getMethodPlanPrerequisites } from './researchMethodApi'

afterEach(() => vi.unstubAllGlobals())

describe('research method API', () => {
  it('classifies only client-generated failures while keeping original message and service error untouched', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ current_framework_id: null }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'failure' } }), { status: 503, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'forbidden', message: '请先确认研究框架与理论方案。' } }), { status: 403, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const missing = await getMethodPlanPrerequisites('task-1').catch((error: unknown) => error)
    expect(missing).toBeInstanceOf(MethodClientError)
    expect(missing).toMatchObject({ issue: 'prerequisites', message: '请先确认研究框架与理论方案。' })
    const generic = await getCurrentMethodPlan('task-1').catch((error: unknown) => error)
    expect(generic).toBeInstanceOf(MethodClientError)
    expect(generic).toMatchObject({ issue: 'requestFailed', message: '方法计划请求失败。' })
    const denied = await getCurrentMethodPlan('task-1').catch((error: unknown) => error)
    expect(denied).toBeInstanceOf(Error)
    expect(denied).not.toBeInstanceOf(MethodClientError)
    expect(denied).toMatchObject({ message: '请先确认研究框架与理论方案。' })
  })

  it('loads the current plan and creates a deferred method choice', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(String(input), init)
      return new Response(JSON.stringify(request.method === 'GET' ? null : { plan_id: 'plan-1', method_kind: 'undecided' }), { status: request.method === 'GET' ? 200 : 201, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(getCurrentMethodPlan('task-1')).resolves.toBeNull()
    await expect(createMethodPlan('task-1', { framework_id: 'framework-1', theory_plan_id: 'theory-1', method_kind: 'undecided' })).resolves.toMatchObject({ plan_id: 'plan-1' })
    const request = fetchMock.mock.calls[1][0] instanceof Request ? fetchMock.mock.calls[1][0] as Request : new Request(String(fetchMock.mock.calls[1][0]), fetchMock.mock.calls[1][1])
    expect(request.headers.get('Idempotency-Key')).toMatch(/^research-method:/)
  })
})

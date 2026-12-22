import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render as renderView, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AccountSettingsPage } from './AccountSettingsPage'
import { AppLocaleProvider } from '../../i18n/AppLocaleProvider'
import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import {
  AccountManagementRequestError,
  type AccountManagementApi,
  type AccountProfile,
  type AccountSession,
} from './accountManagementModels'

afterEach(cleanup)

const account: AccountProfile = {
  userId: 'user-1',
  email: 'lin@example.com',
  displayName: '林同学',
  role: 'member',
  status: 'active',
  version: 3,
  createdAt: '2026-08-01T08:00:00Z',
  isProtectedAdmin: false,
  preferences: {
    locale: 'zh-CN',
    timezone: 'Asia/Shanghai',
    researchUpdatesEnabled: true,
    modelImprovementAllowed: false,
    consentPolicyVersion: '2026-08-secondary-use-v1',
    consentUpdatedAt: null,
    version: 2,
  },
}

const settingsKey = ['private', account.userId, 'session-current', 'account-settings'] as const

function render(element: ReactNode) {
  const queryClient = new QueryClient()
  const owner = (sessionId: string, user: AccountProfile) => (
    <QueryClientProvider client={queryClient}>
      <PrivateQuerySessionContext.Provider value={{ sessionId, user }}>
        {element}
      </PrivateQuerySessionContext.Provider>
    </QueryClientProvider>
  )
  const result = renderView(owner(settingsKey[2], account))
  return { ...result, queryClient, switchSession: (id: string, user = account) => result.rerender(owner(id, user)) }
}

const sessions: AccountSession[] = [
  {
    sessionId: 'session-current',
    current: true,
    createdAt: '2026-08-22T02:00:00Z',
    lastSeenAt: '2026-08-22T05:30:00Z',
    expiresAt: '2026-08-29T02:00:00Z',
    deviceLabel: 'Safari · macOS',
    ipAddress: '127.0.0.1',
  },
  {
    sessionId: 'session-other',
    current: false,
    createdAt: '2026-08-21T02:00:00Z',
    lastSeenAt: '2026-08-21T09:30:00Z',
    expiresAt: '2026-08-28T02:00:00Z',
    deviceLabel: 'Chrome · Windows',
    ipAddress: '192.0.2.10',
  },
]

function createApi(overrides: Partial<AccountManagementApi> = {}): AccountManagementApi {
  return {
    getAccount: async () => account,
    getCreditSummary: async () => ({
      balance: 1200,
      creditLimit: 3000,
      grantAmount: 3000,
      isUnlimited: false,
      entries: [],
      totalEntries: 0,
      nextCursor: null,
    }),
    redeemCredits: async () => ({ redeemedPoints: 3000, balance: 3000 }),
    createCreditRedemptionCodes: async () => ({
      codes: [],
      points: 3000,
      expiresAt: '2026-09-22T23:59:59Z',
    }),
    updateProfile: async ({ displayName }) => ({ ...account, displayName, version: 4 }),
    updatePreferences: async (input) => ({
      ...account.preferences,
      locale: input.locale,
      timezone: input.timezone,
      researchUpdatesEnabled: input.researchUpdatesEnabled,
      version: 3,
    }),
    updateModelDataAuthorization: async ({ allowed, policyVersion }) => ({
      ...account.preferences,
      modelImprovementAllowed: allowed,
      consentPolicyVersion: policyVersion,
      consentUpdatedAt: '2026-08-22T06:00:00Z',
      version: 3,
    }),
    changePassword: async () => ({ revokedSessionCount: 1 }),
    listSessions: async () => sessions,
    revokeSession: async () => undefined,
    requestDataExport: async () => ({
      exportId: 'export-1',
      status: 'ready',
      createdAt: '2026-08-22T06:00:00Z',
      expiresAt: '2026-08-29T06:00:00Z',
      downloadHref: '/api/account/data-exports/export-1/download',
    }),
    deactivateAccount: async () => ({ recoverable: true }),
    deleteAccount: async () => ({ recoverable: false }),
    listAdminUsers: async () => ({ items: [], total: 0, nextCursor: null }),
    updateUserRole: async () => { throw new Error('not used') },
    disableUser: async () => { throw new Error('not used') },
    enableUser: async () => { throw new Error('not used') },
    createPasswordReset: async () => { throw new Error('not used') },
    listAuditEvents: async () => ({ items: [], nextCursor: null }),
    consumePasswordReset: async () => undefined,
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function openPartition(name: string) {
  const navigation = screen.getByRole('navigation', { name: '账户设置分区' })
  fireEvent.click(within(navigation).getByRole('button', { name }))
}

describe('AccountSettingsPage', () => {
  it('retries a failed profile without requesting credits or sessions', async () => {
    const getAccount = vi.fn<(signal?: AbortSignal) => Promise<AccountProfile>>()
      .mockRejectedValueOnce(new AccountManagementRequestError('暂时不可用', 503))
      .mockResolvedValueOnce(account)
    const listSessions = vi.fn(async () => [])
    const getCreditSummary = vi.fn(createApi().getCreditSummary)
    const { queryClient } = render(<AccountSettingsPage api={createApi({ getAccount, listSessions, getCreditSummary })} />)

    const error = await screen.findByRole('heading', { name: '暂时无法读取账户设置' })
    expect(error).toBeVisible()
    expect(getAccount).toHaveBeenCalledOnce()
    expect(listSessions).not.toHaveBeenCalled()
    expect(getCreditSummary).not.toHaveBeenCalled()
    expect(queryClient.getQueryState([...settingsKey, 'profile'])?.status).toBe('error')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    expect(await screen.findByRole('heading', { name: '个人资料' })).toBeVisible()
    expect(getAccount).toHaveBeenCalledTimes(2)
    expect(queryClient.getQueryData([...settingsKey, 'profile'])).toEqual(account)
    expect(listSessions).not.toHaveBeenCalled()
    expect(getCreditSummary).not.toHaveBeenCalled()
  })

  it('updates only the mounted profile snapshot after a preferences write without refetching', async () => {
    const getAccount = vi.fn(async () => account)
    const { queryClient } = render(<AccountSettingsPage api={createApi({ getAccount })} />)
    const otherKey = ['private', 'other-user', 'other-session', 'account-settings', 'profile']
    queryClient.setQueryData(otherKey, 'foreign-account')
    await screen.findByRole('heading', { name: '个人资料' })
    openPartition('使用偏好')
    fireEvent.click(screen.getByRole('button', { name: '保存偏好' }))

    expect(await screen.findByText('偏好已保存。')).toBeVisible()
    expect(queryClient.getQueryData([...settingsKey, 'profile'])).toMatchObject({ preferences: { version: 3 } })
    expect(queryClient.getQueryState(otherKey)?.isInvalidated).toBe(false)
    expect(queryClient.getQueryData(otherKey)).toBe('foreign-account')
    expect(queryClient.getQueryData([...settingsKey, 'credits'])).toBeUndefined()
    expect(queryClient.getQueryData([...settingsKey, 'sessions'])).toBeUndefined()
    expect(getAccount).toHaveBeenCalledOnce()
    expect(screen.getByRole('heading', { name: '使用偏好' })).toBeVisible()
  })

  it('keeps the account settings usable when a credits or sessions read fails, and retries only that section', async () => {
    const loadCredits = createApi().getCreditSummary
    const getCreditSummary = vi.fn(loadCredits).mockRejectedValueOnce(new AccountManagementRequestError('临时不可用', 503))
    const listSessions = vi.fn(async () => sessions).mockRejectedValueOnce(new AccountManagementRequestError('临时不可用', 503))
    const getAccount = vi.fn(async () => account)
    render(<AccountSettingsPage api={createApi({ getAccount, getCreditSummary, listSessions })} />)
    fireEvent.click(await screen.findByRole('button', { name: '修改显示名称' }))
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: '还没提交的资料草稿' } })
    for (const label of ['使用偏好', '数据与隐私', '账户状态']) {
      openPartition(label)
      expect(screen.getByRole('heading', { name: label })).toBeVisible()
    }
    expect(getCreditSummary).not.toHaveBeenCalled()
    expect(listSessions).not.toHaveBeenCalled()
    openPartition('积分与用量')
    const creditError = await screen.findByRole('alert')
    expect(creditError).toHaveTextContent('暂时无法读取积分与用量')
    expect(screen.getByRole('navigation', { name: '账户设置分区' })).toBeVisible()
    expect(screen.queryByText('完成首轮对话后', { exact: false })).not.toBeInTheDocument()
    fireEvent.click(within(creditError).getByRole('button', { name: '重试' }))
    expect(await screen.findByLabelText('积分余额数值')).toHaveTextContent('1,200')
    expect(getCreditSummary).toHaveBeenCalledTimes(2)
    expect(listSessions).not.toHaveBeenCalled()

    openPartition('安全')
    const sessionsError = await screen.findByRole('alert')
    expect(sessionsError).toHaveTextContent('暂时无法读取活跃会话')
    expect(screen.getByLabelText('当前密码')).toBeVisible()
    expect(screen.queryByText('没有其他活跃会话')).not.toBeInTheDocument()
    fireEvent.click(within(sessionsError).getByRole('button', { name: '重试' }))
    expect(await screen.findByText('Chrome · Windows')).toBeVisible()
    expect(listSessions).toHaveBeenCalledTimes(2)
    expect(getCreditSummary).toHaveBeenCalledTimes(2)

    openPartition('个人资料')
    expect(screen.getByLabelText('显示名称')).toHaveValue('还没提交的资料草稿')
    expect(getAccount).toHaveBeenCalledOnce()
  })

  it('opens credits directly without sessions, cancels an abandoned read, and ignores its late result after reopening', async () => {
    const old = deferred<Awaited<ReturnType<AccountManagementApi['getCreditSummary']>>>()
    const current = await createApi().getCreditSummary()
    const getCreditSummary = vi.fn(createApi().getCreditSummary)
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ ...current, balance: 2345 })
    const listSessions = vi.fn(async () => sessions)
    render(<AccountSettingsPage initialSection="credits" api={createApi({ getCreditSummary, listSessions })} />)
    expect(await screen.findByText('正在读取积分与用量')).toBeVisible()
    const firstSignal = getCreditSummary.mock.calls[0][1]
    expect(firstSignal?.aborted).toBe(false)
    expect(listSessions).not.toHaveBeenCalled()
    openPartition('个人资料')
    expect(firstSignal?.aborted).toBe(true)
    openPartition('积分与用量')
    expect(await screen.findByLabelText('积分余额数值')).toHaveTextContent('2,345')
    await act(async () => old.resolve({ ...current, balance: 9876 }))
    expect(screen.getByLabelText('积分余额数值')).toHaveTextContent('2,345')
    expect(getCreditSummary).toHaveBeenCalledTimes(2)
    expect(listSessions).not.toHaveBeenCalled()
  })

  it('cancels switched and closed sessions without clearing a new identity, but reports a current 401', async () => {
    const stale = deferred<AccountSession[]>()
    const current = deferred<AccountSession[]>()
    const third = deferred<AccountSession[]>()
    const listSessions = vi.fn<(signal?: AbortSignal) => Promise<AccountSession[]>>()
      .mockReturnValueOnce(stale.promise).mockReturnValueOnce(current.promise).mockReturnValueOnce(third.promise)
    const expire = vi.fn()
    const view = render(<AccountSettingsPage api={createApi({ listSessions })} onSessionExpired={expire} />)
    await screen.findByRole('heading', { name: '个人资料' })
    openPartition('安全')
    await waitFor(() => expect(listSessions).toHaveBeenCalledOnce())
    view.switchSession('second-session')
    expect(listSessions.mock.calls[0][0]?.aborted).toBe(true)
    await screen.findByRole('heading', { name: '个人资料' })
    openPartition('安全')
    await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2))
    await act(async () => stale.reject(new AccountManagementRequestError('先前会话的错误', 401)))
    expect(expire).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await act(async () => current.reject(new AccountManagementRequestError('当前会话的错误', 401)))
    await waitFor(() => expect(expire).toHaveBeenCalledOnce())
    fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(3))
    view.unmount()
    expect(listSessions.mock.calls[2][0]?.aborted).toBe(true)
    await act(async () => third.reject(new AccountManagementRequestError('关闭后的错误', 401)))
    expect(expire).toHaveBeenCalledOnce()
  })

  it('cancels a previous device read when a password write revoked the other devices', async () => {
    const old = deferred<AccountSession[]>()
    const listSessions = vi.fn<(signal?: AbortSignal) => Promise<AccountSession[]>>()
      .mockReturnValueOnce(old.promise).mockResolvedValueOnce([sessions[0]])
    const changePassword = vi.fn(async () => ({ revokedSessionCount: 1 }))
    render(<AccountSettingsPage api={createApi({ listSessions, changePassword })} />)
    await screen.findByRole('heading', { name: '个人资料' })
    openPartition('安全')
    await waitFor(() => expect(listSessions).toHaveBeenCalledOnce())
    fireEvent.change(screen.getByLabelText('当前密码'), { target: { value: 'fixture-pwd' } })
    fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'fixture-pwd-new' } })
    fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'fixture-pwd-new' } })
    fireEvent.click(screen.getByRole('button', { name: '更新密码' }))
    expect(await screen.findByText('没有其他活跃会话')).toBeVisible()
    expect(changePassword).toHaveBeenCalledOnce()
    expect(listSessions.mock.calls[0][0]?.aborted).toBe(true)
    await act(async () => old.resolve(sessions))
    expect(screen.queryByText('Chrome · Windows')).not.toBeInTheDocument()
    expect(listSessions).toHaveBeenCalledTimes(2)
  })

  it('omits notification controls without a delivery service while preserving the stored preference', async () => {
    const updatePreferences = vi.fn(async () => account.preferences)
    render(<AccountSettingsPage api={createApi({ updatePreferences })} />)
    await screen.findByRole('heading', { name: '个人资料' })
    openPartition('使用偏好')
    expect(screen.queryByRole('checkbox', { name: /研究进度与内测通知/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '保存偏好' }))
    await waitFor(() => expect(updatePreferences).toHaveBeenCalledWith(expect.objectContaining({ researchUpdatesEnabled: true })))
  })

  it('shows the sign-out action below the settings navigation', async () => {
    const onLogout = vi.fn()
    render(<AccountSettingsPage api={createApi()} onLogout={onLogout} />)

    await screen.findByRole('navigation', { name: '账户设置分区' })
    const button = screen.getByRole('button', { name: '退出登录' })
    expect(button).toBeVisible()

    fireEvent.click(button)
    expect(onLogout).toHaveBeenCalledOnce()
  })

  it('shows one settings partition at a time and switches it from the left navigation', async () => {
    render(<AccountSettingsPage api={createApi()} />)

    expect(await screen.findByRole('heading', { name: '个人资料' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: '使用偏好' })).not.toBeInTheDocument()

    const navigation = screen.getByRole('navigation', { name: '账户设置分区' })
    fireEvent.click(within(navigation).getByRole('button', { name: '使用偏好' }))

    expect(screen.getByRole('heading', { name: '使用偏好' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: '个人资料' })).not.toBeInTheDocument()
  })

  it('previews English immediately and persists the locale preference', async () => {
    const updatePreferences = vi.fn(async (input) => ({
      ...account.preferences,
      locale: input.locale,
      timezone: input.timezone,
      researchUpdatesEnabled: input.researchUpdatesEnabled,
      version: 3,
    }))
    render(
      <AppLocaleProvider>
        <AccountSettingsPage api={createApi({ updatePreferences })} />
      </AppLocaleProvider>,
    )

    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('使用偏好')
    fireEvent.change(screen.getByLabelText('界面语言'), { target: { value: 'en-US' } })

    expect(screen.getByRole('heading', { name: 'Preferences' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Credits & usage' })).toBeVisible()
    expect(document.documentElement).toHaveAttribute('lang', 'en')

    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }))
    await waitFor(() => expect(updatePreferences).toHaveBeenCalledWith(
      expect.objectContaining({ locale: 'en-US' }),
    ))
  })

  it('loads the credit balance and token ledger inside its own settings partition', async () => {
    const getCreditSummary = vi.fn(async () => ({
      balance: 1162,
      creditLimit: 3000,
      grantAmount: 3000,
      isUnlimited: false,
      entries: [{
        entryId: 'entry-1',
        kind: 'usage' as const,
        points: -38,
        balanceAfter: 1162,
        inputTokens: 600,
        outputTokens: 800,
        model: 'deepseek-v4-flash',
        createdAt: '2026-08-22T06:00:00Z',
      }],
      totalEntries: 1,
      nextCursor: null,
    }))
    const api = { ...createApi(), getCreditSummary } as AccountManagementApi

    render(<AccountSettingsPage api={api} />)

    const navigation = await screen.findByRole('navigation', { name: '账户设置分区' })
    fireEvent.click(within(navigation).getByRole('button', { name: '积分与用量' }))

    expect(getCreditSummary).toHaveBeenCalledOnce()
    expect(await screen.findByLabelText('积分余额数值')).toHaveTextContent('1,162/ 3,000')
    expect(screen.getByRole('progressbar', { name: '积分余额' })).toHaveAttribute('aria-valuenow', '39')
    expect(screen.getByText('剩余 39%')).toBeVisible()
    expect(screen.getByText('600 输入 · 800 输出 token')).toBeVisible()
    expect(screen.getByText('-38')).toBeVisible()
    expect(screen.queryByText(/deepseek-v4-flash/)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '个人资料' })).not.toBeInTheDocument()
  })

  it('pages the credit consumption ledger without appending one long list', async () => {
    const firstEntry = {
      entryId: 'entry-new',
      kind: 'usage' as const,
      points: -20,
      balanceAfter: 1100,
      inputTokens: 100,
      outputTokens: 25,
      createdAt: '2026-08-23T06:00:00Z',
    }
    const olderEntry = {
      ...firstEntry,
      entryId: 'entry-old',
      points: -12,
      balanceAfter: 1120,
      createdAt: '2026-08-01T06:00:00Z',
    }
    const getCreditSummary = vi.fn(async (input?: { cursor?: string; limit?: number }) => (
      input?.cursor === '10'
        ? {
            balance: 1100,
            creditLimit: 3000,
            grantAmount: 3000,
            isUnlimited: false,
            entries: [olderEntry],
            totalEntries: 11,
            nextCursor: null,
          }
        : {
            balance: 1100,
            creditLimit: 3000,
            grantAmount: 3000,
            isUnlimited: false,
            entries: [firstEntry],
            totalEntries: 11,
            nextCursor: '10',
          }
    ))
    render(<AccountSettingsPage api={createApi({ getCreditSummary })} />)

    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('积分与用量')
    expect(await screen.findByText('-20')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '下一页积分消耗记录' }))

    await waitFor(() => expect(getCreditSummary).toHaveBeenLastCalledWith({
      cursor: '10',
      limit: 10,
    }, expect.any(AbortSignal)))
    expect(await screen.findByText('-12')).toBeVisible()
    expect(screen.queryByText('-20')).not.toBeInTheDocument()
    expect(screen.getByText('第 2 页')).toBeVisible()
  })

  it('cancels an abandoned pagination read while keeping the prior page and its draft', async () => {
    const old = deferred<Awaited<ReturnType<AccountManagementApi['getCreditSummary']>>>()
    const first = { ...await createApi().getCreditSummary(), totalEntries: 11, nextCursor: '10' }
    const getCreditSummary = vi.fn(createApi().getCreditSummary).mockResolvedValueOnce(first)
      .mockReturnValueOnce(old.promise).mockResolvedValueOnce({ ...first, balance: 3456, nextCursor: null })
    render(<AccountSettingsPage api={createApi({ getCreditSummary })} />)
    await screen.findByRole('heading', { name: '个人资料' })
    openPartition('积分与用量')
    fireEvent.change(await screen.findByLabelText('积分兑换码'), { target: { value: 'LOCAL-DRAFT' } })
    fireEvent.click(screen.getByRole('button', { name: '下一页积分消耗记录' }))
    await waitFor(() => expect(getCreditSummary).toHaveBeenCalledTimes(2))
    expect(screen.getByText('第 1 页')).toBeVisible()
    openPartition('个人资料')
    expect(getCreditSummary.mock.calls[1][1]?.aborted).toBe(true)
    openPartition('积分与用量')
    expect(screen.getByText('第 1 页')).toBeVisible()
    expect(screen.getByLabelText('积分兑换码')).toHaveValue('LOCAL-DRAFT')
    await waitFor(() => expect(screen.getByRole('button', { name: '下一页积分消耗记录' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '下一页积分消耗记录' }))
    expect(await screen.findByText('第 2 页')).toBeVisible()
    await act(async () => old.resolve({ ...first, balance: 9999 }))
    expect(screen.getByLabelText('积分余额数值')).toHaveTextContent('3,456')
    expect(getCreditSummary).toHaveBeenCalledTimes(3)
  })

  it('redeems one code and refreshes the visible credit balance', async () => {
    const getCreditSummary = vi.fn()
      .mockResolvedValueOnce({
        balance: 1200,
        creditLimit: 3000,
        grantAmount: 3000,
        isUnlimited: false,
        entries: [],
        totalEntries: 0,
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        balance: 3000,
        creditLimit: 3000,
        grantAmount: 3000,
        isUnlimited: false,
        entries: [],
        totalEntries: 0,
        nextCursor: null,
      })
    const redeemCredits = vi.fn(async () => ({ redeemedPoints: 3000, balance: 3000 }))
    render(<AccountSettingsPage api={createApi({ getCreditSummary, redeemCredits })} />)

    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('积分与用量')
    fireEvent.change(await screen.findByLabelText('积分兑换码'), {
      target: { value: 'QX-7KDM-4XJP-9TWR-P6AC' },
    })
    fireEvent.click(screen.getByRole('button', { name: '兑换积分' }))

    await waitFor(() => expect(redeemCredits).toHaveBeenCalledWith({
      code: 'QX-7KDM-4XJP-9TWR-P6AC',
      idempotencyKey: expect.any(String),
    }))
    await waitFor(() => expect(screen.getByLabelText('积分余额数值')).toHaveTextContent('3,000/ 3,000'))
    expect(screen.getByRole('status')).toHaveTextContent('积分已恢复至 3,000')
  })

  it('shows an unlimited balance for the provisioned administrator', async () => {
    const api = createApi({
      getCreditSummary: async () => ({
        balance: 3000,
        creditLimit: 3000,
        grantAmount: 3000,
        isUnlimited: true,
        entries: [],
        totalEntries: 0,
        nextCursor: null,
      }),
    })

    render(<AccountSettingsPage api={api} />)

    const navigation = await screen.findByRole('navigation', { name: '账户设置分区' })
    fireEvent.click(within(navigation).getByRole('button', { name: '积分与用量' }))

    expect(await screen.findByText('无限')).toBeVisible()
    expect(screen.getByText('管理员账户不扣减积分')).toBeVisible()
  })

  it('recovers from a failed load and explains an empty session list', async () => {
    let attempt = 0
    const api = createApi({
      getAccount: async () => {
        attempt += 1
        if (attempt === 1) throw new Error('network unavailable')
        return account
      },
      listSessions: async () => [],
    })

    render(<AccountSettingsPage api={api} />)

    expect(screen.getByRole('status')).toHaveTextContent('正在读取账户设置')
    const loadError = await screen.findByRole('alert')
    expect(loadError).toHaveTextContent('暂时无法读取账户设置')
    fireEvent.click(within(loadError).getByRole('button', { name: '重试' }))

    expect(await screen.findByRole('heading', { name: '账户设置' })).toBeVisible()
    expect(within(screen.getByRole('region', { name: '个人资料' })).getByText('lin@example.com')).toBeVisible()
    openPartition('安全')
    expect(await screen.findByText('没有其他活跃会话')).toBeVisible()
  })

  it('saves a profile once while the request is pending and keeps versioned input', async () => {
    const update = deferred<AccountProfile>()
    const updateProfile = vi.fn(() => update.promise)
    const onProfileUpdated = vi.fn()
    const api = createApi({ updateProfile })
    render(<AccountSettingsPage api={api} onProfileUpdated={onProfileUpdated} />)

    fireEvent.click(await screen.findByRole('button', { name: '修改显示名称' }))
    const displayName = await screen.findByLabelText('显示名称')
    fireEvent.change(displayName, { target: { value: '林研究员' } })
    const save = screen.getByRole('button', { name: '保存资料' })
    fireEvent.click(save)
    fireEvent.click(save)

    expect(updateProfile).toHaveBeenCalledOnce()
    expect(updateProfile).toHaveBeenCalledWith(expect.objectContaining({
      displayName: '林研究员',
      expectedVersion: 3,
      idempotencyKey: expect.any(String),
    }))
    expect(save).toBeDisabled()

    update.resolve({ ...account, displayName: '林研究员', version: 4 })
    expect(await screen.findByRole('status')).toHaveTextContent('资料已保存')
    expect(screen.queryByRole('button', { name: '保存资料' })).not.toBeInTheDocument()
    expect(screen.getAllByText('林研究员').length).toBeGreaterThan(0)
    expect(onProfileUpdated).toHaveBeenCalledWith(expect.objectContaining({
      displayName: '林研究员',
      version: 4,
    }))
  })

  it('reuses one mutation key after a network failure for the same user intent', async () => {
    const updateProfile = vi.fn()
      .mockRejectedValueOnce(new TypeError('network unavailable'))
      .mockResolvedValueOnce({ ...account, displayName: '林研究员', version: 4 })
    render(<AccountSettingsPage api={createApi({ updateProfile })} />)

    fireEvent.click(await screen.findByRole('button', { name: '修改显示名称' }))
    const displayName = await screen.findByLabelText('显示名称')
    fireEvent.change(displayName, { target: { value: '林研究员' } })
    const save = screen.getByRole('button', { name: '保存资料' })
    fireEvent.click(save)

    expect(await screen.findByRole('alert')).toHaveTextContent('操作未完成')
    fireEvent.click(save)

    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(2))
    expect(updateProfile.mock.calls[1][0].idempotencyKey).toBe(
      updateProfile.mock.calls[0][0].idempotencyKey,
    )
    expect(await screen.findByRole('status')).toHaveTextContent('资料已保存')
  })

  it('traps focus in a session confirmation and restores the trigger after Escape', async () => {
    const revokeSession = vi.fn(async () => undefined)
    render(<AccountSettingsPage api={createApi({ revokeSession })} />)

    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('安全')
    const trigger = await screen.findByRole('button', { name: '撤销 Chrome · Windows 会话' })
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: '撤销这个会话？' })
    expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus()
    fireEvent.keyDown(dialog, { key: 'Escape' })

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()

    fireEvent.click(trigger)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认撤销' }))
    await waitFor(() => expect(revokeSession).toHaveBeenCalledWith(
      'session-other',
      { idempotencyKey: expect.any(String) },
    ))
    expect(screen.queryByText('Chrome · Windows')).not.toBeInTheDocument()
    expect(await screen.findByRole('status')).toHaveTextContent('会话已撤销')
  })

  it.each([
    ['zh-CN', '账户设置', '安全', '撤销 Chrome · Windows 会话', '确认撤销', '该设备已不在当前会话列表。'],
    ['en-US', 'Account settings', 'Security', 'Revoke Chrome · Windows session', 'Revoke session', 'That device is no longer in your active sessions.'],
  ] as const)('reads only this device list on a stale revoke in %s and does not claim a successful revoke', async (locale, title, security, row, confirm, result) => {
    const getAccount = vi.fn(async () => ({ ...account, preferences: { ...account.preferences, locale } }))
    const getCreditSummary = vi.fn(createApi().getCreditSummary)
    const listSessions = vi.fn(createApi().listSessions)
      .mockResolvedValueOnce(sessions).mockResolvedValueOnce([sessions[0]])
    const revokeSession = vi.fn(createApi().revokeSession)
      .mockRejectedValueOnce(new AccountManagementRequestError('original not found', 404, 'not_found'))
    const { queryClient } = render(<AccountSettingsPage api={createApi({ getAccount, getCreditSummary, listSessions, revokeSession })} />)
    await screen.findByRole('heading', { name: title })
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: security }))
    fireEvent.click(await screen.findByRole('button', { name: row }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: confirm }))

    const notice = await screen.findByText(result)
    expect(notice).toBeVisible()
    const activeSessions = screen.getByRole('heading', { name: locale === 'zh-CN' ? '活跃会话' : 'Active sessions' })
    expect(activeSessions.parentElement?.nextElementSibling).toBe(notice)
    expect(activeSessions).toHaveFocus()
    expect(screen.queryByText(/会话已撤销。|Session revoked\./)).not.toBeInTheDocument()
    expect(screen.queryByText('Chrome · Windows')).not.toBeInTheDocument()
    expect(screen.getByText('Safari · macOS')).toBeVisible()
    expect(listSessions).toHaveBeenCalledTimes(2)
    expect(getAccount).toHaveBeenCalledOnce()
    expect(getCreditSummary).not.toHaveBeenCalled()
    expect(revokeSession).toHaveBeenCalledExactlyOnceWith('session-other', { idempotencyKey: expect.any(String) })
    expect(queryClient.getQueryData([...settingsKey, 'sessions'])).toEqual([sessions[0]])
  })

  it('switches to an explicit read-only recheck when the post-404 device list read fails', async () => {
    const listSessions = vi.fn(createApi().listSessions)
      .mockResolvedValueOnce(sessions)
      .mockRejectedValueOnce(new AccountManagementRequestError('could not reload', 503))
      .mockResolvedValueOnce([sessions[0]])
    const revokeSession = vi.fn(createApi().revokeSession)
      .mockRejectedValueOnce(new AccountManagementRequestError('original not found', 404, 'not_found'))
    render(<AccountSettingsPage api={createApi({ listSessions, revokeSession })} />)
    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('安全')
    fireEvent.click(await screen.findByRole('button', { name: '撤销 Chrome · Windows 会话' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认撤销' }))

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('未能确认这个设备的当前状态')
    expect(screen.getByText('Chrome · Windows')).toBeVisible()
    expect(screen.queryByText('该设备已不在当前会话列表。')).not.toBeInTheDocument()
    const dialog = screen.getByRole('dialog', { name: '核对这个设备的会话状态？' })
    expect(dialog).toHaveTextContent('不会再次发送撤销请求')
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    fireEvent.click(screen.getByRole('button', { name: '撤销 Chrome · Windows 会话' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '核对会话列表' }))
    expect(await screen.findByText('该设备已不在当前会话列表。')).toBeVisible()
    expect(listSessions).toHaveBeenCalledTimes(3)
    expect(revokeSession).toHaveBeenCalledOnce()
  })

  it('reports a genuine session expiry from the one after-404 read only once', async () => {
    const listSessions = vi.fn(createApi().listSessions)
      .mockResolvedValueOnce(sessions)
      .mockRejectedValueOnce(new AccountManagementRequestError('real expiry', 401, 'unauthenticated'))
    const revokeSession = vi.fn(createApi().revokeSession)
      .mockRejectedValueOnce(new AccountManagementRequestError('original not found', 404, 'not_found'))
    const onSessionExpired = vi.fn()
    render(<AccountSettingsPage api={createApi({ listSessions, revokeSession })} onSessionExpired={onSessionExpired} />)
    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('安全')
    fireEvent.click(await screen.findByRole('button', { name: '撤销 Chrome · Windows 会话' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认撤销' }))

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('登录已过期')
    expect(onSessionExpired).toHaveBeenCalledOnce()
    expect(listSessions).toHaveBeenCalledTimes(2)
    expect(revokeSession).toHaveBeenCalledOnce()
  })

  it.each([false, true])('does not confirm cached-device removal on an inconclusive read (%s other session)', async (otherSession) => {
    const fresh = otherSession ? [{ ...sessions[0], sessionId: 'new-session', deviceLabel: 'Different session' }] : sessions
    const listSessions = vi.fn(createApi().listSessions).mockResolvedValueOnce(sessions).mockResolvedValueOnce(fresh)
    const revokeSession = vi.fn(createApi().revokeSession)
      .mockRejectedValueOnce(new AccountManagementRequestError('original not found', 404, 'not_found'))
    const { queryClient } = render(<AccountSettingsPage api={createApi({ listSessions, revokeSession })} />)
    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('安全')
    fireEvent.click(await screen.findByRole('button', { name: '撤销 Chrome · Windows 会话' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认撤销' }))

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('未能确认这个设备的当前状态')
    expect(screen.queryByText('该设备已不在当前会话列表。')).not.toBeInTheDocument()
    expect(screen.queryByText('Different session')).not.toBeInTheDocument()
    expect(queryClient.getQueryData([...settingsKey, 'sessions'])).toEqual(sessions)
    expect(listSessions).toHaveBeenCalledTimes(2)
    expect(revokeSession).toHaveBeenCalledOnce()
  })

  it.each([
    [401, 'unauthenticated'], [404, 'unrelated_missing'], [409, 'idempotency_conflict'], [503, 'unavailable'],
  ] as const)('does not reload on other errors (%i / %s)', async (status, code) => {
    const listSessions = vi.fn(createApi().listSessions)
    const revokeSession = vi.fn(createApi().revokeSession)
      .mockRejectedValueOnce(new AccountManagementRequestError('original failure', status, code))
    const onSessionExpired = vi.fn()
    render(<AccountSettingsPage api={createApi({ listSessions, revokeSession })} onSessionExpired={onSessionExpired} />)
    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('安全')
    fireEvent.click(await screen.findByRole('button', { name: '撤销 Chrome · Windows 会话' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认撤销' }))

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toBeVisible()
    expect(screen.getByRole('button', { name: '确认撤销' })).toBeEnabled()
    expect(onSessionExpired).toHaveBeenCalledTimes(status === 401 ? 1 : 0)
    expect(listSessions).toHaveBeenCalledOnce()
    expect(revokeSession).toHaveBeenCalledOnce()
  })

  it.each([false, true])('does not reuse the old owner after session replacement (%s recheck already pending)', async (readPending) => {
    const post = deferred<void>()
    const read = deferred<AccountSession[]>()
    const listSessions = vi.fn(createApi().listSessions).mockResolvedValueOnce(sessions).mockImplementationOnce(() => read.promise)
    const revokeSession = vi.fn(createApi().revokeSession).mockImplementationOnce(() => post.promise)
    const getAccount = vi.fn(createApi().getAccount)
      .mockResolvedValueOnce(account).mockResolvedValueOnce({ ...account, userId: 'another-user', displayName: '另一位研究者' })
    const { switchSession } = render(<AccountSettingsPage api={createApi({ getAccount, listSessions, revokeSession })} />)
    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('安全')
    fireEvent.click(await screen.findByRole('button', { name: '撤销 Chrome · Windows 会话' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认撤销' }))
    const stale = new AccountManagementRequestError('original not found', 404, 'not_found')
    if (readPending) {
      await act(() => { post.reject(stale) })
      await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2))
    }
    switchSession('another-session', { ...account, userId: 'another-user' })
    await screen.findByText('另一位研究者', { selector: '.qs-identity strong' })
    if (readPending) {
      expect(listSessions.mock.calls[1][0]?.aborted).toBe(true)
      await act(() => { read.resolve([sessions[0]]) })
    } else {
      await act(() => { post.reject(stale) })
      expect(listSessions).toHaveBeenCalledOnce()
    }
    expect(screen.queryByText('该设备已不在当前会话列表。')).not.toBeInTheDocument()
    expect(screen.queryByText('Chrome · Windows')).not.toBeInTheDocument()
    expect(revokeSession).toHaveBeenCalledOnce()
  })

  it('changes the password and removes revoked sessions from the visible ledger', async () => {
    const changePassword = vi.fn(async () => ({ revokedSessionCount: 1 }))
    render(<AccountSettingsPage api={createApi({ changePassword })} />)

    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('安全')
    await screen.findByRole('heading', { name: '安全' })
    fireEvent.change(screen.getByLabelText('当前密码'), {
      target: { value: 'research-passphrase' },
    })
    fireEvent.change(screen.getByLabelText('新密码'), {
      target: { value: '12345678' },
    })
    fireEvent.change(screen.getByLabelText('确认新密码'), {
      target: { value: '12345678' },
    })
    fireEvent.click(screen.getByRole('button', { name: '更新密码' }))

    await waitFor(() => expect(changePassword).toHaveBeenCalledWith({
      currentPassword: 'research-passphrase',
      newPassword: '12345678',
      revokeOtherSessions: true,
      idempotencyKey: expect.any(String),
    }))
    expect(await screen.findByRole('status')).toHaveTextContent('密码已更新，已撤销 1 个其他会话')
    expect(screen.queryByText('Chrome · Windows')).not.toBeInTheDocument()
  })

  it('makes model authorization explicit, exposes a real export, and requires typed deletion proof', async () => {
    const updateAuthorization = vi.fn(async () => ({
      ...account.preferences,
      modelImprovementAllowed: true,
      consentUpdatedAt: '2026-08-22T06:00:00Z',
      version: 3,
    }))
    const deleteAccount = vi.fn(async () => ({ recoverable: false as const }))
    const onAccountDeleted = vi.fn()
    render(
      <AccountSettingsPage
        api={createApi({
          updateModelDataAuthorization: updateAuthorization,
          deleteAccount,
        })}
        onAccountDeleted={onAccountDeleted}
      />,
    )

    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('数据与隐私')
    const modelSwitch = await screen.findByRole('switch', { name: '允许用于改进模型' })
    expect(modelSwitch).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(modelSwitch)
    const consentDialog = screen.getByRole('dialog', { name: '允许用于改进模型？' })
    expect(consentDialog).toHaveTextContent('当前不使用你的数据训练模型')
    fireEvent.click(within(consentDialog).getByRole('button', { name: '确认允许' }))
    await waitFor(() => expect(updateAuthorization).toHaveBeenCalledWith({
      allowed: true,
      policyVersion: '2026-08-secondary-use-v1',
      expectedVersion: 2,
      idempotencyKey: expect.any(String),
    }))
    expect(modelSwitch).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(screen.getByRole('button', { name: '导出我的数据' }))
    expect(await screen.findByRole('link', { name: '下载数据副本' })).toHaveAttribute(
      'href',
      '/api/account/data-exports/export-1/download',
    )

    openPartition('账户状态')
    const deleteTrigger = screen.getByRole('button', { name: '永久删除账户' })
    fireEvent.click(deleteTrigger)
    const deleteDialog = screen.getByRole('dialog', { name: '永久删除账户？' })
    expect(deleteDialog).toHaveTextContent('删除后无法恢复')
    const confirm = within(deleteDialog).getByRole('button', { name: '确认永久删除' })
    expect(confirm).toBeDisabled()
    fireEvent.change(within(deleteDialog).getByLabelText('账户邮箱'), {
      target: { value: 'lin@example.com' },
    })
    fireEvent.change(within(deleteDialog).getByLabelText('当前密码'), {
      target: { value: 'research-passphrase' },
    })
    fireEvent.click(confirm)

    await waitFor(() => expect(deleteAccount).toHaveBeenCalledWith({
      currentPassword: 'research-passphrase',
      confirmationEmail: 'lin@example.com',
      idempotencyKey: expect.any(String),
    }))
    expect(onAccountDeleted).toHaveBeenCalledOnce()
  })

  it.each([
    ['永久删除账户', '账户邮箱', 'lin@example.com', '确认永久删除'],
    ['停用账户', '停用原因', '暂停使用', '确认停用'],
  ])('clears confirmation inputs after cancelling %s', async (action, label, value, confirm) => {
    render(<AccountSettingsPage api={createApi()} />)
    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('账户状态')
    const trigger = screen.getByRole('button', { name: action })
    fireEvent.click(trigger)
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByLabelText(label), { target: { value } })
    fireEvent.change(dialog.getByLabelText('当前密码'), { target: { value: 'fixture-password' } })
    expect(dialog.getByRole('button', { name: confirm })).toBeEnabled()
    fireEvent.click(dialog.getByRole('button', { name: '取消' }))
    fireEvent.click(trigger)
    const reopened = within(screen.getByRole('dialog'))
    expect(reopened.getByLabelText(label)).toHaveValue('')
    expect(reopened.getByLabelText('当前密码')).toHaveValue('')
    expect(reopened.getByRole('button', { name: confirm })).toBeDisabled()
  })

  it('explains the fixed deployment administrator boundary without offering deletion', async () => {
    render(<AccountSettingsPage api={createApi({
      getAccount: async () => ({ ...account, role: 'admin', isProtectedAdmin: true }),
    })} />)

    await screen.findByRole('heading', { name: '账户设置' })
    openPartition('账户状态')
    expect(await screen.findByRole('heading', { name: '部署管理员保护' })).toBeVisible()
    expect(screen.getByText(/不能被降级、停用或删除/)).toBeVisible()
    expect(screen.queryByRole('button', { name: '停用账户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '永久删除账户' })).not.toBeInTheDocument()
  })
})

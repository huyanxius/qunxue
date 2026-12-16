import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useState } from 'react'
import { usePrivateQueryKey } from '../../query/privateQueryKey'
import { BrandLoading } from '../../ui/BrandLoading'
import { workspaceControls } from '../../ui/workspaceControls'
import { accountManagementApi } from './accountManagementApi'
import { isAccountManagementRequestError } from './accountManagementModels'
import './admin-operations.css'

const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

type AdminOperationsProps = { onForbidden?(): void; onSessionExpired?(): void }
type RuntimeSettingsQueryKey = readonly ['private', string, string, 'admin-runtime-settings']

export function AdminOperationsPage(props: AdminOperationsProps) {
  const [scope, userId, sessionId] = usePrivateQueryKey()
  const queryKey = useMemo<RuntimeSettingsQueryKey | null>(() => userId === null || sessionId === null
    ? null
    : [scope, userId, sessionId, 'admin-runtime-settings'], [scope, userId, sessionId])
  if (!queryKey) return null

  return <AdminOperationsForSession key={JSON.stringify(queryKey)} queryKey={queryKey} {...props} />
}

function AdminOperationsForSession({
  onForbidden, onSessionExpired, queryKey,
}: AdminOperationsProps & { queryKey: RuntimeSettingsQueryKey }) {
  const queryClient = useQueryClient()
  const { getRuntimeSettings } = accountManagementApi
  const read = useQuery({
    queryKey,
    queryFn: ({ signal }) => getRuntimeSettings?.(signal) ?? null,
    enabled: Boolean(getRuntimeSettings),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    networkMode: 'always',
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  // Abort at route cleanup, before a transport's late 401 reaches the global session observer.
  useLayoutEffect(() => () => { void queryClient.cancelQueries({ queryKey, exact: true }) }, [queryClient, queryKey])

  const [model, setModel] = useState('')
  const [reasoningEffort, setReasoningEffort] = useState('high')
  const [providerBaseUrl, setProviderBaseUrl] = useState('')
  const [status, setStatus] = useState('正在读取服务器配置…')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const handleReadError = useEffectEvent((error: unknown) => {
    if (isAccountManagementRequestError(error)) {
      if (error.status === 401) onSessionExpired?.()
      if (error.status === 403) onForbidden?.()
    }
    setStatus('无法读取服务器配置')
  })
  useEffect(() => {
    if (!getRuntimeSettings) {
      setStatus('当前版本未接入真实配置接口')
      setLoading(false)
      return
    }
    if (!read.isFetchedAfterMount) return
    if (read.isSuccess && read.data) {
      setModel(read.data.model)
      setReasoningEffort(read.data.reasoningEffort)
      setProviderBaseUrl(read.data.providerBaseUrl)
      setStatus('配置来自当前生产服务')
    } else if (read.isError) {
      handleReadError(read.error)
    }
    setLoading(false)
  }, [getRuntimeSettings, read.data, read.error, read.isError, read.isFetchedAfterMount, read.isSuccess])
  async function save() { if (!accountManagementApi.updateRuntimeSettings) return; setSaving(true); setStatus('正在写入配置并重载服务…'); try { await accountManagementApi.updateRuntimeSettings({ model: model.trim(), reasoningEffort }); setStatus('已写入服务器配置，服务正在重载') } catch (error) { if (typeof error === 'object' && error && 'status' in error) { if (error.status === 401) onSessionExpired?.(); if (error.status === 403) onForbidden?.() }; setStatus('写入失败，服务器配置未改变') } finally { setSaving(false) } }
  return (
    <article className="admin-ops-page">
      <header className="admin-ops-hero">
        <p className="admin-ops-eyebrow">ADMIN / RUNTIME CONTROL</p>
        <h1>模型调用配置</h1>
        <p>修改当前 Qunxue 生产服务实际使用的模型与思考强度。</p>
      </header>
      <section className={`admin-ops-panel ${workspaceControls.panelSurface}`}>
        <div className="admin-ops-panel__heading">
          <div>
            <p className="admin-ops-eyebrow">LIVE CONFIGURATION</p>
            <h2>当前服务器配置</h2>
          </div>
          <div className="admin-ops-muted">{loading || saving ? <BrandLoading compact message={status} /> : status}</div>
        </div>
        <dl className="admin-ops-facts">
          <div><dt>调用地址</dt><dd>{providerBaseUrl || '读取中…'}</dd></div>
          <div><dt>当前模型</dt><dd>{model || '读取中…'}</dd></div>
          <div><dt>思考强度</dt><dd>{reasoningEffort}</dd></div>
        </dl>
        <div className="admin-ops-form">
          <label>
            <span>切换模型 ID</span>
            <input
              className={workspaceControls.strongNativeField}
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder="例如 gpt-5.6-sol"
            />
          </label>
          <label>
            <span>思考强度</span>
            <select
              className={workspaceControls.strongNativeField}
              value={reasoningEffort}
              onChange={(event) => setReasoningEffort(event.target.value)}
            >
              {efforts.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
            </select>
          </label>
          <button
            className={workspaceControls.primaryAction}
            type="button"
            disabled={saving || !model.trim()}
            onClick={() => void save()}
          >
            {saving ? '正在应用…' : '应用并重载服务'}
          </button>
        </div>
        <p className={`admin-ops-note ${workspaceControls.notice}`}>
          保存会更新服务器 canonical 配置并重启 `qunxue-api`。下一次请求将使用新配置。
        </p>
      </section>
    </article>
  )
}

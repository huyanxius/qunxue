import { BrandLoading } from '../../ui/BrandLoading'
import { CaretDownIcon, ArrowCounterClockwiseIcon, ArrowUpRightIcon, BrainIcon, ClockCounterClockwiseIcon, PencilSimpleIcon, PlusIcon, QuotesIcon, SlidersHorizontalIcon, TrashIcon, XIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { loadMemoryOverview, loadMemories, loadMemoryHistory, memoryPreviewLimits, removeMemory, saveMemory, saveMemorySettings, type ResearchMemory, type ResearchMemoryLimits, type ResearchMemorySettings } from '../../modules/research-memory'
import { ResearchHubToolbar } from './ResearchHubToolbar'
import { memoryPreview } from './researchMemoryPreview'
import './research-memory-panel.css'

const originLabels = { manual: '手动记录', explicit: '对话中记住', learned: '自动整理' }
const date = (value: string) => new Date(value).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
const message = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试。'

function loadMemoryDeleteUi() {
  return import('../../ui').then(({
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
    AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
  }) => ({
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
    AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
  }))
}

type MemoryDeleteUi = Awaited<ReturnType<typeof loadMemoryDeleteUi>>

let memoryDeleteAssets: Promise<MemoryDeleteUi> | undefined

function loadMemoryDeleteAssets() {
  // Keep a failed preload closed until page reload; Vite may have already
  // registered a stylesheet that failed, so the same document cannot retry safely.
  return memoryDeleteAssets ??= Promise.all([loadMemoryDeleteUi(), import('../../ui/materials-pilot.css')]).then(([ui]) => ui)
}

function MemoryDeleteConfirmation({ ui, preview, busy, onDismiss, onConfirm, onRestoreFocus }: {
  ui: MemoryDeleteUi
  preview: boolean
  busy: boolean
  onDismiss: () => void
  onConfirm: () => void
  onRestoreFocus: () => void
}) {
  const {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
    AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
  } = ui
  return <AlertDialog open onOpenChange={open => { if (!open) onDismiss() }}>
    <AlertDialogContent className="research-memory__delete-dialog" aria-modal="true" aria-busy={busy || undefined} onCloseAutoFocus={event => {
      event.preventDefault()
      onRestoreFocus()
    }}>
      <AlertDialogTitle>确认删除记忆</AlertDialogTitle>
      <AlertDialogDescription>{preview ? '删除这条示例记忆？刷新预览可以恢复。' : '删除这条记忆及其修改历史？原始对话仍保留。'}</AlertDialogDescription>
      <AlertDialogFooter>
        <AlertDialogCancel aria-disabled={busy || undefined}>取消</AlertDialogCancel>
        <AlertDialogAction variant="destructive" aria-disabled={busy || undefined} onClick={event => {
          // The confirmation stays visible until the existing versioned request settles.
          event.preventDefault()
          onConfirm()
        }}>确认删除</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

export function ResearchMemoryPanel({ taskId, projectName, preview = false }: { taskId: string | null; projectName?: string; preview?: boolean }) {
  const [params] = useSearchParams()
  const exitParams = new URLSearchParams(params); exitParams.delete('preview')
  const [items, setItems] = useState<ResearchMemory[]>(() => preview ? memoryPreview(taskId) : [])
  const [settings, setSettings] = useState<ResearchMemorySettings | null>(() => preview ? { task_id: taskId, version: 0, use_memory: true, learn_memory: true } : null)
  const [limits, setLimits] = useState<ResearchMemoryLimits | null>(() => preview ? memoryPreviewLimits : null)
  // Settings can advance independently; overview requests use the version read with these records.
  const [overviewVersion, setOverviewVersion] = useState<number | null>(null)
  const [loading, setLoading] = useState(!preview)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [summary, setSummary] = useState('')
  const [summaryBusy, setSummaryBusy] = useState(false)
  const [summaryError, setSummaryError] = useState('')
  const [origin, setOrigin] = useState('all')
  const [sort, setSort] = useState('recent')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [editor, setEditor] = useState<ResearchMemory | 'new' | null>(null)
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [deleteUi, setDeleteUi] = useState<MemoryDeleteUi | null>(null)
  const [history, setHistory] = useState<Record<string, ResearchMemory[]>>({})
  const [historyId, setHistoryId] = useState<string | null>(null)
  const [historyBusy, setHistoryBusy] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const deleteTrigger = useRef<HTMLButtonElement>(null)
  const recordsDisclosure = useRef<HTMLButtonElement>(null)
  const refreshRecords = useRef<HTMLButtonElement>(null)
  const deleteFocus = useRef<'trigger' | 'records' | 'refresh'>('trigger')
  const deleting = useRef(false)
  const overviewRequest = useRef<AbortController | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    if (!deleteId || deleteUi) return
    let cancelled = false
    function cancelPendingDialog(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      cancelled = true
      setDeleteId(null)
    }
    // Only the unresolved chunk needs its own Escape handling. The mounted
    // dialog owns the keyboard and focus behavior via the pinned shared UI.
    document.addEventListener('keydown', cancelPendingDialog)
    void loadMemoryDeleteAssets().then(ui => {
      if (!cancelled) setDeleteUi(ui)
    }).catch(() => {
      if (cancelled) return
      setDeleteId(null)
      setError('删除确认暂时无法打开，请刷新页面后再试。')
    })
    return () => {
      cancelled = true
      document.removeEventListener('keydown', cancelPendingDialog)
    }
  }, [deleteId, deleteUi])
  useEffect(() => {
    if (preview) return
    const controller = new AbortController()
    setLoading(true); setError(''); setOverviewVersion(null)
    void loadMemories(taskId, controller.signal).then(result => {
      if (!controller.signal.aborted) { setItems(result.items); setSettings(result.settings); setLimits(result.limits); setOverviewVersion(result.settings.version) }
    }).catch(cause => { if (!controller.signal.aborted) setError(message(cause)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [taskId, preview, reload])
  useEffect(() => { if (editor) editorRef.current?.focus() }, [editor])
  useEffect(() => {
    const controller = new AbortController()
    overviewRequest.current = controller
    setSummary(''); setSummaryError('')
    if (loading || !items.length) { setSummaryBusy(false); return }
    if (preview) {
      setSummary(items.map(item => item.content).join(' '))
      setSummaryBusy(false)
      return
    }
    if (overviewVersion === null) { setSummaryBusy(false); return }
    setSummaryBusy(true)
    void loadMemoryOverview(taskId, overviewVersion, controller.signal).then(value => {
      if (!controller.signal.aborted) setSummary(value)
    }).catch(cause => {
      if (!controller.signal.aborted) setSummaryError(message(cause))
    }).finally(() => { if (!controller.signal.aborted) setSummaryBusy(false) })
    return () => controller.abort()
  }, [taskId, overviewVersion, items, loading, preview])

  async function refreshAfterWrite() {
    // A successful write invalidates the old summary before the next render or refresh response.
    overviewRequest.current?.abort()
    setSummary(''); setSummaryError(''); setSummaryBusy(false)
    setLoading(true); setSettings(null); setOverviewVersion(null)
    try {
      const result = await loadMemories(taskId)
      if (alive.current) { setItems(result.items); setSettings(result.settings); setLimits(result.limits); setOverviewVersion(result.settings.version) }
    } finally { if (alive.current) setLoading(false) }
  }

  function edit(item: ResearchMemory | 'new') { setDeleteId(null); setDetailsOpen(true); setSelectedId(item === 'new' ? null : item.memory_id); setEditor(item); setContent(item === 'new' ? '' : item.content); setError(''); setNotice('') }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!editor || busy || !limits || !content.trim()) return
    if (new TextEncoder().encode(content.trim()).length > limits.max_content_bytes) { setError(`每条记忆最多 ${limits.max_content_bytes} 字节（UTF-8），请缩短内容。`); return }
    if (editor === 'new' && items.length >= limits.max_entries) { setError(`此范围最多保存 ${limits.max_entries} 条记忆，请先删除不再需要的条目。`); return }
    setBusy(true); setError('')
    try {
      const existing = editor === 'new' ? undefined : editor
      const updated: ResearchMemory = preview ? {
        memory_id: existing?.memory_id ?? `preview-${crypto.randomUUID()}`, task_id: taskId, key: existing?.key ?? 'preview.note',
        content: content.trim(), origin: 'manual', version: (existing?.version ?? 0) + 1,
        created_at: existing?.created_at ?? new Date().toISOString(), updated_at: new Date().toISOString(),
        source_conversation_id: null, source_message_id: null, source_quote: null,
      } : await saveMemory(taskId, content.trim(), existing)
      if (!alive.current) return
      if (preview) setHistory(current => ({ ...current, [updated.memory_id]: [updated, ...(current[updated.memory_id] ?? (existing ? [existing] : []))] }))
      else setHistory(current => { const next = { ...current }; delete next[updated.memory_id]; return next })
      setItems(current => [updated, ...current.filter(item => item.memory_id !== updated.memory_id)])
      setEditor(null); setSelectedId(updated.memory_id); setNotice(preview ? '示例已更新，仅保留在当前预览。' : '记忆已保存。')
      if (!preview) await refreshAfterWrite()
    } catch (cause) { if (alive.current) setError(message(cause)) }
    finally { if (alive.current) setBusy(false) }
  }
  function openDelete(item: ResearchMemory) {
    if (busy || deleteId) return
    deleteFocus.current = 'trigger'
    setDeleteId(item.memory_id)
  }
  function restoreDeleteFocus() {
    const target = deleteFocus.current === 'refresh' ? refreshRecords.current
      : deleteFocus.current === 'records' ? recordsDisclosure.current : deleteTrigger.current
    const destination = target?.isConnected ? target : recordsDisclosure.current
    destination?.focus()
  }
  async function remove(item: ResearchMemory) {
    if (deleting.current || busy) return
    deleting.current = true
    setBusy(true); setError('')
    try {
      if (!preview) await removeMemory(item)
      if (!alive.current) return
      deleteFocus.current = 'records'
      setItems(current => current.filter(entry => entry.memory_id !== item.memory_id)); setDeleteId(null); setSelectedId(null); setEditor(null)
      setNotice(preview ? '示例已删除，刷新可恢复。' : '记忆已删除。')
      if (!preview) await refreshAfterWrite()
    } catch (cause) {
      if (alive.current) {
        deleteFocus.current = 'refresh'
        setError(message(cause))
        setDeleteId(null)
      }
    } finally {
      deleting.current = false
      if (alive.current) setBusy(false)
    }
  }
  async function toggle(field: 'use_memory' | 'learn_memory') {
    if (!settings || busy) return
    setBusy(true); setError('')
    try {
      const updated = preview ? { ...settings, [field]: !settings[field], version: settings.version + 1 } : await saveMemorySettings(settings, field, !settings[field])
      if (alive.current) { setSettings(updated); setNotice(preview ? '示例设置已更新。' : '记忆设置已保存。') }
    } catch (cause) { if (alive.current) setError(message(cause)) }
    finally { if (alive.current) setBusy(false) }
  }
  async function showHistory(item: ResearchMemory) {
    if (historyId === item.memory_id) { setHistoryId(null); return }
    setHistoryId(item.memory_id)
    if (history[item.memory_id]) return
    setHistoryBusy(true); setError('')
    try {
      const records = preview ? [item] : await loadMemoryHistory(item.memory_id)
      if (alive.current) setHistory(current => ({ ...current, [item.memory_id]: records }))
    } catch (cause) { if (alive.current) setError(message(cause)) }
    finally { if (alive.current) setHistoryBusy(false) }
  }
  const visible = items.filter(item => (origin === 'all' || item.origin === origin) && `${item.content} ${item.source_quote ?? ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).sort((a, b) => sort === 'recent' ? b.updated_at.localeCompare(a.updated_at) : a.updated_at.localeCompare(b.updated_at))
  const selected = items.find(item => item.memory_id === selectedId)
  const detailOpen = Boolean(selected || editor === 'new')
  const contentBytes = new TextEncoder().encode(content.trim()).length
  const contentTooLong = Boolean(limits && contentBytes > limits.max_content_bytes)
  const atCapacity = Boolean(limits && items.length >= limits.max_entries)

  const editorForm = editor ? <form className="research-memory__editor" onSubmit={event => void submit(event)}>
      <header><strong>{editor === 'new' ? '添加记忆' : '编辑记忆'}</strong><button type="button" aria-label="关闭编辑" disabled={busy} onClick={() => { setEditor(null); if (editor === 'new') setSelectedId(null) }}><XIcon size={17} /></button></header>
      <label htmlFor="memory-content">{taskId ? '希望在这个项目里记住什么？' : '希望 Agent 记住什么？'}</label>
      <textarea ref={editorRef} id="memory-content" rows={4} value={content} onChange={event => setContent(event.target.value)} aria-describedby="memory-content-budget" aria-invalid={contentTooLong} placeholder="例如：比较不同解释时，先回到原始材料核验。" disabled={busy} required />
      <p id="memory-content-budget" className={contentTooLong ? 'research-memory__error' : 'research-memory__notice'}>本条 {contentBytes} / {limits?.max_content_bytes ?? '…'} 字节（UTF-8）{contentTooLong ? '，请缩短内容后保存。' : '；通常一个汉字占 3 字节。'}</p>
      <footer><span>{taskId ? '保存到项目记忆' : '保存到个人记忆'}</span><button type="button" disabled={busy} onClick={() => setEditor(null)}>取消</button><button className="research-memory__primary" type="submit" disabled={busy || !limits || !content.trim() || contentTooLong || (editor === 'new' && atCapacity)}>{busy ? '保存中…' : '保存记忆'}</button></footer>
    </form> : null

  return <div className="research-memory">
    <section className="research-memory__overview" aria-label="记忆概览" aria-busy={loading || summaryBusy}>
      <header className="research-memory__heading">
        <div><h2>{taskId ? '关于这个项目' : 'Agent 记住了什么'}</h2><p>{taskId ? projectName ?? '项目记忆' : '个人记忆'}<span>·</span><span>{loading ? '正在读取…' : `${items.length} 条记忆`}</span>{!loading && limits ? <span>上限 {limits.max_entries} 条</span> : null}</p></div>
        <button type="button" aria-expanded={settingsOpen} aria-controls="memory-settings" onClick={() => setSettingsOpen(open => !open)}><SlidersHorizontalIcon size={16} />记忆设置</button>
      </header>
      {loading || summaryBusy ? <BrandLoading compact message={loading ? '正在读取记忆…' : 'Agent 正在整理记忆概览…'} />
        : summary ? <p className="research-memory__summary">{summary}</p>
        : summaryError ? <div className="research-memory__summary-status"><p>{summaryError}</p><button type="button" onClick={() => setReload(value => value + 1)}>重新整理</button></div>
        : <p className="research-memory__summary-status">{error ? '暂时无法读取记忆。' : taskId ? '这里保存当前项目的研究约定。你可以先添加一条，也可以在项目对话中让 Agent 记住。' : '这里会逐渐形成 Agent 对你的了解。你可以先添加一条记忆，也可以在对话中让它记住。'}</p>}
      <footer className="research-memory__overview-footer">
        <button ref={recordsDisclosure} className="research-memory__disclosure" type="button" aria-expanded={detailsOpen} aria-controls="memory-records" onClick={() => { setDeleteId(null); setDetailsOpen(open => !open) }}><CaretDownIcon size={15} />{detailsOpen ? '收起记忆明细' : '查看记忆明细'}</button>
        <button type="button" disabled={loading || busy || !settings || !limits || atCapacity} onClick={() => edit('new')}><PlusIcon size={15} />添加记忆</button>
        {!preview && summary ? <span>根据已保存的记忆整理，仅供阅读；Agent 每轮按需参考。</span> : null}
      </footer>
      {atCapacity ? <p className="research-memory__notice">已达到 {limits?.max_entries} 条上限，可编辑已有记忆，或删除后再添加。</p> : null}
      {taskId ? <p className="research-memory__notice">项目对话也会参考已开启的个人记忆。</p> : null}
      {settings && !settings.use_memory ? <p className="research-memory__notice">已暂停在对话中使用{taskId ? '项目' : '个人'}记忆，保存的内容仍可查看。</p> : null}
    </section>
    {preview ? <div className="research-memory__preview"><span>示例预览 · 修改不会写入真实记忆</span><Link to={`?${exitParams}`}>查看真实记忆</Link><button type="button" onClick={() => { setItems(memoryPreview(taskId)); setHistory({}); setEditor(null); setDeleteId(null); setHistoryId(null); setSelectedId(null); setNotice('示例已恢复。') }}><ArrowCounterClockwiseIcon size={14} />恢复示例</button></div> : null}
    {settingsOpen ? <section className="research-memory__settings" id="memory-settings" aria-label="记忆设置">
      <div><div><strong>使用{taskId ? '项目' : '个人'}记忆</strong><p>{taskId ? '在当前项目的对话中按需参考这些记忆。' : '在对话中按需参考你的个人记忆。'}关闭后保留内容，不会同时关闭学习。</p></div><button type="button" role="switch" aria-label={`使用${taskId ? '项目' : '个人'}记忆`} aria-checked={settings?.use_memory ?? false} disabled={!settings || busy} onClick={() => void toggle('use_memory')} /></div>
      <div><div><strong>从对话中学习</strong><p>对话闲置后，后台整理值得保留的信息。此开关独立控制学习；关闭后仍可手动添加或在对话中明确要求记住。</p></div><button type="button" role="switch" aria-label="从对话中学习" aria-checked={settings?.learn_memory ?? false} disabled={!settings || busy} onClick={() => void toggle('learn_memory')} /></div>
    </section> : null}
    {error ? <p className="research-memory__error" role="alert">{error} {!preview ? <button ref={refreshRecords} type="button" onClick={() => { setReload(value => value + 1); setEditor(null) }}>刷新记录</button> : null}</p> : null}
    {notice ? <p className="research-memory__notice" role="status">{notice}</p> : null}
    {detailsOpen ? <section className="research-memory__details" id="memory-records" aria-label="记忆明细">
    <p className="research-memory__notice">手动添加、修改或明确要求记住的内容，后台学习不会覆盖；这不代表每轮对话都会加载全文。</p>
    <ResearchHubToolbar query={query} onQueryChange={setQuery} searchLabel="搜索记忆" placeholder="搜索记忆内容">
      <div className="research-memory__filters">
        <select aria-label="记忆来源" value={origin} onChange={event => setOrigin(event.target.value)}><option value="all">全部来源</option>{Object.entries(originLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <select aria-label="记忆排序" value={sort} onChange={event => setSort(event.target.value)}><option value="recent">最近更新</option><option value="oldest">最早更新</option></select>
      </div>
    </ResearchHubToolbar>
    <div className={`research-memory__workspace${detailOpen ? ' has-detail' : ''}`}>
      <div className="research-memory__records">
        <table className="research-memory__table" aria-label={taskId ? '项目记忆列表' : '个人记忆列表'}>
          <thead><tr><th>记忆内容</th><th>来源</th><th>更新于</th></tr></thead>
          <tbody>{visible.map(item => <tr key={item.memory_id} className={selectedId === item.memory_id ? 'is-selected' : ''}>
            <td><button className="research-memory__open" type="button" aria-label={`查看记忆：${item.content}`} aria-expanded={selectedId === item.memory_id} disabled={busy || Boolean(editor)} onClick={() => { setSelectedId(item.memory_id); setDeleteId(null); setHistoryId(null); setError('') }}><span>{item.content}</span><ArrowUpRightIcon size={14} aria-hidden="true" /></button></td>
            <td>{originLabels[item.origin]}</td><td><time dateTime={item.updated_at}>{date(item.updated_at)}</time></td>
          </tr>)}</tbody>
        </table>
        {!loading && !visible.length && !error ? <div className="research-hub__empty"><BrainIcon size={26} /><h2>{query || origin !== 'all' ? '没有匹配的记忆' : '还没有记忆'}</h2><p>{query || origin !== 'all' ? '换一个关键词，或查看全部来源。' : '手动添加，或在对话中让 Agent 记住。'}</p></div> : null}
      </div>
      {detailOpen ? <aside className="research-memory__detail" aria-label="记忆详情">
        {editor ? editorForm : selected ? <>
          <header><h2>记忆详情</h2><button type="button" aria-label="关闭记忆详情" disabled={busy} onClick={() => { setDeleteId(null); setSelectedId(null) }}><XIcon size={17} /></button></header>
          <p className="research-memory__content">{selected.content}</p>
          <div className="research-memory__detail-actions"><button type="button" disabled={busy} onClick={() => edit(selected)}><PencilSimpleIcon size={15} />编辑</button><button ref={deleteTrigger} type="button" aria-haspopup="dialog" aria-busy={deleteId === selected.memory_id && !deleteUi || undefined} disabled={busy} onClick={() => openDelete(selected)}><TrashIcon size={15} />删除</button></div>
          <dl><div><dt>范围</dt><dd>{taskId ? projectName ?? '当前项目' : '个人记忆'}</dd></div><div><dt>来源</dt><dd>{originLabels[selected.origin]}</dd></div><div><dt>创建于</dt><dd>{date(selected.created_at)}</dd></div><div><dt>更新于</dt><dd>{date(selected.updated_at)}</dd></div></dl>
          {selected.source_quote ? <section className="research-memory__source"><h3><QuotesIcon size={14} />来源原话</h3><blockquote>{selected.source_quote}</blockquote>{selected.source_conversation_id ? <Link to={`/agent?conversation_id=${encodeURIComponent(selected.source_conversation_id)}`}>打开来源对话</Link> : null}</section> : null}
          <button type="button" className="research-memory__history-trigger" aria-expanded={historyId === selected.memory_id} disabled={historyBusy} onClick={() => void showHistory(selected)}><ClockCounterClockwiseIcon size={15} />修改历史<span>最近 {Math.min(selected.version, 50)} 个版本</span></button>
          {historyId === selected.memory_id ? <div className="research-memory__history" aria-label="修改历史">{historyBusy && !history[selected.memory_id] ? <BrandLoading compact message="正在读取修改历史…" /> : history[selected.memory_id]?.slice().sort((a, b) => b.version - a.version).map(revision => <div key={revision.version}><small>第 {revision.version} 版 · {date(revision.updated_at)} · {originLabels[revision.origin]}</small><p>{revision.content}</p>{revision.source_quote ? <blockquote>{revision.source_quote}</blockquote> : null}</div>)}</div> : null}
          {deleteId === selected.memory_id && deleteUi ? <MemoryDeleteConfirmation
            ui={deleteUi} preview={preview} busy={busy}
            onDismiss={() => { if (!deleting.current) setDeleteId(null) }}
            onConfirm={() => void remove(selected)}
            onRestoreFocus={restoreDeleteFocus}
          /> : null}
        </> : null}
      </aside> : null}
    </div>
    </section> : null}
  </div>
}

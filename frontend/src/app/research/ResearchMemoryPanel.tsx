import { BrandLoading } from '../../ui/BrandLoading'
import { useAppLocale } from '../../i18n/appLocale'
import { displayMemoryPanelFailure, getResearchMemoryPanelCopy, type MemoryPanelCopy, type MemoryPanelFailure, type MemoryPanelNotice } from './researchMemoryPanelCopy'
import { CaretDownIcon, ArrowCounterClockwiseIcon, ArrowUpRightIcon, BrainIcon, ClockCounterClockwiseIcon, PencilSimpleIcon, PlusIcon, QuotesIcon, SlidersHorizontalIcon, TrashIcon, XIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { loadMemoryOverview, loadMemories, loadMemoryHistory, memoryPreviewLimits, removeMemory, saveMemory, saveMemorySettings, type ResearchMemory, type ResearchMemoryLimits, type ResearchMemorySettings } from '../../modules/research-memory'
import { ResearchHubToolbar } from './ResearchHubToolbar'
import { memoryPreview } from './researchMemoryPreview'
import './research-memory-panel.css'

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

function MemoryDeleteConfirmation({ ui, copy, preview, busy, onDismiss, onConfirm, onRestoreFocus }: {
  ui: MemoryDeleteUi
  copy: Pick<MemoryPanelCopy, 'dialog' | 'actions'>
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
      <AlertDialogTitle>{copy.dialog.title}</AlertDialogTitle>
      <AlertDialogDescription>{preview ? copy.dialog.previewDescription : copy.dialog.description}</AlertDialogDescription>
      <AlertDialogFooter>
        <AlertDialogCancel aria-disabled={busy || undefined}>{copy.actions.cancel}</AlertDialogCancel>
        <AlertDialogAction variant="destructive" aria-disabled={busy || undefined} onClick={event => {
          // The confirmation stays visible until the existing versioned request settles.
          event.preventDefault()
          onConfirm()
        }}>{copy.dialog.confirm}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

export function ResearchMemoryPanel({ taskId, projectName, preview = false }: { taskId: string | null; projectName?: string; preview?: boolean }) {
  const { locale } = useAppLocale()
  const copy = getResearchMemoryPanelCopy(locale)
  const scope = copy.scope[taskId ? 'project' : 'personal']
  const { originLabels } = copy.records
  const date = (value: string) => new Date(value).toLocaleDateString(locale, { month: 'long', day: 'numeric' })
  const [params] = useSearchParams()
  const exitParams = new URLSearchParams(params); exitParams.delete('preview')
  const [items, setItems] = useState<ResearchMemory[]>(() => preview ? memoryPreview(taskId) : [])
  const [settings, setSettings] = useState<ResearchMemorySettings | null>(() => preview ? { task_id: taskId, version: 0, use_memory: true, learn_memory: true } : null)
  const [limits, setLimits] = useState<ResearchMemoryLimits | null>(() => preview ? memoryPreviewLimits : null)
  // Settings can advance independently; overview requests use the version read with these records.
  const [overviewVersion, setOverviewVersion] = useState<number | null>(null)
  const [loading, setLoading] = useState(!preview)
  const [error, setError] = useState<MemoryPanelFailure | null>(null)
  const [notice, setNotice] = useState<MemoryPanelNotice | null>(null)
  const [query, setQuery] = useState('')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [summary, setSummary] = useState('')
  const [summaryBusy, setSummaryBusy] = useState(false)
  const [summaryError, setSummaryError] = useState<MemoryPanelFailure | null>(null)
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
      setError({ kind: 'dialog' })
    })
    return () => {
      cancelled = true
      document.removeEventListener('keydown', cancelPendingDialog)
    }
  }, [deleteId, deleteUi])
  useEffect(() => {
    if (preview) return
    const controller = new AbortController()
    setLoading(true); setError(null); setOverviewVersion(null)
    void loadMemories(taskId, controller.signal).then(result => {
      if (!controller.signal.aborted) { setItems(result.items); setSettings(result.settings); setLimits(result.limits); setOverviewVersion(result.settings.version) }
    }).catch(cause => { if (!controller.signal.aborted) setError({ kind: 'request', operation: 'read', cause }) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [taskId, preview, reload])
  useEffect(() => { if (editor) editorRef.current?.focus() }, [editor])
  useEffect(() => {
    const controller = new AbortController()
    overviewRequest.current = controller
    setSummary(''); setSummaryError(null)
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
      if (!controller.signal.aborted) setSummaryError({ kind: 'request', operation: 'overview', cause })
    }).finally(() => { if (!controller.signal.aborted) setSummaryBusy(false) })
    return () => controller.abort()
  }, [taskId, overviewVersion, items, loading, preview])

  async function refreshAfterWrite() {
    // A successful write invalidates the old summary before the next render or refresh response.
    overviewRequest.current?.abort()
    setSummary(''); setSummaryError(null); setSummaryBusy(false)
    setLoading(true); setSettings(null); setOverviewVersion(null)
    try {
      const result = await loadMemories(taskId)
      if (alive.current) { setItems(result.items); setSettings(result.settings); setLimits(result.limits); setOverviewVersion(result.settings.version) }
    } finally { if (alive.current) setLoading(false) }
  }

  function edit(item: ResearchMemory | 'new') { setDeleteId(null); setDetailsOpen(true); setSelectedId(item === 'new' ? null : item.memory_id); setEditor(item); setContent(item === 'new' ? '' : item.content); setError(null); setNotice(null) }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!editor || busy || !limits || !content.trim()) return
    if (new TextEncoder().encode(content.trim()).length > limits.max_content_bytes) { setError({ kind: 'byteLimit', max: limits.max_content_bytes }); return }
    if (editor === 'new' && items.length >= limits.max_entries) { setError({ kind: 'entryLimit', max: limits.max_entries }); return }
    setBusy(true); setError(null)
    let persisted = false
    try {
      const existing = editor === 'new' ? undefined : editor
      const updated: ResearchMemory = preview ? {
        memory_id: existing?.memory_id ?? `preview-${crypto.randomUUID()}`, task_id: taskId, key: existing?.key ?? 'preview.note',
        content: content.trim(), origin: 'manual', version: (existing?.version ?? 0) + 1,
        created_at: existing?.created_at ?? new Date().toISOString(), updated_at: new Date().toISOString(),
        source_conversation_id: null, source_message_id: null, source_quote: null,
      } : await saveMemory(taskId, content.trim(), existing)
      persisted = !preview
      if (!alive.current) return
      if (preview) setHistory(current => ({ ...current, [updated.memory_id]: [updated, ...(current[updated.memory_id] ?? (existing ? [existing] : []))] }))
      else setHistory(current => { const next = { ...current }; delete next[updated.memory_id]; return next })
      setItems(current => [updated, ...current.filter(item => item.memory_id !== updated.memory_id)])
      setEditor(null); setSelectedId(updated.memory_id); setNotice(preview ? 'previewSaved' : 'saved')
      if (!preview) await refreshAfterWrite()
    } catch (cause) { if (alive.current) setError({ kind: 'request', operation: persisted ? 'afterWrite' : 'save', cause }) }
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
    setBusy(true); setError(null)
    let persisted = false
    try {
      if (!preview) {
        await removeMemory(item)
        persisted = true
      }
      if (!alive.current) return
      deleteFocus.current = 'records'
      setItems(current => current.filter(entry => entry.memory_id !== item.memory_id)); setDeleteId(null); setSelectedId(null); setEditor(null)
      setNotice(preview ? 'previewDeleted' : 'deleted')
      if (!preview) await refreshAfterWrite()
    } catch (cause) {
      if (alive.current) {
        deleteFocus.current = 'refresh'
        setError({ kind: 'request', operation: persisted ? 'afterWrite' : 'remove', cause })
        setDeleteId(null)
      }
    } finally {
      deleting.current = false
      if (alive.current) setBusy(false)
    }
  }
  async function toggle(field: 'use_memory' | 'learn_memory') {
    if (!settings || busy) return
    setBusy(true); setError(null)
    try {
      const updated = preview ? { ...settings, [field]: !settings[field], version: settings.version + 1 } : await saveMemorySettings(settings, field, !settings[field])
      if (alive.current) { setSettings(updated); setNotice(preview ? 'previewSettings' : 'settingsSaved') }
    } catch (cause) { if (alive.current) setError({ kind: 'request', operation: 'settings', cause }) }
    finally { if (alive.current) setBusy(false) }
  }
  async function showHistory(item: ResearchMemory) {
    if (historyId === item.memory_id) { setHistoryId(null); return }
    setHistoryId(item.memory_id)
    if (history[item.memory_id]) return
    setHistoryBusy(true); setError(null)
    try {
      const records = preview ? [item] : await loadMemoryHistory(item.memory_id)
      if (alive.current) setHistory(current => ({ ...current, [item.memory_id]: records }))
    } catch (cause) { if (alive.current) setError({ kind: 'request', operation: 'history', cause }) }
    finally { if (alive.current) setHistoryBusy(false) }
  }
  const visible = items.filter(item => (origin === 'all' || item.origin === origin) && `${item.content} ${item.source_quote ?? ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).sort((a, b) => sort === 'recent' ? b.updated_at.localeCompare(a.updated_at) : a.updated_at.localeCompare(b.updated_at))
  const selected = items.find(item => item.memory_id === selectedId)
  const detailOpen = Boolean(selected || editor === 'new')
  const contentBytes = new TextEncoder().encode(content.trim()).length
  const contentTooLong = Boolean(limits && contentBytes > limits.max_content_bytes)
  const atCapacity = Boolean(limits && items.length >= limits.max_entries)

  const editorForm = editor ? <form className="research-memory__editor" onSubmit={event => void submit(event)}>
      <header><strong>{editor === 'new' ? copy.editor.add : copy.editor.edit}</strong><button type="button" aria-label={copy.editor.close} disabled={busy} onClick={() => { setEditor(null); if (editor === 'new') setSelectedId(null) }}><XIcon size={17} /></button></header>
      <label htmlFor="memory-content">{scope.editorPrompt}</label>
      <textarea ref={editorRef} id="memory-content" rows={4} value={content} onChange={event => setContent(event.target.value)} aria-describedby="memory-content-budget" aria-invalid={contentTooLong} placeholder={copy.editor.placeholder} disabled={busy} required />
      <p id="memory-content-budget" className={contentTooLong ? 'research-memory__error' : 'research-memory__notice'}>{copy.editor.byteCount(contentBytes, limits?.max_content_bytes, contentTooLong)}</p>
      <footer><span>{scope.saveTo}</span><button type="button" disabled={busy} onClick={() => setEditor(null)}>{copy.actions.cancel}</button><button className="research-memory__primary" type="submit" disabled={busy || !limits || !content.trim() || contentTooLong || (editor === 'new' && atCapacity)}>{busy ? copy.editor.saving : copy.editor.save}</button></footer>
    </form> : null

  return <div className="research-memory">
    <section className="research-memory__overview" aria-label={copy.overview.region} aria-busy={loading || summaryBusy}>
      <header className="research-memory__heading">
        <div><h2>{scope.heading}</h2><p>{taskId ? projectName ?? scope.name : scope.name}<span>·</span><span>{loading ? copy.overview.loadingCount : copy.overview.count(items.length)}</span>{!loading && limits ? <span>{copy.overview.limit(limits.max_entries)}</span> : null}</p></div>
        <button type="button" aria-expanded={settingsOpen} aria-controls="memory-settings" onClick={() => setSettingsOpen(open => !open)}><SlidersHorizontalIcon size={16} />{copy.settings.title}</button>
      </header>
      {loading || summaryBusy ? <BrandLoading compact message={loading ? copy.overview.loading : copy.overview.waiting} />
        : summary ? <p className="research-memory__summary">{summary}</p>
        : summaryError ? <div className="research-memory__summary-status"><p>{displayMemoryPanelFailure(locale, summaryError)}</p><button type="button" onClick={() => setReload(value => value + 1)}>{copy.overview.retry}</button></div>
        : <p className="research-memory__summary-status">{error ? copy.overview.cannotRead : scope.introduction}</p>}
      <footer className="research-memory__overview-footer">
        <button ref={recordsDisclosure} className="research-memory__disclosure" type="button" aria-expanded={detailsOpen} aria-controls="memory-records" onClick={() => { setDeleteId(null); setDetailsOpen(open => !open) }}><CaretDownIcon size={15} />{detailsOpen ? copy.records.hide : copy.records.show}</button>
        <button type="button" disabled={loading || busy || !settings || !limits || atCapacity} onClick={() => edit('new')}><PlusIcon size={15} />{copy.editor.add}</button>
        {!preview && summary ? <span>{copy.overview.basis}</span> : null}
      </footer>
      {atCapacity && limits ? <p className="research-memory__notice">{copy.overview.atCapacity(limits.max_entries)}</p> : null}
      {taskId ? <p className="research-memory__notice">{copy.overview.alsoPersonal}</p> : null}
      {settings && !settings.use_memory ? <p className="research-memory__notice">{scope.paused}</p> : null}
    </section>
    {preview ? <div className="research-memory__preview"><span>{copy.preview.detail}</span><Link to={`?${exitParams}`}>{copy.preview.leave}</Link><button type="button" onClick={() => { setItems(memoryPreview(taskId)); setHistory({}); setEditor(null); setDeleteId(null); setHistoryId(null); setSelectedId(null); setNotice('previewRestored') }}><ArrowCounterClockwiseIcon size={14} />{copy.preview.restore}</button></div> : null}
    {settingsOpen ? <section className="research-memory__settings" id="memory-settings" aria-label={copy.settings.title}>
      <div><div><strong>{scope.useMemory}</strong><p>{scope.useDescription}</p></div><button type="button" role="switch" aria-label={scope.useMemory} aria-checked={settings?.use_memory ?? false} disabled={!settings || busy} onClick={() => void toggle('use_memory')} /></div>
      <div><div><strong>{copy.settings.learn}</strong><p>{copy.settings.learnDescription}</p></div><button type="button" role="switch" aria-label={copy.settings.learn} aria-checked={settings?.learn_memory ?? false} disabled={!settings || busy} onClick={() => void toggle('learn_memory')} /></div>
    </section> : null}
    {error ? <p className="research-memory__error" role="alert">{displayMemoryPanelFailure(locale, error)} {!preview ? <button ref={refreshRecords} type="button" onClick={() => { setReload(value => value + 1); setEditor(null) }}>{copy.actions.refreshRecords}</button> : null}</p> : null}
    {notice ? <p className="research-memory__notice" role="status">{copy.notices[notice]}</p> : null}
    {detailsOpen ? <section className="research-memory__details" id="memory-records" aria-label={copy.records.region}>
    <p className="research-memory__notice">{copy.records.preserved}</p>
    <ResearchHubToolbar query={query} onQueryChange={setQuery} searchLabel={copy.records.search} placeholder={copy.records.searchPlaceholder}>
      <div className="research-memory__filters">
        <select aria-label={copy.records.originFilter} value={origin} onChange={event => setOrigin(event.target.value)}><option value="all">{copy.records.allOrigins}</option>{Object.entries(originLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <select aria-label={copy.records.sort} value={sort} onChange={event => setSort(event.target.value)}><option value="recent">{copy.records.recent}</option><option value="oldest">{copy.records.oldest}</option></select>
      </div>
    </ResearchHubToolbar>
    <div className={`research-memory__workspace${detailOpen ? ' has-detail' : ''}`}>
      <div className="research-memory__records">
        <table className="research-memory__table" aria-label={scope.table}>
          <thead><tr><th>{copy.records.content}</th><th>{copy.records.origin}</th><th>{copy.records.updated}</th></tr></thead>
          <tbody>{visible.map(item => <tr key={item.memory_id} className={selectedId === item.memory_id ? 'is-selected' : ''}>
            <td><button className="research-memory__open" type="button" aria-label={copy.records.open(item.content)} aria-expanded={selectedId === item.memory_id} disabled={busy || Boolean(editor)} onClick={() => { setSelectedId(item.memory_id); setDeleteId(null); setHistoryId(null); setError(null) }}><span>{item.content}</span><ArrowUpRightIcon size={14} aria-hidden="true" /></button></td>
            <td>{originLabels[item.origin]}</td><td><time dateTime={item.updated_at}>{date(item.updated_at)}</time></td>
          </tr>)}</tbody>
        </table>
        {!loading && !visible.length && !error ? <div className="research-hub__empty"><BrainIcon size={26} /><h2>{query || origin !== 'all' ? copy.records.noMatch : copy.records.empty}</h2><p>{query || origin !== 'all' ? copy.records.noMatchDetail : copy.records.emptyDetail}</p></div> : null}
      </div>
      {detailOpen ? <aside className="research-memory__detail" aria-label={copy.detail.title}>
        {editor ? editorForm : selected ? <>
          <header><h2>{copy.detail.title}</h2><button type="button" aria-label={copy.detail.close} disabled={busy} onClick={() => { setDeleteId(null); setSelectedId(null) }}><XIcon size={17} /></button></header>
          <p className="research-memory__content">{selected.content}</p>
          <div className="research-memory__detail-actions"><button type="button" disabled={busy} onClick={() => edit(selected)}><PencilSimpleIcon size={15} />{copy.detail.edit}</button><button ref={deleteTrigger} type="button" aria-haspopup="dialog" aria-busy={deleteId === selected.memory_id && !deleteUi || undefined} disabled={busy} onClick={() => openDelete(selected)}><TrashIcon size={15} />{copy.detail.delete}</button></div>
          <dl><div><dt>{copy.detail.scope}</dt><dd>{taskId ? projectName ?? scope.detailName : scope.detailName}</dd></div><div><dt>{copy.records.origin}</dt><dd>{originLabels[selected.origin]}</dd></div><div><dt>{copy.detail.created}</dt><dd>{date(selected.created_at)}</dd></div><div><dt>{copy.records.updated}</dt><dd>{date(selected.updated_at)}</dd></div></dl>
          {selected.source_quote ? <section className="research-memory__source"><h3><QuotesIcon size={14} />{copy.detail.source}</h3><blockquote>{selected.source_quote}</blockquote>{selected.source_conversation_id ? <Link to={`/agent?conversation_id=${encodeURIComponent(selected.source_conversation_id)}`}>{copy.detail.sourceLink}</Link> : null}</section> : null}
          <button type="button" className="research-memory__history-trigger" aria-expanded={historyId === selected.memory_id} disabled={historyBusy} onClick={() => void showHistory(selected)}><ClockCounterClockwiseIcon size={15} />{copy.detail.history}<span>{copy.detail.latestVersions(Math.min(selected.version, 50))}</span></button>
          {historyId === selected.memory_id ? <div className="research-memory__history" aria-label={copy.detail.history}>{historyBusy && !history[selected.memory_id] ? <BrandLoading compact message={copy.detail.loadingHistory} /> : history[selected.memory_id]?.slice().sort((a, b) => b.version - a.version).map(revision => <div key={revision.version}><small>{copy.detail.revision(revision.version, date(revision.updated_at), originLabels[revision.origin])}</small><p>{revision.content}</p>{revision.source_quote ? <blockquote>{revision.source_quote}</blockquote> : null}</div>)}</div> : null}
          {deleteId === selected.memory_id && deleteUi ? <MemoryDeleteConfirmation
            ui={deleteUi} copy={copy} preview={preview} busy={busy}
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

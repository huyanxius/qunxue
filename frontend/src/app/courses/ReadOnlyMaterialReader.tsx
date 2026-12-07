import { useAppLocale } from '../../i18n/appLocale'
import { getCourseReaderCopy } from './courseReaderCopy'
import { BrandLoading } from '../../ui/BrandLoading'
import { copyCourseText } from './copyCourseText'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CopyIcon, InfoIcon, ListBulletsIcon, MagnifyingGlassIcon, SidebarSimpleIcon, XIcon } from '@phosphor-icons/react'
import type { SharedSource } from '../../modules/shared-knowledge'
import { DocumentWorkspace, DocumentWorkspaceToolbar, DocumentOutline, DocumentSearch, DocumentSourceView, DocumentSourceSegment, formatMaterialLocator, formatMaterialSize, type ResearchMaterialSegment } from '../../modules/research-materials'
import '../../modules/research-materials/research-materials.css'

const PAGE_SIZE = 24

/** Course reading shares the source layout; knowledge and learning replace the coding tools. */
export function ReadOnlyMaterialReader({ source, selectedSegmentId, onBack, navigation, agentPanel }: {
  source: SharedSource; selectedSegmentId?: string | null; navigation?: ReactNode; onBack: () => void; agentPanel?: ReactNode
}) {
  const { locale } = useAppLocale()
  const copy = getCourseReaderCopy(locale)
  const segments = useMemo<ResearchMaterialSegment[]>(() => source.segments.map((item) => ({ segmentId: item.id, materialId: source.document.id, parseId: item.parseId, ordinal: item.ordinal, kind: item.kind, text: item.text, locator: item.location })), [source.segments, source.document.id])
  const headings = useMemo(() => {
    const pages = new Set<number>()
    return segments.filter((item) => {
      if (item.kind === 'heading') return true
      if (item.locator.page !== null && !pages.has(item.locator.page)) { pages.add(item.locator.page); return true }
      return false
    }).map((segment) => ({ segment, label: segment.locator.headingPath.at(-1) ?? formatMaterialLocator(segment.locator, locale) }))
  }, [segments, locale])
  const [query, setQuery] = useState('')
  const [outlineOpen, setOutlineOpen] = useState(() => headings.length > 0)
  const [searchOpen, setSearchOpen] = useState(false)
  const [selected, setSelected] = useState(selectedSegmentId ?? null)
  const [page, setPage] = useState(() => Math.floor(Math.max(0, segments.findIndex((s) => s.segmentId === selectedSegmentId)) / PAGE_SIZE))
  const [panel, setPanel] = useState<'source' | 'knowledge' | 'agent'>('source')
  const [panelOpen, setPanelOpen] = useState(true)
  const [zoom, setZoom] = useState(100)
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)
  const nodes = useRef(new Map<string, HTMLElement>())
  const scrollRef = useRef<HTMLElement>(null)
  const pendingScroll = useRef<string | null>(selectedSegmentId ?? null)
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return needle ? segments.filter((item) => (
      `${item.text} ${formatMaterialLocator(item.locator)}`.toLocaleLowerCase().includes(needle)
      || formatMaterialLocator(item.locator, 'en-US').toLocaleLowerCase().includes(needle)
    )) : segments
  }, [segments, query])
  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  const activePage = Math.min(page, pageCount - 1)
  const paged = visible.slice(activePage * PAGE_SIZE, (activePage + 1) * PAGE_SIZE)
  const selectedSource = segments.find((item) => item.segmentId === selected)
  function select(segment: ResearchMaterialSegment) {
    setQuery(''); setSelected(segment.segmentId); setCopied(false)
    setPage(Math.floor(segments.findIndex((item) => item.segmentId === segment.segmentId) / PAGE_SIZE))
    pendingScroll.current = segment.segmentId
  }
  useEffect(() => {
    if (!selectedSegmentId) return
    const segment = segments.find((item) => item.segmentId === selectedSegmentId)
    if (segment) { setSelected(segment.segmentId); setPanel('source'); setPanelOpen(true); setQuery(''); setPage(Math.floor(segments.indexOf(segment) / PAGE_SIZE)); pendingScroll.current = segment.segmentId }
  }, [selectedSegmentId, segments])
  useEffect(() => {
    const node = pendingScroll.current ? nodes.current.get(pendingScroll.current) : null
    if (node) { node.scrollIntoView?.({ block: 'center' }); pendingScroll.current = null }
  }, [activePage, selected, query])
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'f') { event.preventDefault(); setSearchOpen((value) => !value) }
      if (event.key === 'Escape') { setSearchOpen(false); setQuery('') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  function changePage(next: number) { setPage(next); scrollRef.current?.scrollTo?.({ top: 0 }) }
  const warnings = source.document.warnings.join(' ')
  return <DocumentWorkspace locale={locale} zoom={zoom} className="is-course-reading">
    <DocumentWorkspaceToolbar>
      {navigation ?? <button className="qx-reader__back" onClick={onBack}>{copy.back}</button>}
      <div className="qx-reader__tools"><div className="qx-reader__tool-group" aria-label={copy.tools}>
        <button type="button" className="qx-icon-button" aria-label={outlineOpen ? copy.hideChapters : copy.showChapters} aria-pressed={outlineOpen} aria-controls="research-materials-outline" onClick={() => setOutlineOpen(!outlineOpen)}><SidebarSimpleIcon size={17} /></button>
        <button type="button" className="qx-icon-button" aria-label={copy.find} title={copy.findShortcut} aria-pressed={searchOpen} onClick={() => setSearchOpen(!searchOpen)}><MagnifyingGlassIcon size={17} /></button>
        <button type="button" className="qx-icon-button" aria-label={panelOpen ? copy.hidePanel : copy.showPanel} aria-pressed={panelOpen} onClick={() => setPanelOpen(!panelOpen)}><InfoIcon size={17} /></button>
      </div></div>
    </DocumentWorkspaceToolbar>
    <div className="qx-reader__coding-toolbar course-reading-tools">
      <span className="course-reading-tools__meta">{formatMaterialSize(source.document.sizeBytes)} · {copy.passages(segments.length)}</span>
      <span className="course-reading-tools__reference">{copy.reference}</span>
      <label className="qx-reader__zoom"><span>{copy.zoom}</span><select aria-label={copy.zoomLabel} value={zoom} onChange={(e) => setZoom(Number(e.target.value))}>{[90, 100, 110, 125].map((value) => <option value={value} key={value}>{value}%</option>)}</select></label>
    </div>
    {searchOpen ? <DocumentSearch locale={locale} query={query} count={visible.length} total={segments.length} onChange={(value) => { setQuery(value); setPage(0) }} /> : null}
    <div className={`qx-reader__body${outlineOpen ? ' is-outline-open' : ''}${panelOpen ? ' has-inspector' : ' is-course-panel-closed'}`}>
      <aside id="research-materials-outline" className="qx-reader__sidebar" aria-label={copy.navigation} aria-hidden={!outlineOpen}>
        <div className="qx-reader__sidebar-tabs"><span><ListBulletsIcon size={14} /> {copy.chapters}</span></div>
        <DocumentOutline locale={locale} headings={headings} selectedId={selected} open={outlineOpen} onSelect={select} />
      </aside>
      <DocumentSourceView locale={locale} scrollRef={scrollRef} railLabel="" empty={!paged.length} query={query} page={activePage} pageCount={pageCount} onPageChange={changePage} note={warnings ? { tone: 'plain', text: warnings } : null}>
        {paged.map((segment) => <DocumentSourceSegment locale={locale} key={segment.segmentId} segment={segment} selected={selected === segment.segmentId} line={segment.locator.lineStart !== null ? String(segment.locator.lineStart) : `¶${segment.locator.paragraph ?? segment.ordinal + 1}`} register={(id, node) => { if (node) nodes.current.set(id, node); else nodes.current.delete(id) }} onSelect={() => { select(segment); setPanel('source') }}>{segment.text}</DocumentSourceSegment>)}
      </DocumentSourceView>
      <aside className="qx-reader__inspector is-integrated" aria-label={copy.studyPanel} hidden={!panelOpen}>
        <div className="qx-reader__panel-tabs" role="tablist" aria-label={copy.studyTools}>
          {([{ id: 'source', title: copy.evidence }, { id: 'knowledge', title: copy.knowledge }, ...(agentPanel ? [{ id: 'agent', title: 'Agent' }] : [])] as const).map(({ id, title }) => <button type="button" key={id} role="tab" id={`course-tab-${id}`} aria-controls={`course-panel-${id}`} aria-selected={panel === id} onClick={() => setPanel(id as typeof panel)}>{title}</button>)}
          <button type="button" className="course-reading-panel-close" aria-label={copy.close} onClick={() => setPanelOpen(false)}><XIcon size={15} /></button>
        </div>
        <div role="tabpanel" id="course-panel-source" aria-labelledby="course-tab-source" className="qx-reader__panel-content" hidden={panel !== 'source'}>
          {selectedSource ? <div className="qx-evidence-inspector"><header className="qx-inspector__head"><div><strong>{copy.evidence}</strong><small>{formatMaterialLocator(selectedSource.locator, locale)}</small></div></header><section className="qx-inspector__quote"><blockquote>{selectedSource.text}</blockquote><button type="button" onClick={() => { setCopyError(false); void copyCourseText(`${source.document.filename}\n${formatMaterialLocator(selectedSource.locator)}\n${selectedSource.text}`).then(() => setCopied(true)).catch(() => setCopyError(true)) }}><CopyIcon size={14} />{copied ? copy.copied : copy.copy}</button>{copyError ? <p role="alert">{copy.copyError}</p> : null}</section><section className="qx-inspector__section"><h3>{copy.sourceFile}</h3><p>{source.document.filename}</p><p>{source.knowledgeBaseName}</p></section></div> : <div className="course-reading-panel-empty"><InfoIcon size={23} /><strong>{copy.selectText}</strong><p>{copy.selectHelp}</p></div>}
        </div>
        <div role="tabpanel" id="course-panel-knowledge" aria-labelledby="course-tab-knowledge" className="qx-reader__panel-content course-reading-knowledge" hidden={panel !== 'knowledge'}>
          {source.document.knowledge ? <><p>{source.document.knowledge.summary}</p>{source.document.knowledge.topics.map((topic) => <article key={topic.title}><button type="button" onClick={() => { const segment = segments.find((item) => item.segmentId === topic.segmentIds[0]); if (segment) select(segment) }}>{topic.title}</button><p>{topic.summary}</p>{topic.segmentIds.length > 1 ? <div>{topic.segmentIds.map((id, index) => <button key={id} type="button" onClick={() => { const segment = segments.find((item) => item.segmentId === id); if (segment) select(segment) }}>{copy.original(index + 1)}</button>)}</div> : null}</article>)}</> : source.document.knowledgeStatus === 'queued' || source.document.knowledgeStatus === 'running' ? <BrandLoading compact message={copy.preparing} /> : <p>{source.document.knowledgeStatus === 'failed' ? copy.failed : copy.notPrepared}</p>}
        </div>
        {agentPanel ? <div role="tabpanel" id="course-panel-agent" aria-labelledby="course-tab-agent" className="qx-reader__panel-content qx-reader__agent-panel" hidden={panel !== 'agent'}>{agentPanel}</div> : null}
      </aside>
    </div>
  </DocumentWorkspace>
}

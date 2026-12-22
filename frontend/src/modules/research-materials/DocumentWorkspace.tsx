import type { MaterialsSharedUi } from '../../ui'
import { BrandLoading } from '../../ui/BrandLoading'
import { CaretRightIcon, MagnifyingGlassIcon, WarningCircleIcon, XIcon } from '@phosphor-icons/react'
import type { ReactNode, Ref, MouseEventHandler } from 'react'
import { getDocumentWorkspaceCopy } from './documentWorkspaceCopy'
import { formatMaterialLocator, type ResearchMaterialSegment } from './researchMaterialsModel'

type DocumentLocale = Parameters<typeof getDocumentWorkspaceCopy>[0]

/** Shared reading surface. Coding and course controllers supply their own tools and evidence panels. */
export function DocumentWorkspace({ children, frameRef, narrow = false, workspace = true, zoom = 100, className = '', locale = 'zh-CN' }: {
  children: ReactNode; frameRef?: Ref<HTMLElement>; narrow?: boolean; workspace?: boolean; zoom?: number; className?: string; locale?: DocumentLocale
}) {
  const copy = getDocumentWorkspaceCopy(locale)
  return <section className={`qx-reader${narrow ? ' is-narrow' : ''}${workspace ? ' is-workspace-chrome' : ''}${className ? ` ${className}` : ''}`} data-zoom={zoom} aria-label={copy.workspace} ref={frameRef}>{children}</section>
}

export function DocumentWorkspaceToolbar({ children, workspace = true }: { children: ReactNode; workspace?: boolean }) {
  return <header className={`qx-reader__bar${workspace ? ' is-workspace-chrome' : ''}`}>{children}</header>
}

export function DocumentSearch({ query, count, total, onChange, input: SearchInput = 'input', locale = 'zh-CN' }: {
  query: string; count: number; total: number; onChange: (value: string) => void; input?: MaterialsSharedUi['Input'] | 'input'; locale?: DocumentLocale
}) {
  const copy = getDocumentWorkspaceCopy(locale)
  return <div className="qx-reader__search" id="research-materials-reader-search">
    <label className="qx-reader__search-field">
      <MagnifyingGlassIcon size={15} aria-hidden="true" />
      <span className="sr-only">{copy.find}</span>
      <SearchInput type="search" role="searchbox" aria-label={copy.find} value={query} placeholder={copy.findPlaceholder} autoFocus onChange={(event) => onChange(event.target.value)} />
      {query ? <button type="button" aria-label={copy.clear} onClick={() => onChange('')}><XIcon size={13} aria-hidden="true" /></button> : null}
    </label>
    <span className="qx-reader__search-count">{query.trim() ? copy.matches(count) : copy.segments(total)}</span>
  </div>
}

export function DocumentOutline({ headings, selectedId, open, onSelect, locale = 'zh-CN' }: {
  headings: readonly { segment: ResearchMaterialSegment; label: string }[]; selectedId: string | null; open: boolean; onSelect: (segment: ResearchMaterialSegment) => void; locale?: DocumentLocale
}) {
  const copy = getDocumentWorkspaceCopy(locale)
  return <nav className="qx-reader__chapter-tree" aria-label={copy.navigation}>
    {headings.length ? headings.map(({ segment, label }) => <button type="button" key={segment.segmentId} className={segment.segmentId === selectedId ? 'is-current' : undefined} title={label} tabIndex={open ? undefined : -1} onClick={() => onSelect(segment)}><span className="qx-tree-caret"><CaretRightIcon size={12} aria-hidden="true" /></span>{label}</button>) : <small>{copy.noChapters}</small>}
  </nav>
}

export function DocumentSourceView({ children, scrollRef, loading = false, note = null, error, empty = false, query = '', page = 0, pageCount = 1, onPageChange, railLabel = '编码条', locale = 'zh-CN' }: {
  children: ReactNode; scrollRef?: Ref<HTMLElement>; loading?: boolean; note?: { tone: 'plain' | 'error'; text: string } | null; error?: ReactNode; empty?: boolean; query?: string; page?: number; pageCount?: number; onPageChange: (page: number) => void; railLabel?: string; locale?: DocumentLocale
}) {
  const copy = getDocumentWorkspaceCopy(locale)
  return <main className="qx-reader__scroll" ref={scrollRef} role="region" aria-label={copy.reader}>
    {loading ? <BrandLoading compact message={copy.reading} /> : null}
    {note ? <p className={`qx-message${note.tone === 'error' ? ' is-error' : ''}`} role={note.tone === 'error' ? 'alert' : undefined}>{note.tone === 'error' ? <WarningCircleIcon size={15} aria-hidden="true" /> : null}{note.text}</p> : null}
    {error}
    <div className="qx-reader__ruler"><span>{railLabel}</span><span>{copy.line}</span><span>{copy.original}</span></div>
    <article className="qx-reader__doc">{children}{empty && !loading ? <p className="qx-reader__no-results">{query.trim() ? copy.noMatch : copy.noSegments}</p> : null}</article>
    {pageCount > 1 ? <footer className="qx-reader__pagination" aria-label={copy.pagination}><button type="button" aria-label={copy.previous} disabled={page === 0} onClick={() => onPageChange(Math.max(0, page - 1))}>{copy.previous}</button><span>{copy.page(page + 1, pageCount)}</span><button type="button" aria-label={copy.next} disabled={page >= pageCount - 1} onClick={() => onPageChange(Math.min(pageCount - 1, page + 1))}>{copy.next}</button></footer> : null}
  </main>
}

export function DocumentSourceSegment({ segment, selected, children, rail, railLabel, line, coded = false, register, onSelect, onPointer, onContextMenu, onTextSelection, locale = 'zh-CN' }: {
  segment: ResearchMaterialSegment; selected: boolean; children: ReactNode; rail?: ReactNode; railLabel?: string; line: string; coded?: boolean; register: (id: string, node: HTMLElement | null) => void; onSelect: () => void; onPointer?: () => void; onContextMenu?: MouseEventHandler<HTMLDivElement>; onTextSelection?: MouseEventHandler<HTMLElement>; locale?: DocumentLocale
}) {
  const copy = getDocumentWorkspaceCopy(locale)
  const heading = segment.kind === 'heading'
  const location = formatMaterialLocator(segment.locator, locale)
  return <div className={`qx-segment${selected ? ' is-selected' : ''}${heading ? ' is-heading' : ''}${coded ? ' is-coded' : ''}`} data-segment-id={segment.segmentId} aria-current={selected ? 'location' : undefined} ref={(node) => register(segment.segmentId, node)} onClick={onPointer ?? onSelect} onContextMenu={onContextMenu}>
    <aside className="qx-segment__rail" aria-label={railLabel}>{rail}</aside>
    <button type="button" className="qx-segment__line" aria-label={copy.locate(location)} title={location} onClick={(event) => { event.stopPropagation(); onSelect() }}>{line}</button>
    <div className="qx-segment__text">{heading ? <h3 onMouseUp={onTextSelection}>{children}</h3> : <p onMouseUp={onTextSelection}>{children}</p>}<span className="qx-segment__source-label">{location}</span></div>
  </div>
}

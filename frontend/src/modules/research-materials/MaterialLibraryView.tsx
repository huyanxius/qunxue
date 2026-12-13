import {
  ArrowClockwiseIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  FilePlusIcon,
  IdentificationCardIcon,
  MagnifyingGlassIcon,
  TrashIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import type { ChangeEvent, RefObject } from 'react'

import { useAppLocale, type AppLocale } from '../../i18n/appLocale'
import { BrandLoading } from '../../ui/BrandLoading'
import { getMaterialWorkspaceCopy, type MaterialWorkspaceCopy } from './materialWorkspaceCopy'
import {
  formatMaterialSize,
  materialMediaLabel,
  RESEARCH_MATERIAL_ACCEPT,
  type ResearchMaterial,
  type ResearchMaterialKind,
  type ResearchMaterialSearchHit,
} from './researchMaterialsModel'
import './material-workspace-layout.css'

const MATERIAL_KINDS: readonly ResearchMaterialKind[] = [
  'paper',
  'interview_transcript',
  'observation_record',
  'field_note',
  'other',
]

type LibraryCopy = MaterialWorkspaceCopy['library']

function formatUpdatedAt(value: string, locale: AppLocale) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' }).format(date)
}

function searchLocator(hit: ResearchMaterialSearchHit, copy: LibraryCopy): string {
  if (hit.locator.page !== null) return copy.page(hit.locator.page)
  if (hit.locator.paragraph !== null) return copy.paragraph(hit.locator.paragraph)
  if (hit.locator.lineStart !== null) return copy.line(hit.locator.lineStart)
  return copy.source
}

/**
 * 状态列写的是「这份材料现在能干什么」，不是它的内部状态名。
 *
 * ready 不写「已就绪」而写片段数：每行都挂一个「已就绪」等于每行都没说话，而片段数直接
 * 回答了研究者真正要判断的事——这份材料能不能拿来引用、够不够细。processing 和 failed
 * 才是需要占用注意力的状态，只有它们配图标。
 */
function statusSummary(material: ResearchMaterial, copy: LibraryCopy['status']) {
  if (material.unavailableReason === 'ocr_required') {
    return { tone: 'failed' as const, icon: <WarningCircleIcon size={14} aria-hidden="true" />, text: copy.ocr }
  }
  if (material.unavailableReason === 'transcription_unavailable') {
    return { tone: 'failed' as const, icon: <WarningCircleIcon size={14} aria-hidden="true" />, text: copy.noTranscription }
  }
  if (material.unavailableReason === 'transcription_required') {
    return { tone: 'pending' as const, icon: null, text: copy.transcription }
  }
  if (material.ingestionStatus === 'queued') {
    return { tone: 'pending' as const, icon: null, text: copy.queued }
  }
  if (material.ingestionStatus === 'processing' || material.status === 'processing') {
    return { tone: 'processing' as const, icon: <CircleNotchIcon className="is-spinning" size={14} aria-hidden="true" />, text: copy.processing }
  }
  if (material.ingestionStatus === 'failed' || material.status === 'failed') {
    return { tone: 'failed' as const, icon: <WarningCircleIcon size={14} aria-hidden="true" />, text: copy.failed }
  }
  if (material.status === 'ready') {
    return material.segmentCount
      ? { tone: 'ready' as const, icon: null, text: copy.segments(material.segmentCount) }
      : { tone: 'ready' as const, icon: <CheckCircleIcon size={14} aria-hidden="true" />, text: copy.ready }
  }
  return { tone: 'pending' as const, icon: null, text: copy.queued }
}

type MaterialLibraryViewProps = {
  readonly materials: readonly ResearchMaterial[]
  readonly loading: boolean
  readonly error: string | null
  readonly loadFailed: boolean
  readonly onRetryLoad: () => void
  readonly notice: string | null
  readonly uploading: boolean
  readonly busyMaterialId: string | null
  readonly kind: ResearchMaterialKind
  readonly fileInputRef: RefObject<HTMLInputElement | null>
  readonly onKindChange: (kind: ResearchMaterialKind) => void
  readonly onFileChange: (event: ChangeEvent<HTMLInputElement>) => void
  readonly onOpenMaterial: (material: ResearchMaterial) => void
  readonly onOpenArchive: (material: ResearchMaterial) => void
  readonly onRetry: (material: ResearchMaterial) => void
  readonly onDelete: (material: ResearchMaterial) => void
  readonly searchQuery: string
  readonly searchResults: readonly ResearchMaterialSearchHit[]
  readonly searchLoading: boolean
  readonly searchError: string | null
  readonly onSearchQueryChange: (query: string) => void
  readonly onOpenSearchResult: (hit: ResearchMaterialSearchHit) => void
  readonly browseStatus?: 'next' | 'end'
  readonly loadingMore?: boolean
  readonly pageError?: string | null
  readonly onLoadMore?: () => void
}

/**
 * 材料库：这个研究里有哪些材料，我要打开哪一份、再加一份。
 *
 * 顺序上材料列表紧跟标题，上传收在列表末尾。上传是低频动作，把它摆在列表之前会让页面的
 * 第一屏回答不了「我有什么」这个唯一的问题。只有一份材料都没有时，上传才升级成页面主体。
 */
export function MaterialLibraryView({
  materials,
  loading,
  error,
  loadFailed,
  onRetryLoad,
  notice,
  uploading,
  busyMaterialId,
  kind,
  fileInputRef,
  onKindChange,
  onFileChange,
  onOpenMaterial,
  onOpenArchive,
  onRetry,
  onDelete,
  searchQuery,
  searchResults,
  searchLoading,
  searchError,
  onSearchQueryChange,
  onOpenSearchResult,
  browseStatus,
  loadingMore = false,
  pageError,
  onLoadMore,
}: MaterialLibraryViewProps) {
  const { locale } = useAppLocale()
  const { library: copy } = getMaterialWorkspaceCopy(locale)
  const readyCount = materials.filter((material) => material.status === 'ready').length
  const empty = !loading && !materials.length
  const hasSearchQuery = Boolean(searchQuery.trim())

  const fileField = (
    <input
      ref={fileInputRef}
      className="qx-library__file-input"
      type="file"
      accept={RESEARCH_MATERIAL_ACCEPT}
      aria-label={copy.chooseFile}
      onChange={onFileChange}
    />
  )

  const kindField = (
    <label className="qx-library__kind">
      <span>{copy.kind}</span>
      <select
        id="research-material-kind"
        value={kind}
        aria-label={copy.kindField}
        onChange={(event) => onKindChange(event.target.value as ResearchMaterialKind)}
      >
        {MATERIAL_KINDS.map((item) => <option key={item} value={item}>{copy.kindLabel(item)}</option>)}
      </select>
    </label>
  )

  const pickButton = (
    <button type="button" className="qx-button qx-button--primary" disabled={uploading} onClick={() => fileInputRef.current?.click()}>
      {uploading ? <CircleNotchIcon className="is-spinning" size={16} aria-hidden="true" /> : <FilePlusIcon size={16} aria-hidden="true" />}
      {uploading ? copy.sending : copy.choose}
    </button>
  )

  return (
    <section className="qx-library" aria-label={copy.region}>
      <header className="qx-library__head">
        <span className="qx-eyebrow">{copy.project}</span>
        <h2 id="research-materials-heading">{copy.title}</h2>
        <p className="qx-library__summary">
          {materials.length
            ? copy.summary(materials.length, readyCount, Boolean(browseStatus))
            : copy.introduction}
        </p>
      </header>

      {error ? <p className="qx-message is-error" role="alert"><WarningCircleIcon size={15} aria-hidden="true" />{error}</p> : null}
      {notice ? <p className="qx-message is-success" role="status"><CheckCircleIcon size={15} aria-hidden="true" />{notice}</p> : null}
      {loading ? <BrandLoading compact message={copy.loading} /> : null}
      {uploading ? <BrandLoading compact message={copy.uploading} /> : null}

      {!empty && !loading ? (
        <div className="qx-library__search-area">
          <label className="qx-library__search">
            <MagnifyingGlassIcon size={17} aria-hidden="true" />
            <span className="sr-only">{copy.search}</span>
            <input
              type="search"
              aria-label={copy.search}
              value={searchQuery}
              placeholder={copy.searchPlaceholder}
              onChange={(event) => onSearchQueryChange(event.target.value)}
            />
            {searchLoading ? <BrandLoading compact message={copy.searching} /> : null}
          </label>
          {searchError ? <p className="qx-library__search-note is-error" role="alert">{searchError}</p> : null}
          {hasSearchQuery && !searchLoading && !searchError ? (
            <div className="qx-library__search-results" aria-label={copy.results}>
              <p>{copy.matches(searchResults.length)}</p>
              {searchResults.map((hit) => {
                const location = searchLocator(hit, copy)
                return (
                  <button
                    type="button"
                    key={`${hit.materialId}:${hit.parseId}:${hit.segmentId}`}
                    aria-label={copy.openHit(hit.title, location)}
                    onClick={() => onOpenSearchResult(hit)}
                  >
                    <span><strong>{hit.title}</strong><small>{copy.kindLabel(hit.materialKind)} · {location}</small></span>
                    <q>{hit.excerpt}</q>
                  </button>
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {empty ? (
        <div className="qx-library__empty">
          <FilePlusIcon size={26} aria-hidden="true" />
          <strong>{loadFailed ? copy.failed : copy.empty}</strong>
          <p>{loadFailed ? copy.failedHelp : copy.emptyHelp}</p>
          <div className="qx-library__empty-actions">
            {loadFailed ? <button type="button" className="qx-button" onClick={onRetryLoad}>{copy.retry}</button> : null}
            {kindField}
            {pickButton}
          </div>
          <small>{copy.formats}</small>
          {fileField}
        </div>
      ) : (
        <>
          {!hasSearchQuery && <ul className="qx-library__list">
            {materials.map((material) => {
              const status = statusSummary(material, copy.status)
              const updated = formatUpdatedAt(material.updatedAt, locale)
              const busy = busyMaterialId === material.materialId
              return (
                <li className="qx-library__row" key={material.materialId} data-status={material.status}>
                  <button
                    type="button"
                    className="qx-library__open"
                    aria-label={copy.open(material.filename)}
                    onClick={() => onOpenMaterial(material)}
                  >
                    <span className="qx-library__mark" aria-hidden="true">{materialMediaLabel(material.mediaType, material.filename)}</span>
                    <span className="qx-library__identity">
                      <strong>{material.filename}</strong>
                      <small>
                        {material.materialKind ? copy.kindLabel(material.materialKind) : copy.title}
                        {' · '}{formatMaterialSize(material.sizeBytes)}
                        {updated ? ` · ${updated}` : ''}
                      </small>
                    </span>
                    <span className={`qx-library__status is-${status.tone}`}>{status.icon}{status.text}</span>
                  </button>
                  <div className="qx-library__row-actions">
                    <button type="button" aria-label={copy.action(copy.archive, material.filename)} title={copy.archive} onClick={() => onOpenArchive(material)}>
                      <IdentificationCardIcon size={15} aria-hidden="true" />
                    </button>
                    {material.status === 'failed' ? (
                      <button type="button" aria-label={copy.action(copy.reparse, material.filename)} title={copy.reparse} disabled={busy} onClick={() => onRetry(material)}>
                        {busy ? <CircleNotchIcon className="is-spinning" size={15} aria-hidden="true" /> : <ArrowClockwiseIcon size={15} aria-hidden="true" />}
                      </button>
                    ) : null}
                    <button type="button" aria-label={copy.action(copy.remove, material.filename)} title={copy.remove} disabled={busy} onClick={() => onDelete(material)}>
                      <TrashIcon size={15} aria-hidden="true" />
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>}

          {browseStatus && !loading && !hasSearchQuery ? (
            <div className="qx-library__page-controls">
              {browseStatus === 'next' ? (
                <button type="button" className="qx-button" disabled={loadingMore || uploading || Boolean(busyMaterialId)} onClick={onLoadMore}>
                  {loadingMore ? copy.loadingMore : copy.loadMore}
                </button>
              ) : <p role="status">{copy.end}</p>}
              {pageError ? <p role="alert">{pageError}</p> : null}
            </div>
          ) : null}

          <div className="qx-library__add">
            <div className="qx-library__add-copy">
              <strong>{copy.add}</strong>
              <small>{copy.formats}</small>
            </div>
            <div className="qx-library__add-actions">
              {kindField}
              {pickButton}
            </div>
            {fileField}
          </div>
        </>
      )}
    </section>
  )
}

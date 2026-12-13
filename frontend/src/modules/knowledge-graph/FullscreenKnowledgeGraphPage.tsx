import { useEffect, useState, type FormEvent } from 'react'
import { MagnifyingGlassIcon } from '@phosphor-icons/react'

import { useAppLocale } from '../../i18n/appLocale'
import { BrandLoading } from '../../ui/BrandLoading'
import './FullscreenKnowledgeGraph.css'
import { ObsidianKnowledgeGraph } from './LazyGraphRenderers'
import { graphFailure, graphWorkbenchCopy } from './graphWorkbenchCopy'
import { readCurrentKnowledgeGraphRelease } from './knowledgeGraphApi'
import type { KnowledgeGraphEdge } from './types'
import { useGraphNeighborhood } from './useGraphNeighborhood'
import { useGraphSearch } from './useGraphSearch'

export interface FullscreenKnowledgeGraphState {
  readonly releaseId?: string
  readonly query?: string
  readonly centerId?: string
  readonly pendingEnabled?: boolean
}

interface FullscreenKnowledgeGraphPageProps {
  readonly state: FullscreenKnowledgeGraphState
  readonly onStateChange: (changes: Partial<FullscreenKnowledgeGraphState>) => void
  readonly entryHref: (knowledgeId: string) => string
}

export function FullscreenKnowledgeGraphPage({
  state,
  onStateChange,
  entryHref,
}: FullscreenKnowledgeGraphPageProps) {
  const activeReleaseId = state.releaseId ?? ''
  const centerId = state.centerId?.trim() ?? ''
  const query = state.query?.trim() ?? ''
  const pendingEnabled = state.pendingEnabled ?? false
  const copy = graphWorkbenchCopy(useAppLocale().locale)
  const [releaseError, setReleaseError] = useState<unknown>()
  const search = useGraphSearch(activeReleaseId, query)
  const { entries: searchResults, cursor: searchCursor, searching, input: queryInput } = search
  const network = useGraphNeighborhood(activeReleaseId, centerId, pendingEnabled, search.captureResults)
  const {
    projection, focus, selectedEdge, loadingCenter, directoryCursor, structureCursors, relationCursor,
    relationTotal, candidateCursor, candidateTotal, expandDirectory, loadMoreStructure, loadMoreRelations,
    loadMoreCandidates,
  } = network
  const failure = search.error ?? network.error ?? (!activeReleaseId ? releaseError : undefined)
  const error = graphFailure(copy, failure)

  useEffect(() => {
    if (state.releaseId) return
    let cancelled = false
    setReleaseError(undefined)
    void readCurrentKnowledgeGraphRelease()
      .then((nextReleaseId) => {
        if (!cancelled) onStateChange({ releaseId: nextReleaseId })
      })
      .catch((nextError) => {
        if (!cancelled) setReleaseError(nextError)
      })
    return () => {
      cancelled = true
    }
  }, [onStateChange, state.releaseId])

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextQuery = queryInput.trim()
    if (!nextQuery) {
      onStateChange({ query: undefined })
      return
    }
    if (nextQuery === query) search.run()
    else onStateChange({ query: nextQuery })
  }

  function selectCenter(knowledgeId: string) {
    onStateChange({ centerId: knowledgeId })
  }

  const reviewedCount = projection.edges.filter((edge) => edge.layer === 'reviewed').length
  const pendingCount = projection.edges.filter((edge) => edge.layer === 'candidate').length

  return (
    <section className="knowledge-graph-page" aria-label={copy.workbench}>
      <div className="knowledge-graph-page__canvas">
        <ObsidianKnowledgeGraph
          projection={projection}
          focusNodeId={focus?.knowledgeId}
          onExpandNode={expandDirectory}
          onSelectKnowledge={selectCenter}
          onSelectEdge={network.selectEdge}
        />
      </div>

      <aside className="knowledge-graph-page__sidebar" aria-label={copy.sidebar}>
        <h1 className="knowledge-graph-page__title">{copy.title}</h1>
        <form className="knowledge-graph-page__search" onSubmit={submitSearch}>
          <label className="knowledge-graph-page__visually-hidden" htmlFor="graph-entry-search">
            {copy.searchLabel}
          </label>
          <div>
            <MagnifyingGlassIcon size={15} aria-hidden="true" />
            <input
              id="graph-entry-search"
              type="search"
              value={queryInput}
              onChange={(event) => search.setInput(event.target.value)}
              placeholder={copy.placeholder}
            />
            <button
              type="submit"
              aria-label={copy.search}
              disabled={!queryInput.trim() || searching}
            >
              →
            </button>
          </div>
        </form>
        {search.open && searchResults.length > 0 ? (
          <section className="knowledge-graph-page__results" aria-label={copy.results}>
            <ul>
              {searchResults.map((entry) => (
                <li key={entry.knowledgeId}>
                  <button type="button" onClick={() => selectCenter(entry.knowledgeId)}>
                    <strong>{entry.title}</strong>
                    <span>{entry.directoryPath.map((node) => node.title).join(' / ')}</span>
                  </button>
                </li>
              ))}
            </ul>
            {searchCursor ? (
              <button type="button" onClick={() => search.run(searchCursor)}>
                {copy.moreResults}
              </button>
            ) : null}
          </section>
        ) : search.open && !searching
          ? <p>{copy.noResults}</p>
          : null}

        {error ? <p className="knowledge-graph-page__error" role="alert">{error}</p> : null}
        {!activeReleaseId && !error ? <BrandLoading compact message={copy.loadingRelease} /> : null}
        {searching ? <BrandLoading compact message={copy.searching} /> : null}
        {loadingCenter ? <BrandLoading compact message={copy.loadingGraph} /> : null}

        {focus ? (
          <section className="knowledge-graph-page__focus" aria-label={copy.center}>
            <p>{copy.center}</p>
            <h2>{focus.title}</h2>
            <p>{focus.directoryPath.map((node) => node.title).join(' / ')}</p>
            <small>{focus.knowledgeId}</small>
            <a href={entryHref(focus.knowledgeId)}>
              {copy.openEntry}
            </a>
          </section>
        ) : null}

        <section className="knowledge-graph-page__legend" aria-label={copy.layers}>
          <header>
            <h2>{copy.relations}</h2>
            <span>{projection.edges.length}</span>
          </header>
          <p><i className="legend-line legend-line--structure" />{copy.structure}</p>
          <p><i className="legend-line legend-line--reviewed" />{copy.reviewed} <span>{reviewedCount}</span></p>
          <p><i className="legend-line legend-line--pending" />{copy.candidate} <span>{pendingCount}</span></p>
          <button
            type="button"
            disabled={!focus}
            aria-pressed={pendingEnabled}
            onClick={() => onStateChange({
              pendingEnabled: pendingEnabled ? undefined : true,
            })}
          >
            {pendingEnabled ? copy.hide : copy.show}
          </button>
          {pendingEnabled ? <p className="knowledge-graph-page__pending-note">{copy.note}</p> : null}
        </section>

        {focus || directoryCursor ? (
          <section className="knowledge-graph-page__pagination" aria-label={copy.pages}>
            {directoryCursor ? (
              <button
                type="button"
                onClick={() => expandDirectory(directoryCursor.nodeId, directoryCursor.cursor)}
              >
                {copy.moreDirectory}
              </button>
            ) : null}
            {structureCursors?.children ? (
              <button type="button" onClick={() => loadMoreStructure('children')}>
                {copy.moreChildren}
              </button>
            ) : null}
            {structureCursors?.siblings ? (
              <button type="button" onClick={() => loadMoreStructure('siblings')}>
                {copy.moreSiblings}
              </button>
            ) : null}
            {relationCursor ? (
              <button type="button" onClick={() => loadMoreRelations()}>
                {copy.moreRelations}
              </button>
            ) : relationTotal === 0 ? <p>{copy.noRelations}</p> : null}
            {pendingEnabled && candidateCursor ? (
              <button type="button" onClick={() => loadMoreCandidates()}>
                {copy.moreCandidates}
              </button>
            ) : null}
            {pendingEnabled && candidateTotal === 0 ? <p>{copy.noCandidates}</p> : null}
          </section>
        ) : null}

        {selectedEdge ? <EdgeEvidence edge={selectedEdge} /> : null}
      </aside>
    </section>
  )
}

function EdgeEvidence({ edge }: { edge: KnowledgeGraphEdge }) {
  const copy = graphWorkbenchCopy(useAppLocale().locale)
  if (edge.layer === 'structure') {
    return (
      <section className="knowledge-graph-page__evidence" aria-label={copy.structureLabel}>
        <p>{copy.structureBadge}</p>
        <h2>{copy.structureHeading}</h2>
        <p>{copy.structureNote}</p>
        <small>{edge.relationType}</small>
      </section>
    )
  }
  if (edge.layer === 'candidate') {
    return (
      <section className="knowledge-graph-page__evidence" aria-label={copy.candidateLabel}>
        <p>{copy.candidateBadge}</p>
        <h2>{edge.relationType}</h2>
        <blockquote>{edge.evidenceExcerpt}</blockquote>
        <dl>
          <dt>{copy.locator}</dt><dd>{edge.evidenceLocator}</dd>
          <dt>{copy.trigger}</dt><dd>{edge.triggerReason}</dd>
          <dt>{copy.score}</dt>
          <dd>{edge.score === 1
            ? copy.deterministic
            : (edge.score ?? copy.missing)}</dd>
        </dl>
      </section>
    )
  }
  return (
    <section className="knowledge-graph-page__evidence" aria-label={copy.relationLabel}>
      <p>{copy.relationBadge}</p>
      <h2>{edge.relationType}</h2>
      <p>{edge.description}</p>
      <small>{edge.evidenceSourceIds?.join('、') || copy.noSources}</small>
    </section>
  )
}

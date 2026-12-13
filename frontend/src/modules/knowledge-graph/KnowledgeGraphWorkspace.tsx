import { useAppLocale } from '../../i18n/appLocale'
import { BrandLoading } from '../../ui/BrandLoading'
import { KnowledgeGraph } from './LazyGraphRenderers'
import { graphFailure, graphWorkbenchCopy } from './graphWorkbenchCopy'
import type { KnowledgeGraphFocusEntry } from './types'
import { useEmbeddedGraph } from './useEmbeddedGraph'

interface KnowledgeGraphWorkspaceProps {
  readonly releaseId: string
  readonly focusEntry?: KnowledgeGraphFocusEntry
  readonly onSelectKnowledge: (knowledgeId: string) => void
}

export function KnowledgeGraphWorkspace({
  releaseId,
  focusEntry,
  onSelectKnowledge,
}: KnowledgeGraphWorkspaceProps) {
  const copy = graphWorkbenchCopy(useAppLocale().locale)
  const labels = copy.embedded
  const {
    projection, relationTotal, candidateTotal, loadingFocus, loadingCandidates, loadingNodeId,
    toggleCandidates, expandNode, selectedEdge, selectEdge, missingTitle, error: failure,
  } = useEmbeddedGraph(releaseId, focusEntry)
  const candidateEnabled = candidateTotal !== undefined
  const error = missingTitle !== undefined ? labels.missing(missingTitle) : graphFailure(copy, failure)

  return (
    <section className="knowledge-graph-workspace" aria-label={labels.label}>
      <div className="knowledge-graph-workspace__toolbar">
        <div>
          <strong>{labels.structure}</strong>
          <span>{labels.structureHint}</span>
        </div>
        <button
          type="button"
          disabled={!focusEntry}
          aria-pressed={candidateEnabled}
          aria-busy={loadingCandidates}
          onClick={toggleCandidates}
        >
          {candidateEnabled ? labels.hide : labels.show}
        </button>
      </div>

      {focusEntry ? <p>{labels.current(focusEntry.title)}</p> : (
        <p>{labels.locate}</p>
      )}
      {loadingFocus ? <BrandLoading compact message={labels.restoring} /> : null}
      {loadingNodeId ? <BrandLoading compact message={labels.expanding(loadingNodeId)} /> : null}
      {error ? <p className="knowledge-graph-workspace__error" role="alert">{error}</p> : null}
      {focusEntry && relationTotal === 0 ? (
        <p>{labels.noRelations}</p>
      ) : null}
      {candidateEnabled ? (
        <p className="knowledge-graph-workspace__pending-note">
          {labels.count(candidateTotal)}
        </p>
      ) : null}

      <KnowledgeGraph
        projection={projection}
        focusNodeId={focusEntry?.knowledgeId}
        onExpandNode={expandNode}
        onSelectEdge={selectEdge}
        onSelectKnowledge={onSelectKnowledge}
      />

      {selectedEdge?.layer === 'candidate' ? (
        <aside className="knowledge-graph-workspace__edge-panel" aria-label={labels.candidateDetails}>
          <p>{labels.candidateBadge}</p>
          <h3>{selectedEdge.relationType} · {selectedEdge.direction}</h3>
          <p>
            {selectedEdge.sourceTitle ?? selectedEdge.source}（{selectedEdge.source}）
            {' → '}
            {selectedEdge.targetTitle ?? selectedEdge.target}（{selectedEdge.target}）
          </p>
          <blockquote>{selectedEdge.evidenceExcerpt}</blockquote>
          <dl>
            <dt>{copy.locator}</dt><dd>{selectedEdge.evidenceLocator}</dd>
            <dt>{labels.producer}</dt><dd>{selectedEdge.producer} · {selectedEdge.producerConfigVersion}</dd>
            <dt>{copy.trigger}</dt><dd>{selectedEdge.triggerReason}</dd>
            <dt>{copy.score}</dt>
            <dd>{selectedEdge.score === 1
              ? copy.deterministic
              : (selectedEdge.score ?? copy.missing)}</dd>
          </dl>
        </aside>
      ) : null}

      {selectedEdge?.layer === 'reviewed' ? (
        <aside className="knowledge-graph-workspace__edge-panel" aria-label={labels.reviewedDetails}>
          <p>{labels.reviewedBadge}</p>
          <h3>{selectedEdge.relationType} · {selectedEdge.direction}</h3>
          <p>{selectedEdge.description}</p>
          <dl>
            <dt>{labels.sourceIds}</dt><dd>{selectedEdge.evidenceSourceIds?.join('、') || copy.missing}</dd>
            <dt>{labels.version}</dt><dd>{selectedEdge.contentVersion}</dd>
          </dl>
        </aside>
      ) : null}
    </section>
  )
}

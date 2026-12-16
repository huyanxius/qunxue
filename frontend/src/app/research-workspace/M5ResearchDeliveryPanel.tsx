import type { M5ExportFormat } from '../../api/m5ResearchDelivery'
import type { M5VisibleDeliveryState } from './useM5DeliveryReads'
import { useAppLocale } from '../../i18n/appLocale'
import { M5CompletionGate } from './M5CompletionGate'
import { M5ExportPanel } from './M5ExportPanel'
import { type M5GenerationAttempt, M5GenerationState } from './M5GenerationState'
import { type M5Proposal, M5ProposalReview } from './M5ProposalReview'
import { M5ResearchAnalysisBasis } from './M5ResearchAnalysisBasis'
import { M5VersionHistory } from './M5VersionHistory'
import { getM5ProposalReviewCopy } from './m5ProposalReviewCopy'
import { getM5VersionHistoryCopy } from './m5VersionHistoryCopy'

import './m5-research-delivery.css'

type SaveState = 'saved' | 'saving' | 'unsaved'

type Props = {
  state: M5VisibleDeliveryState
  theoryPlanLabel: string
  saveState: SaveState
  verification?: 'checking' | 'failed' | 'outdated' | null
  historyPending?: 'loading' | 'unavailable' | null
  exportScope?: object | null
  createIdempotencyKey: () => string
  onGenerate: (attempt: M5GenerationAttempt) => Promise<void>
  onAcceptProposal: (proposalId: string) => Promise<void>
  onRejectProposal: (proposalId: string, reason: string) => Promise<void>
  onRestoreVersion: (version: number) => Promise<void>
  onConfirm: () => Promise<void>
  onRetryVerification?: () => void
  onRetryHistory?: () => void
  onExport: (format: M5ExportFormat) => Promise<void>
}

function proposalPresentation(
  proposal: M5VisibleDeliveryState['proposals'][number],
  state: M5VisibleDeliveryState,
  copy: ReturnType<typeof getM5ProposalReviewCopy>,
): M5Proposal {
  const target = proposal.proposedSections[0] ?? null
  const before = proposal.kind === 'revise_section' && target
    ? state.document?.sections.find((section) => section.sectionId === target.sectionId)?.content ?? null
    : null
  const after = proposal.proposedSections
    .map((section) => `${section.title}\n${section.content}`)
    .join('\n\n')
  return {
    proposalId: proposal.proposalId,
    status: proposal.status,
    kind: proposal.kind,
    targetLabel: proposal.kind === 'create'
      ? copy.createTitle(proposal.proposedSections.length)
      : target?.title ?? proposal.title,
    before,
    after,
    rationale: proposal.rationale,
    decisionReason: proposal.decisionReason,
    provenance: {
      releaseLabel: copy.release(proposal.knowledgeReleaseId),
      modelLabel: proposal.modelProvider && proposal.modelName
        ? `${proposal.modelProvider} · ${proposal.modelName}`
        : copy.unrecordedModel,
      agentRunLabel: copy.runId(proposal.agentRunId),
    },
  }
}

export function M5ResearchDeliveryPanel({
  state,
  theoryPlanLabel,
  saveState,
  verification,
  historyPending,
  exportScope,
  createIdempotencyKey,
  onGenerate,
  onAcceptProposal,
  onRejectProposal,
  onRestoreVersion,
  onConfirm,
  onRetryVerification,
  onRetryHistory,
  onExport,
}: Props) {
  const { locale } = useAppLocale()
  const { actor, loading, unavailable, reload } = getM5VersionHistoryCopy(locale)
  const proposalCopy = getM5ProposalReviewCopy(locale)
  const pendingProposal = state.proposals.some((proposal) => proposal.status === 'pending')
  const versions = state.versions.map((version) => ({
    version: version.version,
    createdAt: version.createdAt,
    actorLabel: version.actor === 'user' ? actor.you : actor.agent,
    summary: version.changeSummary,
    status: version.status,
    restoredFromVersion: version.restoredFromVersion,
  }))

  return (
    <aside className="m5-delivery-stack" data-document-controls="delivery" aria-label="M5 研究交付审阅">
      {!state.document && !pendingProposal && (
        <M5GenerationState
          theoryPlanLabel={theoryPlanLabel}
          createIdempotencyKey={createIdempotencyKey}
          onGenerate={onGenerate}
        />
      )}

      {state.proposals.map((proposal) => (
        <M5ProposalReview
          key={proposal.proposalId}
          proposal={proposalPresentation(proposal, state, proposalCopy)}
          allowAccept={proposal.kind === 'create' ? state.document === null
            : proposal.baseDocumentVersion === state.document?.version}
          onAccept={onAcceptProposal}
          onReject={onRejectProposal}
        />
      ))}

      {state.document && (
        <>
          <M5ResearchAnalysisBasis basis={state.document.analysisBasis} />
          <M5VersionHistory
            currentVersion={state.document.version}
            versions={versions}
            restoreDisabled={Boolean(verification) || saveState !== 'saved'}
            onRestore={onRestoreVersion}
          />
          {historyPending === 'loading' && <p role="status">{loading}</p>}
          {historyPending === 'unavailable' && <div>
            <p role="status">{unavailable}</p>
            {onRetryHistory && <button type="button" data-document-action="secondary" onClick={onRetryHistory}>{reload}</button>}
          </div>}
          <M5CompletionGate
            gate={{
              ready: state.completion.ready,
              checks: state.completion.checks,
              blockers: state.completion.blockers,
            }}
            version={state.completion.version}
            completed={state.completion.completed}
            saveState={saveState}
            verification={verification}
            onRetryVerification={onRetryVerification}
            onConfirm={onConfirm}
          />
          <M5ExportPanel
            confirmed={state.completion.completed}
            gateReady={state.completion.ready && (exportScope === undefined || exportScope !== null)}
            saveState={saveState}
            feedbackScope={exportScope}
            onExport={onExport}
          />
        </>
      )}
    </aside>
  )
}

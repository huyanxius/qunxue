import { useLayoutEffect, useMemo, useRef } from 'react'

import {
  acceptM5Proposal,
  confirmM5ResearchDocument,
  exportM5ResearchDocument,
  rejectM5Proposal,
  restoreM5ResearchDocument,
  serializeM5ResearchExport,
  type M5ExportFormat,
  type M5InitialHistoryReader,
  type M5ResearchDocument,
} from '../../api/m5ResearchDelivery'
import { useAppLocale } from '../../i18n/appLocale'
import { streamAgentTurn, type AgentEvent } from '../../modules/research-agent'
import { usePrivateQueryKey } from '../../query/privateQueryKey'
import { BrandLoading } from '../../ui/BrandLoading'
import type { M5GenerationAttempt } from './M5GenerationState'
import { M5ResearchDeliveryPanel } from './M5ResearchDeliveryPanel'
import { getM5DeliveryReadCopy } from './m5DeliveryReadCopy'
import { withDocumentConfirmationOwner } from './researchDocumentConfirmationOwner'
import { useResearchDocumentReadOwner } from './researchDocumentReadOwner'
import { useM5DeliveryReads, type M5DeliveryScope, type M5KnownHistory, type M5RevisionReceipt } from './useM5DeliveryReads'

type Props = {
  scope: M5DeliveryScope
  displayed: Pick<M5ResearchDocument, 'revisionId' | 'version'> | null
  receipt: M5RevisionReceipt | null
  readInitialHistory?: M5InitialHistoryReader
  knownHistory?: M5KnownHistory | null
  conversationId: string | null
  saveState: 'saved' | 'saving' | 'unsaved'
  onChanged(): void
}

function requestKey() {
  return globalThis.crypto?.randomUUID?.() ?? `m5-${Date.now()}`
}

function exportSelectionChanged() {
  return new DOMException('Export selection changed', 'AbortError')
}

function download(filename: string, mediaType: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mediaType }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

export function M5ResearchDeliveryController({
  scope,
  displayed,
  receipt,
  readInitialHistory,
  knownHistory,
  conversationId,
  saveState,
  onChanged,
}: Props) {
  const { taskId, theoryPlanId } = scope
  const readCopy = getM5DeliveryReadCopy(useAppLocale().locale)
  const { state, verification, historyPending, failure, refresh, retry } = useM5DeliveryReads(scope, displayed, receipt, readInitialHistory, knownHistory)
  const documentId = state?.document?.documentId
  const revisionId = state?.document?.revisionId
  const version = state?.document?.version
  const gate = state?.completion
  const exportable = saveState === 'saved' && verification === null
    && gate?.ready && gate.completed && gate.documentId === documentId && gate.version === version
  const exportTarget = useMemo(() => exportable && documentId && revisionId && version !== undefined
    ? { scope, documentId, revisionId, version } : null, [scope, exportable, documentId, revisionId, version])
  const activeExport = useRef<typeof exportTarget>(null)
  const [, userId, sessionId] = usePrivateQueryKey()
  const ownRead = useResearchDocumentReadOwner(userId, sessionId)
  const exporting = useRef<{ cancel(): void } | null>(null)

  useLayoutEffect(() => {
    activeExport.current = exportTarget
    return () => {
      activeExport.current = null
      exporting.current?.cancel()
      exporting.current = null
    }
  }, [exportTarget])

  function requireDocument() {
    if (!state?.document) throw new Error('当前没有正式文档。')
    return state.document
  }

  async function generate(attempt: M5GenerationAttempt) {
    let failed: string | null = null
    await streamAgentTurn({
      conversation_id: conversationId,
      message: attempt.prompt,
      workspace: 'research',
      task_id: taskId,
      theory_plan_id: theoryPlanId,
      idempotencyKey: attempt.idempotencyKey,
    }, (event: AgentEvent) => {
      if (event.type === 'turn_failed' || event.type === 'turn_interrupted') failed = event.message
    })
    if (failed) throw new Error(failed)
    const next = await refresh()
    if (!next) return
    if (!next.proposals.some((proposal) => proposal.status === 'pending') && !next.document) {
      throw new Error('Agent 本轮没有生成可审批草稿，请重试原请求。')
    }
    onChanged()
  }

  function requireCurrentWriteTarget() {
    if (verification !== null || saveState !== 'saved') throw new Error('请先检查当前文稿的交付状态。')
  }

  async function acceptProposal(proposalId: string) {
    requireCurrentWriteTarget()
    await acceptM5Proposal({
      proposalId,
      expectedDocumentVersion: state?.document?.version ?? null,
      idempotencyKey: requestKey(),
    })
    if (await refresh()) onChanged()
  }

  async function rejectProposal(proposalId: string, reason: string) {
    requireCurrentWriteTarget()
    await rejectM5Proposal({ proposalId, reason, idempotencyKey: requestKey() })
    if (await refresh()) onChanged()
  }

  async function restoreVersion(version: number) {
    requireCurrentWriteTarget()
    const document = requireDocument()
    await restoreM5ResearchDocument({
      documentId: document.documentId,
      expectedVersion: document.version,
      sourceVersion: version,
      reason: `用户从交付面板恢复第 ${version} 版`,
      idempotencyKey: requestKey(),
    })
    if (await refresh()) onChanged()
  }

  async function confirm() {
    requireCurrentWriteTarget()
    const document = requireDocument()
    await withDocumentConfirmationOwner(ownRead, async ({ transport, isRetired }) => {
      await confirmM5ResearchDocument({
        documentId: document.documentId,
        expectedVersion: document.version,
        idempotencyKey: requestKey(),
      }, transport)
      if (isRetired()) return
      const refreshed = await refresh()
      if (refreshed && !isRetired()) onChanged()
    })
  }

  async function exportPackage(format: M5ExportFormat) {
    if (!exportTarget || activeExport.current !== exportTarget) throw exportSelectionChanged()
    // The view still owns the selected revision. The session lease also retires
    // this read before AccountProvider publishes a replacement session.
    const read = ownRead('export', async ({ signal, isRetired }) => {
      const result = await exportM5ResearchDocument({
        documentId: exportTarget.documentId,
        version: exportTarget.version,
        signal,
      })
      if (isRetired() || activeExport.current !== exportTarget) throw exportSelectionChanged()
      if (result.documentId !== exportTarget.documentId || result.version !== exportTarget.version
        || result.taskId !== taskId || result.theoryPlanId !== theoryPlanId) {
        throw new Error('成果包与已核对的文稿版本不一致。')
      }
      const serialized = serializeM5ResearchExport(result, format)
      download(serialized.filename, serialized.mediaType, serialized.content)
    })
    exporting.current = read
    try {
      await read.result
    } catch (reason) {
      if (read.isRetired()) throw exportSelectionChanged()
      throw reason
    } finally {
      if (exporting.current === read) exporting.current = null
    }
  }

  if (failure && verification === null) {
    return (
      <section className="m5-delivery-stack" data-document-controls="delivery" role="alert">
        <strong>{readCopy.unavailable}</strong>
        <p>{readCopy.guidance}</p>
        <p>{failure}</p>
        <button type="button" data-document-action="secondary" onClick={retry}>{readCopy.retry}</button>
      </section>
    )
  }
  if (!state) return <BrandLoading message={readCopy.loading} />

  return (
    <M5ResearchDeliveryPanel
      state={state}
      theoryPlanLabel={`已确认方案 · ${theoryPlanId}`}
      saveState={saveState}
      verification={verification}
      historyPending={historyPending}
      exportScope={exportTarget}
      onRetryHistory={() => { void refresh().catch(() => undefined) }}
      createIdempotencyKey={requestKey}
      onRetryVerification={retry}
      onGenerate={generate}
      onAcceptProposal={acceptProposal}
      onRejectProposal={rejectProposal}
      onRestoreVersion={restoreVersion}
      onConfirm={confirm}
      onExport={exportPackage}
    />
  )
}

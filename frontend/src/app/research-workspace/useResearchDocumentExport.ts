import { useContext, useSyncExternalStore } from 'react'

import { exportResearchDocument } from '../../api/researchWorkspace'
import {
  buildPrintableDocument,
  createDocxExport,
  type ExportCitation,
  prepareBibliography,
  type RenderDocumentBibliography,
} from '../../modules/research-document'
import { usePrivateQueryKey } from '../../query/privateQueryKey'
import { openPrintPreview } from '../../ui/printDocument'
import { idleDocumentExport, ResearchDocumentExportContext } from './researchDocumentExportRuntime'
import { useResearchDocumentReadOwner } from './researchDocumentReadOwner'

type ExportedDocument = NonNullable<Awaited<ReturnType<typeof exportResearchDocument>>['data']>
type ExportSnapshot = Pick<ExportedDocument, 'document_id' | 'task_id' | 'version'> & { title: string }
type ExportKind = 'markdown' | 'docx' | 'pdf' | 'audit'

type ExportOptions = {
  principal: string | null
  document: ExportSnapshot | null
  readSavedSnapshot: () => Promise<ExportSnapshot | null>
  citationMetadataResolver?: (sourceId: string, sourceVersion: string | null) => ({ id: string } & Record<string, unknown>) | null
  renderPreparedBibliography?: RenderDocumentBibliography
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

const emptySnapshot = () => 0
const emptySubscribe = () => () => {}

export function useResearchDocumentExport({
  principal, document, readSavedSnapshot, citationMetadataResolver, renderPreparedBibliography,
}: ExportOptions) {
  const runtime = useContext(ResearchDocumentExportContext)
  const [, userId, sessionId] = usePrivateQueryKey()
  const readOwner = useResearchDocumentReadOwner(userId, sessionId)
  useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.snapshot ?? emptySnapshot)
  const owner = principal && document ? { principal, taskId: document.task_id, documentId: document.document_id } : null

  async function start(kind: ExportKind) {
    if (!runtime || !owner) return
    const ticket = runtime.begin(owner, kind)
    if (!ticket) return
    // The started export may outlive this view, but is retired by the private
    // query owner before a replacement login can commit its UI.
    const read = readOwner('export', async ({ signal, isRetired }) => {
      const canDeliver = () => !isRetired() && runtime.owns(ticket)
      // Saving must finish in the initiating view before an export is sent.
      // Once sent, its concrete saved version is independent of later navigation.
      const saved = await readSavedSnapshot()
      if (!saved || !canDeliver() || saved.document_id !== owner.documentId || saved.task_id !== owner.taskId) return
      const { data: exported } = await exportResearchDocument({
        path: { document_id: saved.document_id },
        query: { version: saved.version },
        signal,
      })
      if (!canDeliver() || !exported || exported.document_id !== saved.document_id
        || exported.task_id !== saved.task_id || exported.version !== saved.version) return
      if (kind === 'markdown') {
        downloadBlob(new Blob([exported.markdown], { type: 'text/markdown;charset=utf-8' }), exported.filename)
        return
      }
      if (kind === 'audit') {
        downloadBlob(
          new Blob([JSON.stringify(exported.manifest, null, 2)], { type: 'application/json;charset=utf-8' }),
          exported.filename.replace(/\.md$/i, '.audit.json'),
        )
        return
      }
      const { formal_document: formal, formatting, citation_audit: citationAudit } = exported.manifest
      const citations = citationAudit.map<ExportCitation>((citation) => {
        const csl = citationMetadataResolver?.(citation.source_id, citation.source_version) ?? null
        return {
          citationId: citation.citation_id,
          sourceId: citation.source_id,
          sourceVersion: citation.source_version,
          locator: citation.locator ?? {},
          state: citation.state === 'verified' && !csl ? 'needs_verification' : citation.state,
          csl,
        }
      })
      const bibliography = prepareBibliography(citations, {
        styleId: formatting.csl_style_id,
        locale: formatting.locale,
        customStyleXml: formatting.custom_csl ?? undefined,
      })
      if (bibliography && !renderPreparedBibliography) {
        runtime.fail(ticket, 'bibliographyFailed')
        return
      }
      const bibliographyHtml = bibliography && renderPreparedBibliography
        ? renderPreparedBibliography(bibliography)
        : ''
      const sections = Array.isArray(formal.sections)
        ? formal.sections.flatMap((section) => {
            if (!section || typeof section !== 'object') return []
            const item = section as { title?: unknown; content?: unknown }
            return [{ title: String(item.title ?? ''), markdown: String(item.content ?? '') }]
          })
        : []
      const templateId = formatting.template_id === 'asa' || formatting.template_id === 'custom'
        ? formatting.template_id
        : 'chinese-social-science'
      const title = String(formal.title ?? saved.title)
      if (kind === 'docx') {
        const textContainer = globalThis.document.createElement('div')
        textContainer.innerHTML = bibliographyHtml
        try {
          const blob = await createDocxExport({
            title, templateId, sections, citationAudit: citations, bibliographyText: textContainer.textContent ?? '',
          })
          if (canDeliver()) downloadBlob(blob, exported.filename.replace(/\.md$/i, '.docx'))
        } catch {
          if (canDeliver()) runtime.fail(ticket, 'docxFailed')
        }
        return
      }
      openPrintPreview(buildPrintableDocument({
        title, templateId, sections, citationAudit: citations, bibliographyHtml,
        customCss: formatting.custom_css ?? undefined,
      }), '浏览器阻止了打印预览窗口。')
    })
    try {
      await read.result
    } catch (error) {
      if (!read.isRetired()) throw error
    } finally {
      runtime.finish(ticket)
    }
  }

  return { state: runtime?.status(owner) ?? idleDocumentExport, start }
}

import type { ReactNode, Ref } from 'react'

import { useAppLocale } from '../../i18n/appLocale'
import type { AgentConversation } from '../../modules/research-agent'
import type { ResearchCanvasNode, ResearchCanvasProjection } from '../../modules/research-workspace'
import { ResearchAgentBot } from '../agent/ResearchAgentBot'
import { ResearchMapIdleShader } from './ResearchMapIdleShader'
import { getResearchMapCopy } from './researchMapCopy'
import './research-map-canvas.css'

export type ResearchMapCanvasProps = {
  readonly conversation?: AgentConversation | null
  readonly onConversationChange?: (conversation: AgentConversation) => void
  readonly projection: ResearchCanvasProjection
  readonly idleActions?: ReactNode
  readonly selectedNodeId?: string | null
  readonly onSelectNode?: (node: ResearchCanvasNode) => void
  readonly onClearSelection?: () => void
  readonly onContinueNode?: (node: ResearchCanvasNode) => void
  readonly onOpenCitation?: (citationId: string) => void
  readonly expandedNodeContent?: Readonly<Record<string, ReactNode>>
}

export function FocusedMapDocument({ children }: { children: ReactNode }) {
  return (
    <div className="research-map__document-focus">
      <article className="research-document-map-node is-expanded nodrag nowheel">{children}</article>
    </div>
  )
}

export function ResearchMapFrame({ canvasRef, empty, idleActions, children }: {
  canvasRef?: Ref<HTMLElement>
  empty: boolean
  idleActions?: ReactNode
  children: ReactNode
}) {
  const { surface } = getResearchMapCopy(useAppLocale().locale)
  return (
    <section ref={canvasRef} className="research-map" aria-label={surface.label}>
      <div className={`research-map__canvas-wrap${empty ? ' is-empty' : ''}`}>
        {empty ? <ResearchMapIdleShader /> : null}
        {children}
        {empty ? (
          <div className="research-map__idle-state">
            <div className="research-map__idle-content">
              <ResearchAgentBot />
              <div className="research-map__idle-note" aria-label={surface.guidance}>
                <h1>{surface.start}</h1>
                <p>{surface.intro}</p>
                {idleActions}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}

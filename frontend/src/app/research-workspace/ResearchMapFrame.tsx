import type { ReactNode, Ref } from 'react'

import type { AgentConversation } from '../../modules/research-agent'
import type { ResearchCanvasNode, ResearchCanvasProjection } from '../../modules/research-workspace'
import { ResearchAgentBot } from '../agent/ResearchAgentBot'
import { ResearchMapIdleShader } from './ResearchMapIdleShader'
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
  return (
    <section ref={canvasRef} className="research-map" aria-label="研究论证地图">
      <div className={`research-map__canvas-wrap${empty ? ' is-empty' : ''}`}>
        {empty ? <ResearchMapIdleShader /> : null}
        {children}
        {empty ? (
          <div className="research-map__idle-state">
            <div className="research-map__idle-content">
              <ResearchAgentBot />
              <div className="research-map__idle-note" aria-label="画布说明">
                <h1>从一个社会学问题开始</h1>
                <p>对话中形成的研究结构会在这里展开。</p>
                {idleActions}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}

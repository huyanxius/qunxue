import type { Ref } from 'react'

import { Tabs, TabsList, TabsTrigger } from '../../ui'
import type { CollaborationPanel } from './readerViewNavigation'
import './coded-document-collaboration-tabs.css'

const panels = { evidence: '证据', analysis: '分析', agent: 'Agent' } as const
const panelKeys = ['evidence', 'analysis', 'agent'] as const

export function CodedDocumentCollaborationTabs({
  value,
  hasAnalysis,
  hasAgent,
  evidenceRef,
  onSelect,
}: {
  value: CollaborationPanel
  hasAnalysis: boolean
  hasAgent: boolean
  evidenceRef: Ref<HTMLButtonElement>
  onSelect: (value: CollaborationPanel) => void
}) {
  const available = panelKeys.filter((id) => id === 'evidence' || (id === 'analysis' ? hasAnalysis : hasAgent))
  return (
    <Tabs
      activationMode="automatic"
      className="qx-reader__collaboration-tab-scope"
      value={value}
      onValueChange={(next) => {
        const selected = available.find((id) => id === next)
        if (selected) onSelect(selected)
      }}
    >
      <TabsList className="qx-reader__panel-tabs" tabIndex={-1} aria-label="编码协作工具">
        {available.map((id) => (
          <TabsTrigger
            key={id}
            ref={id === 'evidence' ? evidenceRef : undefined}
            value={id}
            tabIndex={value === id ? 0 : -1}
            id={`coding-tab-${id}`}
            aria-controls={`coding-panel-${id}`}
            onClick={(event) => {
              // Keep click activation as well as the shared primitive's keyboard behavior.
              if (value !== id && !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) onSelect(id)
            }}
          >
            {panels[id]}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}

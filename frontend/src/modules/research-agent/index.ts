import { researchReportFilename, type ResearchReport } from './researchReportContent'

export {
  confirmPresentedTheoryPlan,
  confirmResearchStartProposal,
  deleteAgentConversation,
  getAgentConversation,
  getResearchStartJourney,
  listAgentConversations,
  readTheoryConfirmationCapability,
  renameAgentConversation,
  stopAgentRun,
  streamAgentTurn,
} from './researchAgentGateway'
export type {
  AgentCitation,
  AgentConversation,
  AgentConversationSummary,
  AgentTurnRequest,
  AgentRunRecovery,
  AgentRunStopResult,
  AgentEvent,
  AgentRuntimeMode,
  AgentResearchMap,
  AgentResearchMapNode,
  AgentResearchMapPatch,
  AgentResearchMapRelation,
  AgentResearchNodeKind,
  AgentResearchNodeStatus,
  AgentResearchRelationKind,
  AgentMessage,
  AgentToolStep,
  AgentToolTrace,
  AgentTurn,
  PresentedTheoryConfirmation,
} from './model'
export type {
  ResearchStartJourney,
  ResearchStartProposal,
} from './researchStart'
export {
  buildResearchReport,
  collectReferences,
  conclusionDigest,
  displayAgentText,
  formatElapsed,
  referenceGroupTitles,
  researchReportFilename,
} from './researchReportContent'
export type {
  ResearchReference,
  ResearchReferenceGroup,
  ResearchReport,
  ResearchReportSection,
} from './researchReportContent'
export { buildResearchReportHtml, openResearchReportPrintWindow } from './researchReportPrint'
export { canvasSuggestions } from './canvasEditing'
export { applyTheoryPlanConfirmationReceipt, saveCanvasNode } from './researchAgentGateway'

export async function createResearchReportDocx(report: ResearchReport) {
  const { createResearchReportDocx: buildDocx } = await import('./researchReportDocx').catch(() => {
    throw new Error('无法加载 DOCX 导出组件。请保存修改，刷新页面后重试。')
  })
  return buildDocx(report)
}

export function researchReportDocxFilename(report: ResearchReport) {
  return researchReportFilename(report, 'docx')
}

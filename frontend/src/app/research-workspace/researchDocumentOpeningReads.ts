import {
  getMatchRun,
  getResearchTaskNavigation,
  listResearchDocuments,
  listResearchTaskDocumentProposals,
  listTheoryDecisions,
} from '../../api/researchWorkspace'
import { getAnalysisSnapshot, getResearchCycleSnapshot } from '../../modules/research-materials'

/** Reads for one opening visit. The route owns their lifetime, not any edits or refreshes after writes. */
export function researchDocumentOpeningReads(taskId: string, mode: 'match' | 'framework', signal: AbortSignal) {
  const path = { task_id: taskId }
  return {
    readWorkspace: () => Promise.all([
      Promise.resolve().then(() => getResearchTaskNavigation({ path, signal })),
      Promise.resolve().then(() => listResearchDocuments({ path, signal })),
      mode === 'match'
        ? Promise.resolve().then(() => getAnalysisSnapshot(taskId, signal)).catch(() => null)
        : Promise.resolve(null),
      Promise.resolve().then(() => getResearchCycleSnapshot(taskId, signal)).catch(() => null),
    ]),
    readMatchRun: (matchRunId: string) => getMatchRun({ path: { match_run_id: matchRunId }, signal }),
    readDecisions: (matchRunId: string) => listTheoryDecisions({ path: { match_run_id: matchRunId }, signal }),
    readProposals: () => listResearchTaskDocumentProposals({ path, signal }),
  }
}

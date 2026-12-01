import type { FrontierDataset } from './dataset'

export function hasCompleteCorpusOverview(data: FrontierDataset): boolean {
  const corpus = data.corpusOverview
  const overview = corpus?.overview
  if (!overview || corpus?.status !== 'ready' || overview.scope.stream !== 'research') return false
  if (data.partialRecords) {
    const covered = new Set(overview.scope.coverageRecordIds);
    return overview.scope.analyzedRecordCount > 0 && covered.size === overview.scope.analyzedRecordCount && corpus.statistics.researchCount === covered.size;
  }
  const ids = new Set(data.records.filter((record) => record.verification_status !== 'practice_signal' && record.verification_status !== 'review_queue').map((record) => record.id))
  const covered = new Set(overview.scope.coverageRecordIds)
  return ids.size > 0 && overview.scope.analyzedRecordCount === ids.size && corpus.statistics.researchCount === ids.size && covered.size === ids.size && [...ids].every((id) => covered.has(id))
}

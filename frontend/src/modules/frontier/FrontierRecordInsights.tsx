import { useFrontierCopy } from './frontierCopy';
import { BrandLoading } from '../../ui/BrandLoading';
import { useQuery } from '@tanstack/react-query';
import { FrontierKnowledgeLinks } from './FrontierKnowledgeLinks';
import { FrontierReadingPriority } from './FrontierReadingPriority';
import { readRecordInsights } from './readingInsightsApi';

export interface FrontierRecordInsightsProps { recordId: string; asOf?: string }
export function FrontierRecordInsights({ recordId, asOf }: FrontierRecordInsightsProps) {
  const { evidence, page } = useFrontierCopy();
  const query = useQuery({ queryKey: ['frontier-record-insights', recordId, asOf],
    queryFn: ({ signal }) => readRecordInsights(recordId, asOf, signal), enabled: Boolean(recordId),
    staleTime: 5 * 60_000, gcTime: 30 * 60_000, refetchOnMount: true, refetchInterval: false, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false,
  });
  if (query.isPending || query.isFetching) return <BrandLoading compact message={evidence.loading} />;
  if (query.isError || !query.data) return <div role="alert">{evidence.unavailable}<button onClick={() => void query.refetch()}>{page.retry}</button></div>;
  const { priority, links } = query.data;
  if (priority.recordId !== recordId || links.recordId !== recordId ||
      priority.recordVersion !== links.recordVersion || priority.snapshotHash !== links.snapshotHash)
    return <div role="alert">{evidence.changed}<button onClick={() => void query.refetch()}>{evidence.refresh}</button></div>;
  return <><button onClick={() => void query.refetch()}>{evidence.refresh}</button><FrontierReadingPriority priority={priority}/><FrontierKnowledgeLinks links={links}/></>;
}

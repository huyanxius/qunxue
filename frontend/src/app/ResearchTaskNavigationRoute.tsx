import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Navigate, useLocation, useParams } from 'react-router'

import { readResearchTaskNavigationViaApi } from '../api/researchWorkspace'
import { usePrivateQueryKey } from '../query/privateQueryKey'
import { PageContent, PageShell } from './ui/PageShell'
import { ErrorState, LoadingState } from '../ui/FeedbackStates'

function RecoveryFailure({ onRetry }: { onRetry: () => void }) {
  return (
    <PageShell wide>
      <PageContent>
        <ErrorState
          title="研究进度暂时无法恢复"
          detail="研究内容仍然保留。检查网络后重试，或先返回工作台。"
          onRetry={onRetry}
        />
        <a href="/app?research=all">返回工作台</a>
      </PageContent>
    </PageShell>
  )
}

type TaskNavigation = Awaited<ReturnType<typeof readResearchTaskNavigationViaApi>>

const canonicalUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

function isTaskResumePath(taskId: string, navigation: TaskNavigation) {
  const { task_id, resume_path, conversation_id, last_central_tool } = navigation
  if (task_id !== taskId) return false
  if (new Set([
    `/research/${taskId}/phenomenon`,
    `/research/${taskId}/match`,
    `/research/${taskId}/framework`,
    `/research/${taskId}/method`,
  ]).has(resume_path)) return true
  if (!canonicalUuid.test(taskId)) return false

  // Verify only exact internal paths emitted for this task's authorized context.
  if (last_central_tool === 'materials') {
    return resume_path === `/research/materials?task_id=${taskId}`
  }
  return (last_central_tool === 'agent' || last_central_tool === 'research_map')
    && typeof conversation_id === 'string'
    && canonicalUuid.test(conversation_id)
    && resume_path === `/research/new?conversation_id=${conversation_id}`
}

export function ResearchTaskNavigationRoute({ children }: { children: ReactNode }) {
  const { task_id: taskId } = useParams<{ task_id: string }>()
  const location = useLocation()
  const navigation = useQuery({
    queryKey: usePrivateQueryKey('research-task-navigation-route', taskId, location.pathname),
    queryFn: ({ signal }) => readResearchTaskNavigationViaApi(taskId!, signal),
    enabled: Boolean(taskId),
    refetchOnMount: 'always',
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  })

  if (!taskId) return <RecoveryFailure onRetry={() => undefined} />

  if (navigation.isPending || navigation.isFetching) {
    return (
      <PageShell wide>
        <PageContent>
          <LoadingState message="正在恢复研究进度" />
        </PageContent>
      </PageShell>
    )
  }

  if (navigation.isError) {
    return <RecoveryFailure onRetry={() => void navigation.refetch()} />
  }

  if (!isTaskResumePath(taskId, navigation.data)) {
    return <RecoveryFailure onRetry={() => void navigation.refetch()} />
  }

  const taskOnlyPath = `/research/${taskId}`
  if (location.pathname === taskOnlyPath && navigation.data.resume_path !== location.pathname) {
    return <Navigate replace to={navigation.data.resume_path} />
  }

  return children
}

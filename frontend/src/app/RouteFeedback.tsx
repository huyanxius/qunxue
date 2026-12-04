import type { ErrorInfo, PropsWithChildren } from 'react'
import { Link, useLocation } from 'react-router'
import { ErrorState, NotFoundState } from '../ui/FeedbackStates'
import { RecoveryBoundary } from '../ui/RecoveryBoundary'
import { PageContent, PageShell } from './ui/PageShell'

export function NotFoundRoute() {
  const { key } = useLocation()
  return <PageShell><PageContent>
    <NotFoundState key={key} action={<Link className="primary-action" to="/">回到首页</Link>} />
  </PageContent></PageShell>
}

export function SessionRecoveryState({ onRetry }: { onRetry: () => void }) {
  return <ErrorState
    title="暂时无法确认登录状态"
    detail="请检查网络后重试；你的研究内容不会因这次连接失败而被删除。"
    onRetry={onRetry}
    focusRetry
  />
}

function reportResearchRouteError(error: unknown, info: ErrorInfo) {
  console.error('Research workspace render error', error, info.componentStack)
}

export function ResearchRouteBoundary({ children }: PropsWithChildren) {
  const { pathname } = useLocation()
  return <RecoveryBoundary
    resetKey={pathname}
    onError={reportResearchRouteError}
    renderFallback={(retry) => <PageShell><PageContent>
      <ErrorState
        title="研究工作区暂时无法显示"
        detail="可以在当前地址重试，也可以从导航打开其他页面。"
        retryLabel="重试打开研究工作区"
        onRetry={retry}
        focusRetry
      />
    </PageContent></PageShell>}
  >
    {children}
  </RecoveryBoundary>
}

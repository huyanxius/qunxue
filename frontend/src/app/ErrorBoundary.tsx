import type { ErrorInfo, PropsWithChildren } from 'react'
import { RecoveryBoundary } from '../ui/RecoveryBoundary'

export function FatalErrorState({
  onReload,
}: {
  onReload?: () => void
}) {
  return (
    <main className="fatal-error" role="alert">
      <p className="eyebrow">SYSTEM / RECOVERY</p>
      <h1>页面没有安全地完成渲染。</h1>
      <p>请刷新页面；若问题持续存在，保留当前地址用于排查。</p>
      <div className="fatal-error__actions">
        <button type="button" onClick={onReload ?? (() => window.location.reload())}>
          重新加载
        </button>
        <a href="/welcome">回到首页</a>
      </div>
    </main>
  )
}

function reportApplicationError(error: unknown, info: ErrorInfo) {
  console.error('Uncaught application error', error, info.componentStack)
}

export function ErrorBoundary({ children }: PropsWithChildren) {
  return <RecoveryBoundary onError={reportApplicationError} renderFallback={() => <FatalErrorState />}>
    {children}
  </RecoveryBoundary>
}

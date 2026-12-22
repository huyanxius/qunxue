import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { BrandLoading } from './BrandLoading'

type ActionStateProps = {
  title?: string
  detail?: string
  action?: ReactNode
}

export function LoadingState({ message = '正在准备页面' }: { message?: string }) {
  return <BrandLoading message={message} />
}

export function EmptyState({
  title,
  detail = '当前没有可展示的内容。',
  action,
}: ActionStateProps & { title: string }) {
  return (
    <section className="state-panel">
      <h2>{title}</h2>
      <p>{detail}</p>
      {action ? <div className="state-panel__action">{action}</div> : null}
    </section>
  )
}

export function ErrorState({
  title = '页面暂时无法加载',
  detail = '请稍后重试；若问题持续存在，请保留当前地址。',
  onRetry,
  focusRetry = false,
  retryLabel = '重试',
}: ActionStateProps & { onRetry?: () => void; focusRetry?: boolean; retryLabel?: string }) {
  const retry = useRef<HTMLButtonElement>(null)
  // An opted-in retry must accept keyboard input as soon as its error state is shown.
  useLayoutEffect(() => { if (focusRetry) retry.current?.focus() }, [focusRetry])
  return (
    <section className="state-panel" role="alert">
      <h2>{title}</h2>
      <p>{detail}</p>
      {onRetry ? (
        <button ref={retry} className="state-panel__action" type="button" onClick={onRetry}>
          {retryLabel}
        </button>
      ) : null}
    </section>
  )
}

export function NotFoundState({ action }: { action: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  return (
    <section className="not-found-state" role="alert">
      <p className="eyebrow">404 / NOT FOUND</p>
      <h1 ref={heading} tabIndex={-1}>找不到这个页面</h1>
      <p>地址可能已经失效，或页面还没有开放。</p>
      {action}
    </section>
  )
}

export function DegradedState({
  title = '部分功能暂不可用',
  detail = '页面保留当前可用的信息，暂不以不完整数据替代。',
  action,
}: ActionStateProps) {
  return (
    <section className="state-panel" role="status" aria-live="polite">
      <h2>{title}</h2>
      <p>{detail}</p>
      {action ? <div className="state-panel__action">{action}</div> : null}
    </section>
  )
}

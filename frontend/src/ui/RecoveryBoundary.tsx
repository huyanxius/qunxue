import { Component, useContext, type ErrorInfo, type PropsWithChildren, type ReactNode } from 'react'
import { useAppLocale } from '../i18n/appLocale'
import { ErrorState } from './FeedbackStates'
import { SectionReloadContext } from './sectionReload'

type Props = PropsWithChildren<{
  resetKey?: string
  onError?: (error: unknown, info: ErrorInfo) => void
  renderFallback: (retry: () => void) => ReactNode
}>

type State = {
  failed: boolean
  resetKey?: string
}

export class RecoveryBoundary extends Component<Props, State> {
  state: State = { failed: false, resetKey: this.props.resetKey }

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true }
  }

  static getDerivedStateFromProps({ resetKey }: Props, state: State): State | null {
    // A healthy subtree keeps its identity even when the route changes.
    return resetKey === state.resetKey ? null : { failed: false, resetKey }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    this.props.onError?.(error, info)
  }

  private retry = () => this.setState({ failed: false })

  render(): ReactNode {
    return this.state.failed ? this.props.renderFallback(this.retry) : this.props.children
  }
}

// Use only for rejected imports. A cached module failure needs an explicit
// reload, while errors in a loaded component stay with its render boundary.
export function SectionImportFailure({ title }: { title: readonly [string, string] }) {
  const { text } = useAppLocale()
  const reload = useContext(SectionReloadContext)
  return <ErrorState
    title={text(...title)}
    detail={text(
      '可以通过导航切换到其他页面。请刷新浏览器后重试。',
      'You can use navigation to open another page. Reload this page to try again.',
    )}
    retryLabel={text('重新加载当前页面', 'Reload this page')}
    onRetry={reload}
    focusRetry
  />
}

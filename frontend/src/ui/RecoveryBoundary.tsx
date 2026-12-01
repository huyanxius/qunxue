import { Component, type ErrorInfo, type PropsWithChildren, type ReactNode } from 'react'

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

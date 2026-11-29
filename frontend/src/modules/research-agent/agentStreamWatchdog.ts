// Provisional values; confirm timing distributions through staging proxies and browsers.
const HEADER_DEADLINE_MS = 20_000
const BYTE_IDLE_MS = 30_000

export class AgentStreamTimeout extends Error {
  readonly phase: 'headers' | 'idle'

  constructor(phase: 'headers' | 'idle') {
    super(phase === 'headers'
      ? '连接 Agent 超时。你的问题已保留，请手动重试。'
      : '等待 Agent 数据超时。已显示的内容会保留，请手动重试。')
    this.name = 'AgentStreamTimeout'
    this.phase = phase
  }
}

export function createAgentStreamWatchdog(userSignal?: AbortSignal) {
  const controller = new AbortController()
  const { signal } = controller
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined

  const onUserAbort = () => controller.abort(userSignal?.reason)
  userSignal?.addEventListener('abort', onUserAbort, { once: true })
  if (userSignal?.aborted) onUserAbort()

  const clear = () => {
    if (timer !== undefined) globalThis.clearTimeout(timer)
    timer = undefined
  }

  return {
    signal,
    check() {
      userSignal?.throwIfAborted()
      signal.throwIfAborted()
    },
    arm(phase: 'headers' | 'idle') {
      clear()
      timer = globalThis.setTimeout(() => {
        timer = undefined
        controller.abort(new AgentStreamTimeout(phase))
      }, phase === 'headers' ? HEADER_DEADLINE_MS : BYTE_IDLE_MS)
    },
    clear,
    async wait<T>(operation: Promise<T>): Promise<T> {
      // Detach each settled read's listener; don't retain a promise chain for the entire stream.
      let onAbort: () => void = () => {}
      try {
        return await new Promise<T>((resolve, reject) => {
          onAbort = () => reject(signal.reason)
          signal.addEventListener('abort', onAbort, { once: true })
          operation.then(resolve, reject)
          if (signal.aborted) onAbort()
        })
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    },
    close() {
      clear()
      userSignal?.removeEventListener('abort', onUserAbort)
    },
  }
}

import type { AgentEvent, AgentRunStopResult, AgentTurnRequest } from '../../modules/research-agent'

type StreamRequest = AgentTurnRequest & { idempotencyKey: string }

type StreamTransport = {
  stream: (request: StreamRequest, onEvent: (event: AgentEvent) => void, signal: AbortSignal) => Promise<void>
  stop: (runId: string, options?: { keepalive?: boolean }) => Promise<AgentRunStopResult>
}

type PauseHandlers = {
  onRequested: () => void
  onCompleted: (disconnect: () => void) => void | Promise<void>
  onInterrupted: () => void
  onFailure: (cause: unknown) => void
}

/** Owns one page's transport lifetime. Retries and SSE decoding stay in the gateway. */
export function createConversationStreamController(transport: StreamTransport) {
  let current: AbortController | null = null
  let generation = 0
  let runId: string | null = null
  let pausing = false

  function disconnect() {
    current?.abort()
    current = null
  }

  function invalidate() {
    generation += 1
    disconnect()
  }

  function endRun() {
    pausing = false
    runId = null
  }

  return {
    get connected() { return current !== null },
    get runId() { return runId },
    get pausing() { return pausing },
    restoreRun(id: string | null) { runId = id },

    begin() {
      const controller = new AbortController()
      const startedAt = ++generation
      current = controller
      pausing = false
      const isCurrent = () => generation === startedAt && !controller.signal.aborted
      return {
        isCurrent,
        async connect(request: StreamRequest, onEvent: (event: AgentEvent) => void, onFailure: (cause: unknown) => void) {
          if (!isCurrent()) return
          try {
            await transport.stream(request, (event) => {
              if (!isCurrent()) return
              if (event.type === 'turn_started' || event.type === 'research_waiting') runId = event.run_id
              else if (event.type === 'turn_completed' || event.type === 'turn_interrupted' || event.type === 'turn_failed') endRun()
              onEvent(event)
            }, controller.signal)
          } catch (cause) {
            if (isCurrent()) onFailure(cause)
          } finally {
            // A transport can settle after the page began another connection.
            if (current === controller) current = null
          }
        },
      }
    },

    async pause(fallbackRunId: string | null | undefined, handlers: PauseHandlers) {
      const target = runId ?? fallbackRunId
      pausing = true
      handlers.onRequested()
      const requestedAt = generation
      if (target) {
        try {
          const result = await transport.stop(target)
          if (requestedAt !== generation) return
          if (result.status === 'completed') {
            runId = null
            await handlers.onCompleted(disconnect)
            return
          }
        } catch (cause) {
          if (requestedAt !== generation) return
          pausing = false
          handlers.onFailure(cause)
          return
        }
      }
      runId = null
      invalidate()
      pausing = false
      handlers.onInterrupted()
    },

    leave() {
      const target = runId
      endRun()
      if (target) void transport.stop(target, { keepalive: true }).catch(() => undefined)
      invalidate()
    },
  }
}

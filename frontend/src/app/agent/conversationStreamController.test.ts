import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent, AgentRunStopResult } from '../../modules/research-agent'
import { createConversationStreamController } from './conversationStreamController'

const request = { message: '原始问题', idempotencyKey: 'original-key' }
const started: AgentEvent = { type: 'turn_started', conversation_id: 'conversation-1', run_id: 'run-1', replayed: false }
const late: AgentEvent = { type: 'assistant_delta', delta: '旧连接的内容' }
const interrupted: AgentRunStopResult = { run_id: 'run-1', status: 'interrupted', cancel_requested: true }

function handlers() {
  return {
    onRequested: vi.fn(),
    onCompleted: vi.fn<(disconnect: () => void) => void>(),
    onInterrupted: vi.fn(),
    onFailure: vi.fn(),
  }
}

function deferredStop() {
  let resolve!: (result: AgentRunStopResult) => void
  const result = new Promise<AgentRunStopResult>((advance) => { resolve = advance })
  return { resolve, result }
}

describe('conversation stream lifetime', () => {
  it('leaves one bound run with keepalive and ignores late events even if its transport ignores abort', async () => {
    const calls: Array<{ emit: (event: AgentEvent) => void; signal: AbortSignal; resolve: () => void }> = []
    const transport = {
      stream: vi.fn((_request, emit, signal) => new Promise<void>((resolve) => calls.push({ emit, signal, resolve }))),
      stop: vi.fn().mockRejectedValue(new Error('keepalive is best-effort')),
    }
    const stream = createConversationStreamController(transport)
    const firstEvent = vi.fn()
    const firstFailure = vi.fn()
    const first = stream.begin()
    const firstSettled = first.connect(request, firstEvent, firstFailure)
    calls[0].emit(started)
    expect(firstEvent).toHaveBeenCalledExactlyOnceWith(started)
    firstEvent.mockClear()
    expect(stream.runId).toBe('run-1')
    expect(stream.connected).toBe(true)
    const keepaliveWasInitiatedBeforeAbort = vi.fn(() => {
      expect(calls[0].signal.aborted).toBe(false)
      return Promise.reject(new Error('keepalive is best-effort'))
    })
    transport.stop.mockImplementationOnce(keepaliveWasInitiatedBeforeAbort)
    stream.leave()
    stream.leave()
    expect(transport.stop).toHaveBeenCalledExactlyOnceWith('run-1', { keepalive: true })
    expect(keepaliveWasInitiatedBeforeAbort).toHaveBeenCalledOnce()
    expect(calls[0].signal.aborted).toBe(true)
    expect(first.isCurrent()).toBe(false)
    expect(stream.runId).toBeNull()
    expect(stream.connected).toBe(false)

    const nextEvent = vi.fn()
    const second = stream.begin()
    const secondSettled = second.connect({ ...request, idempotencyKey: 'next-key' }, nextEvent, vi.fn())
    calls[0].emit(late)
    calls[0].resolve()
    await firstSettled
    expect(stream.connected).toBe(true)
    expect(firstEvent).not.toHaveBeenCalled()
    expect(firstFailure).not.toHaveBeenCalled()
    calls[1].emit({ type: 'assistant_delta', delta: '新连接的内容' })
    expect(nextEvent).toHaveBeenCalledExactlyOnceWith({ type: 'assistant_delta', delta: '新连接的内容' })
    calls[1].resolve()
    await secondSettled
    expect(stream.connected).toBe(false)
  })

  it('never sends if the page leaves between creating and opening a connection', async () => {
    const transport = { stream: vi.fn(), stop: vi.fn() }
    const stream = createConversationStreamController(transport)
    const connection = stream.begin()
    stream.leave()
    await connection.connect(request, vi.fn(), vi.fn())
    expect(transport.stream).not.toHaveBeenCalled()
    expect(transport.stop).not.toHaveBeenCalled()
  })

  it('forwards one current transport failure and drops its connection without resending', async () => {
    const failure = new Error('gateway failed')
    const transport = { stream: vi.fn().mockRejectedValue(failure), stop: vi.fn() }
    const stream = createConversationStreamController(transport)
    const onFailure = vi.fn()
    const connection = stream.begin()
    await connection.connect(request, vi.fn(), onFailure)
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(failure)
    expect(transport.stream).toHaveBeenCalledTimes(1)
    expect(transport.stream.mock.calls[0][0]).toEqual(request)
    expect(stream.connected).toBe(false)
  })

  it('ignores a late stop acknowledgement after leaving and starting another connection', async () => {
    const pending = deferredStop()
    const transport = {
      stream: vi.fn(),
      stop: vi.fn().mockReturnValueOnce(pending.result).mockResolvedValueOnce(interrupted),
    }
    const stream = createConversationStreamController(transport)
    stream.begin()
    stream.restoreRun('run-1')
    const ui = handlers()
    const pausing = stream.pause('fallback', ui)
    expect(stream.pausing).toBe(true)
    expect(ui.onRequested).toHaveBeenCalledOnce()
    stream.leave()
    const next = stream.begin()
    stream.restoreRun('run-2')
    pending.resolve({ ...interrupted, status: 'completed' })
    await pausing
    expect(transport.stop.mock.calls).toEqual([['run-1'], ['run-1', { keepalive: true }]])
    expect(ui.onCompleted).not.toHaveBeenCalled()
    expect(ui.onInterrupted).not.toHaveBeenCalled()
    expect(ui.onFailure).not.toHaveBeenCalled()
    expect(next.isCurrent()).toBe(true)
    expect(stream.connected).toBe(true)
    expect(stream.runId).toBe('run-2')
    expect(stream.pausing).toBe(false)
  })

  it('keeps a failed stop retryable; confirmed interruption invalidates the connection', async () => {
    const denied = new Error('stop was not confirmed')
    const transport = {
      stream: vi.fn(),
      stop: vi.fn().mockRejectedValueOnce(denied).mockResolvedValueOnce(interrupted),
    }
    const stream = createConversationStreamController(transport)
    const connection = stream.begin()
    stream.restoreRun('run-1')
    const ui = handlers()
    await stream.pause('fallback', ui)
    expect(ui.onFailure).toHaveBeenCalledExactlyOnceWith(denied)
    expect(stream.pausing).toBe(false)
    expect(stream.connected).toBe(true)
    expect(connection.isCurrent()).toBe(true)
    await stream.pause('fallback', ui)
    expect(transport.stop.mock.calls).toEqual([['run-1'], ['run-1']])
    expect(ui.onInterrupted).toHaveBeenCalledOnce()
    expect(stream.pausing).toBe(false)
    expect(stream.connected).toBe(false)
    expect(connection.isCurrent()).toBe(false)
    expect(stream.runId).toBeNull()
  })

  it('delegates completed-server recovery rather than showing a local interruption', async () => {
    const transport = {
      stream: vi.fn(),
      stop: vi.fn().mockResolvedValue({ ...interrupted, run_id: 'fallback', status: 'completed' }),
    }
    const stream = createConversationStreamController(transport)
    const connection = stream.begin()
    const ui = handlers()
    ui.onCompleted.mockImplementation((disconnect) => {
      expect(stream.runId).toBeNull()
      expect(connection.isCurrent()).toBe(true)
      disconnect()
    })
    await stream.pause('fallback', ui)
    expect(transport.stop).toHaveBeenCalledExactlyOnceWith('fallback')
    expect(ui.onCompleted).toHaveBeenCalledOnce()
    expect(ui.onInterrupted).not.toHaveBeenCalled()
    expect(stream.connected).toBe(false)
    expect(connection.isCurrent()).toBe(false)
  })

  it('interrupts locally without sending a stop if the server has supplied no run ID', async () => {
    const transport = { stream: vi.fn(), stop: vi.fn() }
    const stream = createConversationStreamController(transport)
    const connection = stream.begin()
    const ui = handlers()
    const settled = stream.pause(undefined, ui)
    expect(ui.onRequested).toHaveBeenCalledOnce()
    expect(ui.onInterrupted).toHaveBeenCalledOnce()
    expect(connection.isCurrent()).toBe(false)
    expect(transport.stop).not.toHaveBeenCalled()
    await settled
  })
})

it('retains the run while awaiting research input and clears a terminal run before leaving', async () => {
  const waiting: AgentEvent = { type: 'research_waiting', run_id: 'waiting-run', state: 'awaiting_plan_confirmation' }
  const terminal: AgentEvent = { type: 'turn_interrupted', code: 'cancelled', message: 'stopped' }
  const transport = {
    stream: vi.fn(async (_request, emit: (event: AgentEvent) => void) => {
      emit(started)
      emit(waiting)
      emit(terminal)
    }),
    stop: vi.fn(),
  }
  const stream = createConversationStreamController(transport)
  const runIds: Array<string | null> = []
  const connection = stream.begin()
  await connection.connect(request, () => { runIds.push(stream.runId) }, vi.fn())
  expect(runIds).toEqual(['run-1', 'waiting-run', null])
  stream.leave()
  expect(transport.stop).not.toHaveBeenCalled()
})

import { describe, expect, it } from 'vitest'

import type { AgentCitation, AgentResearchMapPatch } from '../../modules/research-agent'
import {
  DELETED_MATERIAL_ANSWER,
  interruptedSteps,
  reduceStreamingTurn,
  reduceToolSteps,
  type ResearchToolStep,
  type StreamingTurn,
  type StreamingTurnAction,
} from './conversationEventReducer'

function turn(overrides: Partial<StreamingTurn> = {}): StreamingTurn {
  return { question: '原问题', answer: '', citations: [], toolSteps: [], canvasPatches: [], startedAt: 1, ...overrides }
}

const citation: AgentCitation = { citation_id: 'citation-1', kind: 'source', label: '来源' }
const patch: AgentResearchMapPatch = { schema_version: 1, nodes: [], relations: [], remove_node_ids: ['node-1'], remove_relation_ids: [] }

describe('conversation event projections', () => {
  it('folds ordered events deterministically without changing the input', () => {
    const initial = turn()
    Object.freeze(initial.citations)
    Object.freeze(initial.canvasPatches)
    Object.freeze(initial)
    const actions: StreamingTurnAction[] = [
      { type: 'turn_started', run_id: 'run-1' },
      { type: 'assistant_delta', delta: '先查。' },
      { type: 'tool_steps_updated', toolSteps: [], captureProgress: true },
      { type: 'assistant_delta', delta: '\n\n再写。' },
      { type: 'tool_steps_updated', toolSteps: [], captureProgress: false },
      { type: 'citation_added', citation },
      { type: 'canvas_patch', patch },
    ]
    const reduced = actions.reduce<StreamingTurn | null>(reduceStreamingTurn, initial)
    expect(reduced).toEqual(turn({ runId: 'run-1', answer: '先查。\n\n再写。', progressEnd: 3, citations: [citation], canvasPatches: [patch] }))
    expect(actions.reduce<StreamingTurn | null>(reduceStreamingTurn, initial)).toEqual(reduced)
    expect(initial).toEqual(turn())
  })

  it('clears only accumulated replay payload and keeps established turn fields', () => {
    const input = turn({
      runId: 'run-1', progressEnd: 3, answer: '旧回答', citations: [citation], canvasPatches: [patch],
      toolSteps: [{ id: 'tool-1', tool: 'search_web', status: 'completed', label: '搜索公开网页' }],
    })
    const replay = reduceStreamingTurn(input, { type: 'turn_replayed' })
    expect(replay).toEqual(turn({ runId: 'run-1', progressEnd: 3 }))
    expect(input.answer).toBe('旧回答')
  })

  it('does not resurrect a cleared turn and redacts a tombstoned citation', () => {
    const deleted = { ...citation, kind: 'research_material', deleted: true, excerpt: null }
    const old = turn({ answer: '原回答' })
    const redacted = reduceStreamingTurn(old, { type: 'citation_added', citation: deleted })
    expect(redacted).toEqual(turn({ answer: DELETED_MATERIAL_ANSWER, citations: [deleted] }))
    const completed = reduceStreamingTurn(redacted, { type: 'turn_completed' })
    expect(completed).toBeNull()
    expect(reduceStreamingTurn(completed, { type: 'assistant_delta', delta: '迟到的内容' })).toBeNull()
  })

  it('retains partial output while keeping local interruption, terminal error and transport error distinct', () => {
    const input = turn({ answer: '半段猜想', failure: '上次失败' })
    const toolSteps = interruptedSteps([
      { id: 'working', tool: 'search_web', label: '搜索公开网页', status: 'running' },
      { id: 'done', tool: 'search_web', label: '搜索公开网页', status: 'completed' },
    ], 'en-US')
    expect(toolSteps).toMatchObject([
      { id: 'working', status: 'failed', interrupted: true, detail: 'Stopped' },
      { id: 'done', status: 'completed' },
    ])
    expect(reduceStreamingTurn(input, { type: 'turn_interrupted', toolSteps }))
      .toEqual(turn({ answer: '半段猜想', toolSteps, interrupted: true, failure: undefined }))
    expect(reduceStreamingTurn(input, { type: 'turn_failed', failure: undefined, creditsDepleted: true }))
      .toEqual(turn({ answer: '半段猜想', interrupted: true, failure: undefined, creditsDepleted: true }))
    expect(reduceStreamingTurn(input, { type: 'transport_failed', failure: '连接中断' }))
      .toEqual(turn({ answer: '半段猜想', failure: '连接中断' }))
  })

  it('updates the same tool call and falls back to the most recent running legacy call', () => {
    const started = reduceToolSteps([], { type: 'tool_started', tool: 'search_web', call_id: 'call-1', input: { query: '旧词' } })
    const replayed = reduceToolSteps(started, { type: 'tool_started', tool: 'search_web', call_id: 'call-1', input: { query: '新词' } })
    const pair = reduceToolSteps(replayed, { type: 'tool_started', tool: 'search_web', call_id: null })
    Object.freeze(pair)
    const completed = reduceToolSteps(pair, { type: 'tool_finished', tool: 'search_web', call_id: null, output: { count: 2 } })
    const failed = reduceToolSteps(completed, {
      type: 'tool_failed', tool: 'search_web', call_id: 'call-1',
      input: 'ignored', message: '工具调用失败', error_code: 'tool_failed', detail: null,
    })
    const expected: Partial<ResearchToolStep>[] = [
      { id: 'call-1', status: 'failed', input: { query: '新词' }, detail: '工具调用失败' },
      { id: 'search_web:2', status: 'completed', output: { count: 2 }, detail: 'count: 2' },
    ]
    expect(failed).toMatchObject(expected)
    expect(started).toMatchObject([{ id: 'call-1', status: 'running', input: { query: '旧词' } }])
    expect(pair.map((step) => step.status)).toEqual(['running', 'running'])
  })
})

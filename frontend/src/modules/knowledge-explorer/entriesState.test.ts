import { describe, expect, it } from 'vitest'

import {
  createKnowledgeEntriesState,
  knowledgeEntriesReducer,
  type KnowledgeEntriesState,
} from './entriesState'
import type { KnowledgeEntrySummary } from './types'

function entry(id: string): KnowledgeEntrySummary {
  return {
    knowledgeId: id,
    contentVersion: 1,
    title: id,
    category: '分类',
    categoryId: 'category-1',
    dimension: '本体论',
    dimensionId: 'D1',
    directoryPath: [],
    reviewStatus: 'pending',
  }
}

function initialLoading(): KnowledgeEntriesState {
  return knowledgeEntriesReducer(
    createKnowledgeEntriesState(),
    { type: 'START_INITIAL', queryKey: 'query-a' },
  )
}

function readyState(): KnowledgeEntriesState {
  const state = initialLoading()
  return knowledgeEntriesReducer(state, {
    type: 'INITIAL_SUCCESS',
    queryKey: state.queryKey,
    generation: state.generation,
    page: {
      entries: [entry('D1:C001')],
      totalCount: 2,
      nextCursor: 'cursor-2',
    },
  })
}

function appendingState(): KnowledgeEntriesState {
  const state = readyState()
  return knowledgeEntriesReducer(state, {
    type: 'LOAD_MORE',
    queryKey: state.queryKey,
    generation: state.generation,
    cursor: 'cursor-2',
  })
}

describe('knowledge entries reducer', () => {
  it('increments generation for reset and initial start, but not append', () => {
    const initial = initialLoading()
    expect(initial.generation).toBe(1)

    const ready = readyState()
    const appending = knowledgeEntriesReducer(ready, {
      type: 'LOAD_MORE',
      queryKey: ready.queryKey,
      generation: ready.generation,
      cursor: 'cursor-2',
    })

    expect(appending.generation).toBe(ready.generation)
    expect(appending.loadingMore).toBe(true)

    const reset = knowledgeEntriesReducer(appending, {
      type: 'RESET',
      queryKey: 'query-b',
    })
    expect(reset.generation).toBe(appending.generation + 1)

    const retry = knowledgeEntriesReducer(ready, {
      type: 'START_INITIAL',
      queryKey: ready.queryKey,
    })
    expect(retry.generation).toBe(ready.generation + 1)
    expect(retry.entries).toEqual([])
  })

  it('discards stale initial responses and mismatched query keys', () => {
    const state = initialLoading()
    const page = {
      entries: [entry('D1:C001')],
      totalCount: 1,
    }

    expect(knowledgeEntriesReducer(state, {
      type: 'INITIAL_SUCCESS',
      queryKey: state.queryKey,
      generation: state.generation - 1,
      page,
    })).toBe(state)

    expect(knowledgeEntriesReducer(state, {
      type: 'INITIAL_SUCCESS',
      queryKey: 'query-b',
      generation: state.generation,
      page,
    })).toBe(state)

    expect(knowledgeEntriesReducer(state, {
      type: 'INITIAL_FAILURE',
      queryKey: state.queryKey,
      generation: state.generation - 1,
      message: '旧错误',
    })).toBe(state)
  })

  it('discards append responses with stale generation, query, or cursor', () => {
    const state = appendingState()
    const page = {
      entries: [entry('D1:C002')],
      totalCount: 2,
    }

    for (const identity of [
      {
        generation: state.generation - 1,
        queryKey: state.queryKey,
        cursor: 'cursor-2',
      },
      {
        generation: state.generation,
        queryKey: 'query-b',
        cursor: 'cursor-2',
      },
      {
        generation: state.generation,
        queryKey: state.queryKey,
        cursor: 'wrong-cursor',
      },
    ]) {
      expect(knowledgeEntriesReducer(state, {
        type: 'APPEND_SUCCESS',
        ...identity,
        page,
      })).toBe(state)

      expect(knowledgeEntriesReducer(state, {
        type: 'APPEND_FAILURE',
        ...identity,
        message: '旧错误',
      })).toBe(state)
    }
  })

  it('reports first-page failure with an empty list', () => {
    const state = initialLoading()
    const failed = knowledgeEntriesReducer(state, {
      type: 'INITIAL_FAILURE',
      queryKey: state.queryKey,
      generation: state.generation,
      message: '首屏失败',
    })

    expect(failed).toMatchObject({
      status: 'error',
      entries: [],
      totalCount: 0,
      loadedPages: 0,
      error: '首屏失败',
      loadingMore: false,
      loadMoreError: '',
    })
    expect(failed.nextCursor).toBeUndefined()
  })

  it('preserves the loaded list and cursor after append failure', () => {
    const state = appendingState()
    const failed = knowledgeEntriesReducer(state, {
      type: 'APPEND_FAILURE',
      queryKey: state.queryKey,
      generation: state.generation,
      cursor: 'cursor-2',
      message: '追加失败',
    })

    expect(failed.entries).toBe(state.entries)
    expect(failed).toMatchObject({
      status: 'ready',
      totalCount: 2,
      nextCursor: 'cursor-2',
      loadedPages: 1,
      error: '',
      loadingMore: false,
      loadMoreError: '追加失败',
    })

    const retrying = knowledgeEntriesReducer(failed, {
      type: 'LOAD_MORE',
      queryKey: failed.queryKey,
      generation: failed.generation,
      cursor: 'cursor-2',
    })

    expect(retrying.loadingMore).toBe(true)
    expect(retrying.loadMoreError).toBe('')

    const recovered = knowledgeEntriesReducer(retrying, {
      type: 'APPEND_SUCCESS',
      queryKey: retrying.queryKey,
      generation: retrying.generation,
      cursor: 'cursor-2',
      page: {
        entries: [entry('D1:C002')],
        totalCount: 2,
      },
    })

    expect(recovered.entries.map((item) => item.knowledgeId)).toEqual([
      'D1:C001',
      'D1:C002',
    ])
    expect(recovered.loadedPages).toBe(2)
    expect(recovered.loadMoreError).toBe('')
    expect(recovered.nextCursor).toBeUndefined()
  })

  it('marks an empty first page as empty and removes its cursor', () => {
    const state = initialLoading()
    const empty = knowledgeEntriesReducer(state, {
      type: 'INITIAL_SUCCESS',
      queryKey: state.queryKey,
      generation: state.generation,
      page: {
        entries: [],
        totalCount: 0,
        nextCursor: 'ignored-empty-cursor',
      },
    })

    expect(empty.status).toBe('empty')
    expect(empty.entries).toEqual([])
    expect(empty.loadedPages).toBe(1)
    expect(empty.nextCursor).toBeUndefined()
  })

  it('merges the last page, clears its cursor, and rejects duplicates', () => {
    const state = appendingState()
    const action = {
      type: 'APPEND_SUCCESS' as const,
      queryKey: state.queryKey,
      generation: state.generation,
      cursor: 'cursor-2',
      page: {
        entries: [entry('D1:C002')],
        totalCount: 2,
        nextCursor: undefined,
      },
    }

    const completed = knowledgeEntriesReducer(state, action)

    expect(completed.entries).toHaveLength(2)
    expect(completed.loadedPages).toBe(2)
    expect(completed.nextCursor).toBeUndefined()
    expect(completed.loadingMore).toBe(false)
    expect(completed.loadMoreError).toBe('')
    expect(knowledgeEntriesReducer(completed, action)).toBe(completed)
  })

  it('reset clears entries, pagination, and both error layers', () => {
    const state = appendingState()
    const reset = knowledgeEntriesReducer(state, {
      type: 'RESET',
      queryKey: 'query-b',
    })

    expect(reset).toEqual(
      createKnowledgeEntriesState('query-b', state.generation + 1),
    )

    expect(knowledgeEntriesReducer(reset, {
      type: 'APPEND_SUCCESS',
      queryKey: state.queryKey,
      generation: state.generation,
      cursor: 'cursor-2',
      page: {
        entries: [entry('D1:C002')],
        totalCount: 2,
      },
    })).toBe(reset)
  })
})

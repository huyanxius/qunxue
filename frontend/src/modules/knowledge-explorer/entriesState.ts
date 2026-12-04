import type { KnowledgeEntrySummary } from './types'

export type KnowledgeEntriesStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'empty'
  | 'error'

export interface KnowledgeEntriesState {
  queryKey: string
  generation: number
  status: KnowledgeEntriesStatus
  entries: readonly KnowledgeEntrySummary[]
  totalCount: number
  nextCursor?: string
  loadedPages: number
  error: string
  loadingMore: boolean
  loadMoreError: string
}

export interface KnowledgeEntriesPage {
  entries: readonly KnowledgeEntrySummary[]
  totalCount: number
  nextCursor?: string
}

interface ResponseIdentity {
  queryKey: string
  generation: number
}

interface AppendIdentity extends ResponseIdentity {
  cursor: string
}

export type KnowledgeEntriesAction =
  | { type: 'RESET'; queryKey: string }
  | { type: 'START_INITIAL'; queryKey: string }
  | ({
      type: 'INITIAL_SUCCESS'
      page: KnowledgeEntriesPage
    } & ResponseIdentity)
  | ({
      type: 'INITIAL_FAILURE'
      message: string
    } & ResponseIdentity)
  | ({ type: 'LOAD_MORE' } & AppendIdentity)
  | ({
      type: 'APPEND_SUCCESS'
      page: KnowledgeEntriesPage
    } & AppendIdentity)
  | ({
      type: 'APPEND_FAILURE'
      message: string
    } & AppendIdentity)

export function createKnowledgeEntriesState(
  queryKey = '',
  generation = 0,
): KnowledgeEntriesState {
  return {
    queryKey,
    generation,
    status: 'idle',
    entries: [],
    totalCount: 0,
    nextCursor: undefined,
    loadedPages: 0,
    error: '',
    loadingMore: false,
    loadMoreError: '',
  }
}

function matches(
  state: KnowledgeEntriesState,
  action: ResponseIdentity,
): boolean {
  return (
    action.generation === state.generation &&
    action.queryKey === state.queryKey
  )
}

function matchesAppend(
  state: KnowledgeEntriesState,
  action: AppendIdentity,
): boolean {
  return (
    matches(state, action) &&
    action.cursor === state.nextCursor
  )
}

export function knowledgeEntriesReducer(
  state: KnowledgeEntriesState,
  action: KnowledgeEntriesAction,
): KnowledgeEntriesState {
  switch (action.type) {
    case 'RESET':
      return createKnowledgeEntriesState(
        action.queryKey,
        state.generation + 1,
      )

    case 'START_INITIAL':
      return {
        ...createKnowledgeEntriesState(
          action.queryKey,
          state.generation + 1,
        ),
        status: 'loading',
      }

    case 'INITIAL_SUCCESS': {
      if (!matches(state, action) || state.status !== 'loading') {
        return state
      }

      const empty = action.page.entries.length === 0
      return {
        ...state,
        status: empty ? 'empty' : 'ready',
        entries: [...action.page.entries],
        totalCount: action.page.totalCount,
        nextCursor: empty ? undefined : action.page.nextCursor,
        loadedPages: 1,
        error: '',
        loadingMore: false,
        loadMoreError: '',
      }
    }

    case 'INITIAL_FAILURE':
      if (!matches(state, action) || state.status !== 'loading') {
        return state
      }
      return {
        ...state,
        status: 'error',
        entries: [],
        totalCount: 0,
        nextCursor: undefined,
        loadedPages: 0,
        error: action.message,
        loadingMore: false,
        loadMoreError: '',
      }

    case 'LOAD_MORE':
      if (
        !matchesAppend(state, action) ||
        state.status !== 'ready' ||
        state.loadingMore
      ) {
        return state
      }
      return {
        ...state,
        loadingMore: true,
        loadMoreError: '',
      }

    case 'APPEND_SUCCESS':
      if (
        !matchesAppend(state, action) ||
        state.status !== 'ready' ||
        !state.loadingMore
      ) {
        return state
      }
      return {
        ...state,
        entries: [...state.entries, ...action.page.entries],
        totalCount: action.page.totalCount,
        nextCursor: action.page.nextCursor,
        loadedPages: state.loadedPages + 1,
        error: '',
        loadingMore: false,
        loadMoreError: '',
      }

    case 'APPEND_FAILURE':
      if (
        !matchesAppend(state, action) ||
        state.status !== 'ready' ||
        !state.loadingMore
      ) {
        return state
      }
      return {
        ...state,
        status: 'ready',
        loadingMore: false,
        loadMoreError: action.message,
      }
  }
}

export interface KnowledgeUrlState {
  releaseId?: string
  query?: string
  dimensionId?: string
  categoryId?: string
  loadedPages?: number
  returnTo?: string
}

export const MAX_LOADED_PAGES = 50

export function normalizeKnowledgeQuery(
  query: string | undefined,
): string | undefined {
  return query?.trim() || undefined
}

export function knowledgeQueryKey(
  state: Pick<
    KnowledgeUrlState,
    'releaseId' | 'query' | 'dimensionId' | 'categoryId'
  >,
): string {
  return JSON.stringify([
    state.releaseId ?? null,
    normalizeKnowledgeQuery(state.query) ?? null,
    state.dimensionId ?? null,
    state.categoryId ?? null,
  ])
}

export function withKnowledgeQuery(
  state: KnowledgeUrlState,
  query: string | undefined,
): KnowledgeUrlState {
  return {
    ...state,
    query: normalizeKnowledgeQuery(query),
    loadedPages: undefined,
  }
}

export function withKnowledgeDimension(
  state: KnowledgeUrlState,
  dimensionId: string | undefined,
): KnowledgeUrlState {
  return {
    ...state,
    dimensionId,
    categoryId: undefined,
    loadedPages: undefined,
  }
}

export function withKnowledgeCategory(
  state: KnowledgeUrlState,
  dimensionId: string,
  categoryId: string | undefined,
): KnowledgeUrlState {
  return {
    ...state,
    dimensionId,
    categoryId,
    loadedPages: undefined,
  }
}

export function clearKnowledgeFilters(
  state: KnowledgeUrlState,
): KnowledgeUrlState {
  return {
    releaseId: state.releaseId,
    returnTo: state.returnTo,
  }
}

export function withKnowledgeLoadedPages(
  state: KnowledgeUrlState,
  loadedPages: number,
): KnowledgeUrlState {
  const bounded = Number.isNaN(loadedPages)
    ? 1
    : Math.min(MAX_LOADED_PAGES, Math.max(1, Math.trunc(loadedPages)))

  return {
    ...state,
    loadedPages: bounded > 1 ? bounded : undefined,
  }
}

function value(params: URLSearchParams, name: string) {
  return params.get(name)?.trim() || undefined
}

function loadedPages(params: URLSearchParams) {
  const parsed = Number(params.get('loaded_pages'))
  if (
    !Number.isInteger(parsed) ||
    parsed < 1 ||
    parsed > MAX_LOADED_PAGES
  ) {
    return undefined
  }
  return parsed > 1 ? parsed : undefined
}

function researchReturnTo(input: string | undefined) {
  if (!input?.startsWith('/research/')) return undefined
  const target = new URL(input, 'https://qunxue.local')
  if (target.origin !== 'https://qunxue.local') return undefined
  if (!target.pathname.startsWith('/research/')) return undefined
  return `${target.pathname}${target.search}${target.hash}`
}

const graphReturnQueryKeys = new Set([
  'knowledge_release_id',
  'query',
  'center',
  'pending',
])

export function readKnowledgeGraphReturnTo(params: URLSearchParams) {
  const input = value(params, 'return_to')
  if (!input?.startsWith('/') || input.startsWith('//')) return undefined

  try {
    const target = new URL(input, 'https://qunxue.local')
    if (target.origin !== 'https://qunxue.local') return undefined
    if (
      target.pathname !== '/knowledge' &&
      target.pathname !== '/knowledge/graph'
    ) {
      return undefined
    }

    const safeQuery = new URLSearchParams()
    target.searchParams.forEach((queryValue, key) => {
      if (graphReturnQueryKeys.has(key)) {
        safeQuery.append(key, queryValue)
      }
    })

    const query = safeQuery.toString()
    return `${target.pathname}${query ? `?${query}` : ''}`
  } catch {
    return undefined
  }
}

export function readKnowledgeUrlState(
  params: URLSearchParams,
): KnowledgeUrlState {
  return {
    releaseId: value(params, 'knowledge_release_id'),
    query: normalizeKnowledgeQuery(value(params, 'query')),
    dimensionId: value(params, 'dimension_id'),
    categoryId: value(params, 'category_id'),
    loadedPages: loadedPages(params),
    returnTo: researchReturnTo(value(params, 'return_to')),
  }
}

export function writeKnowledgeUrlState(state: KnowledgeUrlState) {
  const params = new URLSearchParams()
  const normalizedPages = withKnowledgeLoadedPages(
    state,
    state.loadedPages ?? 1,
  ).loadedPages

  if (state.releaseId) {
    params.set('knowledge_release_id', state.releaseId)
  }
  if (state.query) params.set('query', state.query)
  if (state.dimensionId) params.set('dimension_id', state.dimensionId)
  if (state.categoryId) params.set('category_id', state.categoryId)
  if (normalizedPages) {
    params.set('loaded_pages', String(normalizedPages))
  }
  if (state.returnTo) params.set('return_to', state.returnTo)

  return params
}

import { describe, expect, it } from 'vitest'

import {
  clearKnowledgeFilters,
  knowledgeQueryKey,
  MAX_LOADED_PAGES,
  normalizeKnowledgeQuery,
  readKnowledgeGraphReturnTo,
  readKnowledgeUrlState,
  withKnowledgeCategory,
  withKnowledgeDimension,
  withKnowledgeLoadedPages,
  withKnowledgeQuery,
  writeKnowledgeUrlState,
  type KnowledgeUrlState,
} from './urlState'

describe('knowledge URL state', () => {
  it('restores a fixed release with query and directory filters', () => {
    const state = readKnowledgeUrlState(new URLSearchParams(
      'knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5&dimension_id=D1&category_id=C001&loaded_pages=3&return_to=%2Fresearch%2Ftask-1%2Fmatch',
    ))

    expect(state).toEqual({
      categoryId: 'C001',
      dimensionId: 'D1',
      loadedPages: 3,
      query: '概念',
      releaseId: 'release-a',
      returnTo: '/research/task-1/match',
    })
    expect(writeKnowledgeUrlState(state).toString()).toBe(
      'knowledge_release_id=release-a&query=%E6%A6%82%E5%BF%B5&dimension_id=D1&category_id=C001&loaded_pages=3&return_to=%2Fresearch%2Ftask-1%2Fmatch',
    )
  })

  it.each([
    '0',
    '-1',
    'not-a-number',
    '1.5',
    String(MAX_LOADED_PAGES + 1),
  ])('drops invalid loaded page count %s', (loadedPages) => {
    const state = readKnowledgeUrlState(
      new URLSearchParams({ loaded_pages: loadedPages }),
    )

    expect(state.loadedPages).toBeUndefined()
  })

  it('accepts the maximum restoration page count', () => {
    expect(readKnowledgeUrlState(new URLSearchParams({
      loaded_pages: String(MAX_LOADED_PAGES),
    })).loadedPages).toBe(MAX_LOADED_PAGES)
  })

  it('does not retain an external return target', () => {
    const state = readKnowledgeUrlState(new URLSearchParams(
      'knowledge_release_id=release-a&return_to=https%3A%2F%2Fexample.test',
    ))

    expect(state.returnTo).toBeUndefined()
  })

  it('restores only safe graph context keys from a knowledge return target', () => {
    const params = new URLSearchParams({
      return_to: '/knowledge/graph?knowledge_release_id=release-a&query=社会&center=D1:C001&pending=1&redirect=https://evil.test',
    })

    expect(readKnowledgeGraphReturnTo(params)).toBe(
      '/knowledge/graph?knowledge_release_id=release-a&query=%E7%A4%BE%E4%BC%9A&center=D1%3AC001&pending=1',
    )
  })

  it.each([
    'https://evil.test/takeover',
    '//evil.test/takeover',
    '/research/task-1/match',
    '/knowledge/D1:C001',
  ])('rejects an unsafe graph return target %s', (returnTo) => {
    expect(readKnowledgeGraphReturnTo(
      new URLSearchParams({ return_to: returnTo }),
    )).toBeUndefined()
  })

  it('normalizes surrounding whitespace and empty queries', () => {
    expect(normalizeKnowledgeQuery('  社会  ')).toBe('社会')
    expect(normalizeKnowledgeQuery(' \n\t ')).toBeUndefined()
    expect(normalizeKnowledgeQuery('')).toBeUndefined()
    expect(normalizeKnowledgeQuery(undefined)).toBeUndefined()
  })

  it('uses normalized query identity without loadedPages or returnTo', () => {
    const first: KnowledgeUrlState = {
      releaseId: 'release-a',
      query: ' 社会 ',
      dimensionId: 'D1',
      categoryId: 'C001',
      loadedPages: 2,
      returnTo: '/research/first',
    }
    const second: KnowledgeUrlState = {
      ...first,
      query: '社会',
      loadedPages: 5,
      returnTo: '/research/second',
    }

    expect(knowledgeQueryKey(first)).toBe(knowledgeQueryKey(second))
    expect(knowledgeQueryKey({ query: ' ' })).toBe(
      knowledgeQueryKey({ query: undefined }),
    )
    expect(knowledgeQueryKey({ query: '' })).toBe(
      knowledgeQueryKey({}),
    )
  })

  it('includes release and directory filters without delimiter collisions', () => {
    const state: KnowledgeUrlState = {
      releaseId: 'release-a',
      query: '社会',
      dimensionId: 'D1',
      categoryId: 'C001',
    }

    for (const changed of [
      { ...state, releaseId: 'release-b' },
      { ...state, query: '结构' },
      { ...state, dimensionId: 'D2' },
      { ...state, categoryId: 'C002' },
    ]) {
      expect(knowledgeQueryKey(changed)).not.toBe(
        knowledgeQueryKey(state),
      )
    }

    expect(knowledgeQueryKey({
      releaseId: 'a|b',
      query: 'c',
    })).not.toBe(knowledgeQueryKey({
      releaseId: 'a',
      query: 'b|c',
    }))
  })

  it('clears restoration pages through all filter updaters without mutation', () => {
    const state: KnowledgeUrlState = {
      releaseId: 'release-a',
      query: '社会',
      dimensionId: 'D1',
      categoryId: 'C001',
      loadedPages: 3,
      returnTo: '/research/task-1/match',
    }
    const original = { ...state }

    expect(withKnowledgeQuery(state, '  结构  ')).toEqual({
      ...state,
      query: '结构',
      loadedPages: undefined,
    })
    expect(withKnowledgeQuery(state, ' ')).toEqual({
      ...state,
      query: undefined,
      loadedPages: undefined,
    })
    expect(withKnowledgeDimension(state, 'D2')).toEqual({
      ...state,
      dimensionId: 'D2',
      categoryId: undefined,
      loadedPages: undefined,
    })
    expect(withKnowledgeDimension(state, undefined)).toEqual({
      ...state,
      dimensionId: undefined,
      categoryId: undefined,
      loadedPages: undefined,
    })
    expect(withKnowledgeCategory(state, 'D2', 'C002')).toEqual({
      ...state,
      dimensionId: 'D2',
      categoryId: 'C002',
      loadedPages: undefined,
    })
    expect(withKnowledgeCategory(state, 'D1', undefined)).toEqual({
      ...state,
      categoryId: undefined,
      loadedPages: undefined,
    })
    expect(clearKnowledgeFilters(state)).toEqual({
      releaseId: 'release-a',
      returnTo: '/research/task-1/match',
    })

    expect(state).toEqual(original)
  })

  it('bounds loaded pages and keeps the other URL fields', () => {
    const state: KnowledgeUrlState = {
      releaseId: 'release-a',
      query: '社会',
      loadedPages: 3,
    }

    for (const count of [-10, 0, 1, Number.NaN]) {
      expect(withKnowledgeLoadedPages(state, count)).toEqual({
        ...state,
        loadedPages: undefined,
      })
    }

    expect(withKnowledgeLoadedPages(state, 2.9)).toEqual({
      ...state,
      loadedPages: 2,
    })
    expect(
      withKnowledgeLoadedPages(state, MAX_LOADED_PAGES + 10)
        .loadedPages,
    ).toBe(MAX_LOADED_PAGES)
    expect(
      withKnowledgeLoadedPages(state, Number.POSITIVE_INFINITY)
        .loadedPages,
    ).toBe(MAX_LOADED_PAGES)

    expect(writeKnowledgeUrlState({
      ...state,
      loadedPages: MAX_LOADED_PAGES + 10,
    }).get('loaded_pages')).toBe(String(MAX_LOADED_PAGES))
    expect(state.loadedPages).toBe(3)
  })
})

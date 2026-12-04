import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  knowledgeListContextKey,
  readKnowledgeListScroll,
  saveKnowledgeListScroll,
} from './listContext'
import type { KnowledgeUrlState } from './urlState'

function createStorage() {
  const values = new Map<string, string>()
  const adapter = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
  }

  return { values, adapter }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('knowledge list context', () => {
  it('normalizes query and excludes pagination and return targets', () => {
    const state: KnowledgeUrlState = {
      releaseId: 'release-a',
      query: '  概念  ',
      dimensionId: 'D1',
      categoryId: 'category-a',
      loadedPages: 3,
      returnTo: '/research/example',
    }

    const key = knowledgeListContextKey(state)

    expect(key).toMatch(/^qunxue:knowledge-scroll:/)
    expect(key).not.toContain('loaded_pages')
    expect(key).not.toContain('return_to')
    expect(key).not.toContain('loadedPages')
    expect(key).not.toContain('returnTo')
    expect(key).not.toContain('/research/example')

    expect(key).toBe(knowledgeListContextKey({
      releaseId: 'release-a',
      query: '概念',
      dimensionId: 'D1',
      categoryId: 'category-a',
      loadedPages: 8,
      returnTo: '/research/another',
    }))

    expect(knowledgeListContextKey({ query: '   ' })).toBe(
      knowledgeListContextKey({}),
    )
  })

  it('shares a scroll slot across loaded page counts without deleting on read', () => {
    const { values, adapter } = createStorage()
    const state: KnowledgeUrlState = {
      releaseId: 'release-a',
      query: '概念',
      loadedPages: 3,
    }

    saveKnowledgeListScroll(state, 864, adapter)

    expect(readKnowledgeListScroll({
      ...state,
      loadedPages: 5,
    }, adapter)).toBe(864)

    expect(readKnowledgeListScroll(state, adapter)).toBe(864)
    expect(values.get(knowledgeListContextKey(state))).toBe('864')
    expect(values.size).toBe(1)
  })

  it('keeps release, query, dimension and category contexts separate', () => {
    const { adapter } = createStorage()
    const state: KnowledgeUrlState = {
      releaseId: 'release-a',
      query: '概念',
      dimensionId: 'D1',
      categoryId: 'category-a',
    }

    saveKnowledgeListScroll(state, 400, adapter)

    for (const other of [
      { ...state, releaseId: 'release-b' },
      { ...state, query: '理论' },
      { ...state, dimensionId: 'D2' },
      { ...state, categoryId: 'category-b' },
    ]) {
      expect(readKnowledgeListScroll(other, adapter)).toBeUndefined()
    }
  })

  it.each([
    null,
    '',
    '   ',
    '-12',
    'NaN',
    'Infinity',
    '-Infinity',
    'not-a-number',
  ])('ignores invalid stored positions: %s', (value) => {
    const adapter = {
      getItem: () => value,
      setItem: () => undefined,
    }

    expect(readKnowledgeListScroll({}, adapter)).toBeUndefined()
  })

  it('accepts zero and finite positive positions and rounds saved positions', () => {
    const { values, adapter } = createStorage()

    saveKnowledgeListScroll({}, 0, adapter)
    expect(readKnowledgeListScroll({}, adapter)).toBe(0)

    saveKnowledgeListScroll({}, 123.6, adapter)
    expect(values.get(knowledgeListContextKey({}))).toBe('124')

    adapter.setItem(knowledgeListContextKey({}), '12.5')
    expect(readKnowledgeListScroll({}, adapter)).toBe(12.5)
  })

  it('does not overwrite valid positions with invalid input', () => {
    const { adapter } = createStorage()

    saveKnowledgeListScroll({}, 120, adapter)

    for (const value of [NaN, Infinity, -Infinity, -1]) {
      saveKnowledgeListScroll({}, value, adapter)
      expect(readKnowledgeListScroll({}, adapter)).toBe(120)
    }
  })

  it('silently handles adapter read and write failures', () => {
    const adapter = {
      getItem: (): string | null => {
        throw new Error('Storage is unavailable')
      },
      setItem: (): void => {
        throw new Error('Quota exceeded')
      },
    }

    expect(() => saveKnowledgeListScroll({}, 200, adapter)).not.toThrow()
    expect(readKnowledgeListScroll({}, adapter)).toBeUndefined()
  })

  it('silently handles an inaccessible sessionStorage getter', () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new Error('SecurityError')
    })

    expect(() => saveKnowledgeListScroll({}, 200)).not.toThrow()
    expect(readKnowledgeListScroll({})).toBeUndefined()
  })

  it('silently handles an unavailable browser environment', () => {
    vi.stubGlobal('window', undefined)

    expect(() => saveKnowledgeListScroll({}, 200)).not.toThrow()
    expect(readKnowledgeListScroll({})).toBeUndefined()
  })
})
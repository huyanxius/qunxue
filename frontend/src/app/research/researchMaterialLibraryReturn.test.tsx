import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PrivateQuerySessionContext } from '../../query/privateQueryKey'
import { ResearchMaterialLibrarySessionProvider } from './ResearchMaterialLibrarySessionProvider'
import {
  emptyResearchMaterialLibraryFilters,
  rememberResearchMaterialLibraryEntry,
  researchMaterialLibraryReturn,
  restoreResearchMaterialLibraryFilters,
  useResearchMaterialLibrarySession,
} from './researchMaterialLibraryReturn'

const source = {
  key: 'library-entry', pathname: '/research/materials', search: '?tab=files&view=interviews', hash: '#prior',
  state: null,
}
const reader = {
  key: 'reader-entry', pathname: '/research/project-a/workspace/materials', search: '?material_id=source-a',
  hash: '', state: null as unknown,
}
const privateFilters = {
  ...emptyResearchMaterialLibraryFilters,
  query: 'private filter', category: 'documents', ownerFilter: 'project-a', sortBy: 'name',
} as const
const href = (location: { pathname: string; search: string; hash: string }) =>
  location.pathname + location.search + location.hash

function mountSession() {
  let store: ReturnType<typeof useResearchMaterialLibrarySession> = null
  function Probe() {
    store = useResearchMaterialLibrarySession()
    return <div data-testid="stable-child" />
  }
  function tree(account: string, session: string) {
    return <PrivateQuerySessionContext.Provider value={{ user: { userId: account }, sessionId: session }}>
      <ResearchMaterialLibrarySessionProvider><Probe /></ResearchMaterialLibrarySessionProvider>
    </PrivateQuerySessionContext.Provider>
  }
  const rendered = render(tree('fixture-account-a', 'fixture-session-a'))
  return {
    getStore: () => store,
    changeOwner: (account: string, session: string) => rendered.rerender(tree(account, session)),
    child: () => rendered.getByTestId('stable-child'),
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('research material library history state', () => {
  it('restores the exact list on POP and keeps a fragment replace on the same reader entry', () => {
    const { getStore } = mountSession()
    window.history.replaceState({ idx: 4, key: source.key }, '', href(source))
    const state = rememberResearchMaterialLibraryEntry(getStore(), source, 'project-a', privateFilters)
    expect(state).toEqual({ researchMaterialLibraryEntry: expect.stringMatching(/^[0-9a-f]{32}$/) })
    window.history.pushState({ idx: 5, key: reader.key, usr: state }, '', href(reader))
    expect(researchMaterialLibraryReturn(getStore(), { ...reader, state }, 'project-a')).toEqual({
      canPop: true, to: href(source), state,
    })
    const fragment = { ...reader, key: 'reader-fragment', search: '?material_id=source-a&parse_id=parse-a&segment_id=fragment-a', state }
    window.history.replaceState({ idx: 5, key: fragment.key, usr: state }, '', href(fragment))
    expect(researchMaterialLibraryReturn(getStore(), fragment, 'project-a')?.canPop).toBe(true)
    expect(restoreResearchMaterialLibraryFilters(getStore(), source)).toEqual(privateFilters)
    expect(JSON.stringify(window.history.state)).not.toContain(privateFilters.query)
    expect(href(fragment)).not.toContain(privateFilters.query)
  })

  it('does not revive the original filters after A → B → the same A', () => {
    const { getStore, changeOwner, child } = mountSession()
    const old = getStore()
    const stableChild = child()
    const state = rememberResearchMaterialLibraryEntry(old, source, 'project-a', privateFilters)
    expect(restoreResearchMaterialLibraryFilters(old, source)).toEqual(privateFilters)
    changeOwner('fixture-account-b', 'fixture-session-b')
    expect(child()).toBe(stableChild)
    expect(restoreResearchMaterialLibraryFilters(getStore(), source)).toBeUndefined()
    expect(researchMaterialLibraryReturn(getStore(), { ...reader, state }, 'project-a')).toBeNull()
    changeOwner('fixture-account-a', 'fixture-session-a')
    expect(getStore()).not.toBe(old)
    expect(child()).toBe(stableChild)
    expect(restoreResearchMaterialLibraryFilters(getStore(), source)).toBeUndefined()
    expect(restoreResearchMaterialLibraryFilters(old, source)).toBeUndefined()
  })

  it('rejects absent, malformed or foreign receipts and matches the exact return URL', () => {
    const { getStore } = mountSession()
    const state = rememberResearchMaterialLibraryEntry(getStore(), source, 'project-a', privateFilters)
    expect(researchMaterialLibraryReturn(getStore(), reader, 'project-a')).toBeNull()
    expect(researchMaterialLibraryReturn(getStore(), { ...reader, state: { researchMaterialLibraryEntry: '/elsewhere' } }, 'project-a')).toBeNull()
    expect(researchMaterialLibraryReturn(getStore(), { ...reader, state: { researchMaterialLibraryEntry: '0'.repeat(32) } }, 'project-a')).toBeNull()
    expect(researchMaterialLibraryReturn(getStore(), { ...reader, pathname: '/research/project-b/workspace/materials', state }, 'project-b')).toBeNull()
    expect(restoreResearchMaterialLibraryFilters(getStore(), { ...source, search: '?tab=projects', state })).toBeUndefined()
    expect(restoreResearchMaterialLibraryFilters(getStore(), { ...source, key: 'other-entry' })).toBeUndefined()
    expect(rememberResearchMaterialLibraryEntry(getStore(), { ...source, search: '?material_id=legacy-redirect' }, 'project-a', privateFilters)).toBeUndefined()
    expect(researchMaterialLibraryReturn(getStore(), { ...reader, state }, 'project-a')?.canPop).toBe(false)
    expect(restoreResearchMaterialLibraryFilters(getStore(), { ...source, key: 'replace-fallback', state })).toEqual(privateFilters)
  })

  it('bounds receipt lifetime and count without persisting a filter', () => {
    const { getStore } = mountSession()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const first = rememberResearchMaterialLibraryEntry(getStore(), source, 'project-a', privateFilters)
    for (let index = 0; index < 16; index += 1) {
      expect(rememberResearchMaterialLibraryEntry(getStore(), { ...source, key: `entry-${index}` }, 'project-a', privateFilters)).toBeDefined()
    }
    expect(getStore()?.size).toBe(16)
    expect(researchMaterialLibraryReturn(getStore(), { ...reader, state: first }, 'project-a')).toBeNull()
    const last = rememberResearchMaterialLibraryEntry(getStore(), source, 'project-a', privateFilters)
    expect(researchMaterialLibraryReturn(getStore(), { ...reader, state: last }, 'project-a')).not.toBeNull()
    clock.mockReturnValue(1000 + 30 * 60 * 1000)
    expect(researchMaterialLibraryReturn(getStore(), { ...reader, state: last }, 'project-a')).toBeNull()
    expect(restoreResearchMaterialLibraryFilters(getStore(), source)).toBeUndefined()
  })
})

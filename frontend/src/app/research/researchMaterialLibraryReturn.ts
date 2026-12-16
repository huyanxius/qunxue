import { createContext, useContext, type MouseEvent } from 'react'
import type { Location } from 'react-router'

export type ResearchMaterialLibraryFilters = Readonly<{
  projectQuery: string
  query: string
  category: 'all' | 'documents' | 'media'
  ownerFilter: string
  sortBy: 'updated' | 'name'
}>

export const emptyResearchMaterialLibraryFilters: ResearchMaterialLibraryFilters = {
  projectQuery: '', query: '', category: 'all', ownerFilter: '', sortBy: 'updated',
}

type Route = Pick<Location, 'key' | 'pathname' | 'search' | 'hash' | 'state'>
type OpaqueLibraryState = Readonly<{ researchMaterialLibraryEntry: string }>
type Receipt = Readonly<{
  sourceKey: string
  expiresAt: number
  to: string
  taskId: string
  historyIndex: number | null
  state: OpaqueLibraryState
  filters: ResearchMaterialLibraryFilters
}>

export type ResearchMaterialLibraryReceiptStore = Map<string, Receipt>

const libraryPath = '/research/materials'
const receiptLimit = 16
const receiptLifetime = 30 * 60 * 1000
export const ResearchMaterialLibrarySessionContext = createContext<ResearchMaterialLibraryReceiptStore | null>(null)

export function useResearchMaterialLibrarySession() {
  return useContext(ResearchMaterialLibrarySessionContext)
}

function locationHref(location: Route) {
  return `${location.pathname}${location.search}${location.hash}`
}

function isEntryKey(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
}

function token(state: unknown) {
  if (!state || typeof state !== 'object' || !('researchMaterialLibraryEntry' in state)) return null
  const value = state.researchMaterialLibraryEntry
  return isEntryKey(value) ? value : null
}

function browserHistoryIndex(location: Route) {
  if (typeof window === 'undefined' || !window.history.state) return null
  if (locationHref(location) !== `${window.location.pathname}${window.location.search}${window.location.hash}`) return null
  const { key, idx } = window.history.state
  // A fresh BrowserRouter entry has no stored key until it is first replaced or pushed.
  return (key ?? 'default') === location.key && Number.isSafeInteger(idx) && idx >= 0 ? idx as number : null
}

export function isPlainResearchLibraryClick(event: MouseEvent<HTMLAnchorElement>) {
  const target = event.currentTarget.target
  return event.button === 0 && (!target || target === '_self')
    && !event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
}

export function rememberResearchMaterialLibraryEntry(
  store: ResearchMaterialLibraryReceiptStore | null, source: Route, taskId: string, filters: ResearchMaterialLibraryFilters,
): OpaqueLibraryState | undefined {
  if (!store || source.pathname !== libraryPath || !taskId || new URLSearchParams(source.search).has('material_id')) return
  const now = Date.now()
  for (const [key, receipt] of store) {
    if (receipt.expiresAt <= now) store.delete(key)
  }
  const key = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  const state = { researchMaterialLibraryEntry: key }
  // History gets just the opaque token; filters never go into a URL or storage.
  store.set(key, { sourceKey: source.key, to: locationHref(source), taskId, historyIndex: browserHistoryIndex(source), state, filters: { ...filters }, expiresAt: now + receiptLifetime })
  if (store.size > receiptLimit) {
    const oldest = store.keys().next()
    if (!oldest.done) store.delete(oldest.value)
  }
  return state
}

export function restoreResearchMaterialLibraryFilters(store: ResearchMaterialLibraryReceiptStore | null, location: Route) {
  if (!store || location.pathname !== libraryPath) return
  const now = Date.now()
  const to = locationHref(location)
  const returnToken = token(location.state)
  const returned = returnToken ? store.get(returnToken) : undefined
  if (returned?.to === to && returned.expiresAt > now) return returned.filters
  return [...store.values()].findLast((item) =>
    item.expiresAt > now && item.sourceKey === location.key && item.to === to,
  )?.filters
}

export function researchMaterialLibraryReturn(store: ResearchMaterialLibraryReceiptStore | null, location: Route, taskId: string) {
  if (!store || !taskId || !new URLSearchParams(location.search).get('material_id')) return null
  if (location.pathname !== `/research/${encodeURIComponent(taskId)}/workspace/materials`) return null
  const returnToken = token(location.state)
  if (!returnToken) return null
  const found = store.get(returnToken)
  if (!found || found.taskId !== taskId || found.expiresAt <= Date.now()) return null
  const historyIndex = browserHistoryIndex(location)
  // If adjacency is unknown, replace into the validated library URL instead of popping elsewhere.
  const canPop = found.historyIndex !== null && historyIndex === found.historyIndex + 1
  return { to: found.to, state: found.state, canPop }
}

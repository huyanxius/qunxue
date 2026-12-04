import { createContext } from 'react'

type ExportKind = 'markdown' | 'docx' | 'pdf' | 'audit'
type ExportRenderFailure = 'docxFailed' | 'bibliographyFailed'
export type ExportRequestFailure = Readonly<{
  kind: 'versionUnavailable' | 'requestFailed'
  requestId: string | null
  visit: symbol
}>
type ExportOwner = Readonly<{ principal: string; taskId: string; documentId: string }>
type ExportTicket = Readonly<{ owner: ExportOwner; key: string; token: symbol }>
type ExportState = Readonly<{
  working: boolean
  docxFailed: boolean
  bibliographyFailed: boolean
  exportFailure: ExportRequestFailure | null
}>

export const idleDocumentExport: ExportState = { working: false, docxFailed: false, bibliographyFailed: false, exportFailure: null }

function keyFor(owner: ExportOwner) {
  return JSON.stringify([owner.principal, owner.taskId, owner.documentId])
}

export function createResearchDocumentExportRuntime() {
  let principal: string | null = null
  let generation = 0
  const listeners = new Set<() => void>()
  const statuses = new Map<string, ExportState>()
  const tickets = new Map<string, symbol>()
  const notify = () => {
    generation++
    listeners.forEach(listener => listener())
  }
  const owns = (ticket: ExportTicket) => principal === ticket.owner.principal && tickets.get(ticket.key) === ticket.token
  return {
    activate(next: string | null) {
      if (principal === next) return
      principal = next
      statuses.clear()
      tickets.clear()
      notify()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    snapshot: () => generation,
    status(owner: ExportOwner | null) {
      return owner && owner.principal === principal ? statuses.get(keyFor(owner)) ?? idleDocumentExport : idleDocumentExport
    },
    begin(owner: ExportOwner, kind: ExportKind): ExportTicket | null {
      const key = keyFor(owner)
      if (principal !== owner.principal || tickets.has(key)) return null
      const ticket = { owner, key, token: Symbol() }
      const previous = statuses.get(key) ?? idleDocumentExport
      tickets.set(key, ticket.token)
      statuses.set(key, {
        working: true,
        docxFailed: kind === 'docx' ? false : previous.docxFailed,
        bibliographyFailed: kind === 'docx' || kind === 'pdf' ? false : previous.bibliographyFailed,
        exportFailure: null,
      })
      notify()
      return ticket
    },
    owns,
    fail(ticket: ExportTicket, reason: ExportRenderFailure) {
      const state = statuses.get(ticket.key)
      if (!owns(ticket) || !state) return
      statuses.set(ticket.key, { ...state, [reason]: true })
      notify()
    },
    failRequest(ticket: ExportTicket, exportFailure: ExportRequestFailure) {
      const state = statuses.get(ticket.key)
      if (!owns(ticket) || !state) return
      statuses.set(ticket.key, { ...state, exportFailure })
      notify()
    },
    finish(ticket: ExportTicket) {
      const state = statuses.get(ticket.key)
      if (!owns(ticket) || !state) return
      tickets.delete(ticket.key)
      if (state.docxFailed || state.bibliographyFailed || state.exportFailure) {
        statuses.set(ticket.key, { ...state, working: false })
      } else statuses.delete(ticket.key)
      notify()
    },
  }
}

export const ResearchDocumentExportContext = createContext<ReturnType<typeof createResearchDocumentExportRuntime> | null>(null)

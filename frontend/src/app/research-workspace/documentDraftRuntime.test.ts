import { beforeEach, expect, it } from 'vitest'

import { createDocumentDraftRuntime, type DocumentDraftScope, draftPrincipal } from './documentDraftRuntime'

const principal = draftPrincipal('account', 'session-a')
const scope = { principal, taskId: 'task-a', documentId: 'document-a', sectionId: 'section-a' }
const base = { revisionId: 'r3', version: 3 }
const saved = { revisionId: 'r4', version: 4 }
const editor = Symbol()
let runtime: ReturnType<typeof createDocumentDraftRuntime>
beforeEach(() => {
  runtime = createDocumentDraftRuntime()
  runtime.activate(principal)
})

it('isolates sections, documents, tasks, authenticated sessions, and tab runtimes', () => {
  runtime.capture(scope, base, '研究草案', editor)
  expect(runtime.read(scope)?.content).toBe('研究草案')
  for (const diff of [
    { taskId: 'task-b' }, { documentId: 'document-b' }, { sectionId: 'section-b' },
    { principal: draftPrincipal('account', 'session-b') }, { principal: draftPrincipal('different', 'session-a') },
  ]) {
    expect(runtime.read({ ...scope, ...diff })).toBeUndefined()
  }
  expect(runtime.list(principal, scope.taskId, 'document-b')).toEqual([])
  const otherTab = createDocumentDraftRuntime()
  otherTab.activate(principal)
  expect(otherTab.read(scope)).toBeUndefined()
})

it('hides temporary auth errors and clears previous scope on established sign-out or session change', () => {
  runtime.capture(scope, base, '研究草案', editor)
  runtime.activate(null, true)
  expect(runtime.read(scope)).toBeUndefined()
  expect(runtime.hasDrafts()).toBe(true)
  runtime.activate(principal)
  expect(runtime.read(scope)?.content).toBe('研究草案')
  const sessionB = draftPrincipal('account', 'session-b')
  runtime.activate(sessionB)
  expect(runtime.read(scope)).toBeUndefined()
  expect(runtime.hasDrafts()).toBe(false)
  runtime.capture({ ...scope, principal: sessionB }, base, '新草案', editor)
  runtime.invalidate(principal)
  expect(runtime.hasDrafts()).toBe(true)
  runtime.activate(null)
  expect(runtime.hasDrafts()).toBe(false)
})

it('binds a successful reply to the originating edit and keeps later edits on their known continuation', () => {
  runtime.capture(scope, base, 'first edit', editor)
  const sent = runtime.read(scope)!
  runtime.capture(scope, base, 'second edit', editor)
  runtime.acknowledge(sent, saved, 'first edit')
  const remaining = runtime.read(scope)!
  expect(remaining).toMatchObject({ base: saved, content: 'second edit' })
  expect(remaining.sequence).toBeGreaterThan(sent.sequence)
  runtime.acknowledge(sent, saved, 'first edit')
  expect(runtime.read(scope)).toBe(remaining)
  runtime.acknowledge(remaining, { revisionId: 'r5', version: 5 }, 'second edit')
  expect(runtime.hasDrafts()).toBe(false)
})

it('does not clear or rebase on stale/incorrect replies or another mounted editor', () => {
  runtime.capture(scope, base, 'first edit', editor)
  const sent = runtime.read(scope)!
  runtime.acknowledge(sent, saved, 'different content')
  runtime.acknowledge(sent, { revisionId: 'other-r3', version: 3 }, 'first edit')
  expect(runtime.read(scope)).toBe(sent)
  runtime.capture(scope, base, 'from other editor', Symbol())
  const remaining = runtime.read(scope)
  runtime.acknowledge(sent, saved, 'first edit')
  runtime.discard(sent)
  expect(runtime.read(scope)).toBe(remaining)
})

it('retains drafts in other sections when clearing an acknowledged edit', () => {
  const otherScope: DocumentDraftScope = { ...scope, sectionId: 'section-b' }
  runtime.capture(scope, base, 'first section', editor)
  runtime.capture(otherScope, base, 'second section', editor)
  runtime.acknowledge(runtime.read(scope)!, saved, 'first section')
  expect(runtime.read(scope)).toBeUndefined()
  expect(runtime.read(otherScope)?.content).toBe('second section')
})

it('does not notify app consumers on every input while retaining the latest text synchronously', () => {
  let updates = 0
  const off = runtime.subscribe(() => { updates++ })
  const longSection = '社会学实证研究。'.repeat(5000)
  runtime.capture(scope, base, longSection, editor)
  for (let i = 1; i <= 100; i++) runtime.capture(scope, base, longSection + i, editor)
  expect(runtime.read(scope)?.content).toBe(longSection + '100')
  expect(updates).toBe(1)
  runtime.discard(runtime.read(scope)!)
  expect(updates).toBe(2)
  off()
})

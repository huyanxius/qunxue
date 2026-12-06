// @vitest-environment node

import { readFileSync } from 'node:fs'
import { parse, walk } from 'css-tree'
import { parse as postcssParse } from 'postcss'
import { expect, it } from 'vitest'

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

function selectors(source: string) {
  const classes = new Set<string>()
  postcssParse(source).walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && rule.parent.name === 'keyframes') return
    walk(parse(rule.selector, { context: 'selectorList' }), {
      visit: 'ClassSelector',
      enter(node) { classes.add(node.name) },
    })
  })
  return classes
}

const route = selectors(read('./new-research-intake.css'))
const agent = new Set([
  ...selectors(read('./new-research-workspace.css')),
  ...selectors(read('./agent-conversation-history.css')),
])

it('keeps route layout and intake styles outside the shared conversation stylesheet', () => {
  const page = read('./NewResearchWorkspacePage.tsx')
  const conversation = read('./ResearchAgentConversationPage.tsx')
  expect(page).toContain("import './new-research-intake.css'")
  expect(page).not.toContain("import './new-research-workspace.css'")
  expect(conversation).toContain("import './new-research-workspace.css'")
  expect(conversation).toContain("import './agent-conversation-history.css'")
  expect(conversation).not.toContain("import './new-research-intake.css'")
  for (const name of [
    'new-research__workspace', 'new-research__map-column', 'new-research__entry-actions',
    'new-research__material-recovery', 'new-research__resize-handle',
    'new-research__start-actions', 'new-research__material-source',
  ]) {
    expect(route.has(name), name).toBe(true)
    expect(agent.has(name), name).toBe(false)
  }
  for (const name of [
    'new-research__transcript', 'new-research__markdown', 'new-research__history',
    'new-research__composer', 'new-research__basis',
  ]) {
    expect(agent.has(name), name).toBe(true)
    expect(route.has(name), name).toBe(false)
  }
})

it('does not re-emit selectors for the superseded status, empty and composer surfaces', () => {
  for (const name of [
    'new-research__agent-heading', 'new-research__agent-status',
    'new-research__agent-status-dot', 'new-research__empty-conversation',
    'new-research__starter-list', 'new-research__thinking',
    'new-research__trace-mark', 'new-research__trace-dot',
    'new-research__composer-footer', 'research-agent-sidebar__composer',
    'research-agent-sidebar__send',
  ]) {
    expect(route.has(name) || agent.has(name), name).toBe(false)
  }
})

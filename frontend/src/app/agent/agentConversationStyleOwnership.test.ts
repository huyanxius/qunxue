// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { parse, walk } from 'css-tree'
import { parse as postcssParse } from 'postcss'
import { expect, it } from 'vitest'

const owner = './agent-conversation-history.css'
const shared = ['./research-agent-page.css', './research-agent-conversation.css', './new-research-workspace.css', owner]
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

function inventory(file: string) {
  const css = postcssParse(read(file))
  const names = new Set<string>()
  const keys = new Set<string>()
  css.walkAtRules('keyframes', (node) => { keys.add(node.params) })
  css.walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && rule.parent.name === 'keyframes') return
    walk(parse(rule.selector, { context: 'selectorList' }), {
      visit: 'ClassSelector',
      enter(node) { names.add(node.name) },
    })
  })
  return { names, keys }
}

it('gives desktop, portaled and mobile history one shared Agent stylesheet', () => {
  const host = read('./ResearchAgentConversationPage.tsx')
  expect(host).toContain("import './agent-conversation-history.css'")
  expect(read('./ResearchAgentPage.tsx')).not.toContain('.css')
  expect(read('./ProjectConversationList.tsx')).not.toContain('.css')
  expect(existsSync(new URL('./project-conversation-list.css', import.meta.url))).toBe(false)
  for (const name of [
    'agent-conversation-history', 'agent-conversation-history__popover',
    'project-conversation-list', 'new-research__history', 'new-research__history-search',
  ]) {
    expect(shared.filter((file) => inventory(file).names.has(name)), name).toEqual([owner])
  }
  for (const key of ['agent-conversation-popover-in', 'new-research-history-in']) {
    expect(shared.filter((file) => inventory(file).keys.has(key)), key).toEqual([owner])
  }
})

it('keeps superseded conversation presentation out of every Agent stylesheet', () => {
  for (const file of shared) {
    const css = inventory(file)
    for (const name of [
      'research-agent-page__heading', 'research-agent-page__turn-group', 'research-agent-page__composer',
      'research-agent-page__send', 'agent-markdown', 'agent-citations', 'agent-inline-error',
      'agent-tool-trace', 'agent-response-status', 'agent-conversation-history__list',
      'new-research__agent-status', 'new-research__thinking', 'research-agent-composer__uploading',
    ]) expect(css.names.has(name), file + " " + name).toBe(false)
    for (const key of ['agent-spin', 'agent-tool-pulse']) expect(css.keys.has(key), file + " " + key).toBe(false)
    expect(read(file)).not.toMatch(/var\(--(?:sans|serif)(?=[,)])/)
    expect(read(file)).not.toMatch(/\.new-research__history-list\s*>\s*(?:p|button)/)
  }
})

it('does not bring back the shadowed standalone transcript layout', () => {
  const css = postcssParse(read('./research-agent-page.css'))
  const declarations: string[] = []
  css.walkRules('.research-agent-page__transcript', (rule) => {
    rule.walkDecls((node) => { declarations.push(node.prop + ':' + node.value) })
  })
  expect(declarations).toEqual(['display:grid'])
})

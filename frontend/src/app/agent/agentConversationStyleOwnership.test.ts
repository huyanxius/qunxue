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

it('keeps Agent rail color, type and control geometry on shared roles', () => {
  const rail = '../research-workspace/research-context-rail.css'
  for (const file of [owner, rail, '../../ui/rail-controls.css']) {
    postcssParse(read(file)).walkDecls(({ prop, value }) => {
      expect(value, file + ' ' + prop).not.toMatch(/var\(--(?:app-|serif|sans)|light-dark\(|\brgba?\(/)
      if (prop === 'font-size') expect(value, file).toMatch(/^var\(--qx-/)
      if (prop === 'border-radius') expect(value, file).not.toMatch(/\dpx/)
    })
  }

  const titles = new Map<string, string>()
  postcssParse(read(owner)).walkRules('.project-conversation-list h3', (rule) => {
    rule.walkDecls(({ prop, value }) => { titles.set(prop, value) })
  })
  expect(titles.get('color')).toBe('var(--qx-color-muted)')
  expect(titles.has('opacity')).toBe(false)

  const headings = new Map<string, string>()
  const sectionTitle = '.research-context-rail--sections .research-context-rail__sections > .research-context-rail__section-head'
  postcssParse(read(rail)).walkRules(sectionTitle, (rule) => {
    rule.walkDecls(({ prop, value }) => { headings.set(prop, value) })
  })
  expect(headings.get('--rail-row-height')).toContain('var(--qx-rail-section-height)')
  expect(headings.get('min-height')).toBe('var(--rail-row-height)')
  expect(headings.get('top')).toContain('var(--rail-row-height)')
  expect(headings.get('top')).toContain('var(--rail-sticky-index')
})

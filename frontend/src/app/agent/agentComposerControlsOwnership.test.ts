// @vitest-environment node
import { readFileSync } from 'node:fs'
import { parse, walk } from 'css-tree'
import { parse as postcssParse } from 'postcss'
import { expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const shared = '../../ui/composer-controls.css'
const owner = postcssParse(read(shared))
const host = postcssParse(read('./research-agent-conversation.css'))

function classes(css: typeof owner) {
  const result = new Set<string>()
  css.walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && rule.parent.name === 'keyframes') return
    walk(parse(rule.selector, { context: 'selectorList' }), {
      visit: 'ClassSelector',
      enter(node) { result.add(node.name) },
    })
  })
  return result
}

it('loads one set of controls for the shared conversation, including its project dialog', () => {
  const links: string[] = []
  host.walkAtRules('import', (rule) => { links.push(rule.params.replace(/['"]/g, '')) })
  expect(links.filter((link) => link === shared)).toEqual([shared])
  const conversation = read('./ResearchAgentConversationPage.tsx')
  expect(conversation).toContain("import './research-agent-conversation.css'")
  expect(conversation).toContain('<ProjectScopeMenu ')
  for (const path of ['./ResearchAgentPage.tsx', './NewResearchWorkspacePage.tsx']) {
    expect(read(path)).toContain('<ResearchAgentConversationPage')
  }

  const ui = classes(owner)
  const routes = [host, ...['./research-agent-page.css', './new-research-workspace.css', '../../styles/mobile.css']
    .map((path) => postcssParse(read(path)))].map(classes)
  for (const control of [
    'attachment', 'add', 'web-search', 'material-menu', 'mode-button', 'mode-menu',
    'mode-copy', 'send', 'project-button', 'project-menu', 'project-options',
  ]) {
    const name = 'research-agent-composer__' + control
    expect(ui.has(name), name).toBe(true)
    expect(routes.some((route) => route.has(name)), name).toBe(false)
  }
})

it('never sends shared controls back through legacy aliases or local focus literals', () => {
  const rings: string[] = []
  const gaps: string[] = []
  const roles = new Map<string, string>()
  owner.walkDecls((decl) => {
    expect(decl.value).not.toMatch(/var\(--(?:app-|research-)/)
    if (decl.prop.startsWith('--qx-composer-')) roles.set(decl.prop, decl.value)
    if (decl.prop === 'outline') rings.push(decl.value)
    if (decl.prop === 'outline-offset') gaps.push(decl.value)
    if (decl.prop === 'font-size') expect(decl.value).toMatch(/^var\(--qx-text-/)
  })
  for (const file of ['./research-agent-conversation.css', '../../styles/mobile.css', './new-research-workspace.css']) {
    postcssParse(read(file)).walkDecls((decl) => {
      expect(decl.prop, file).not.toMatch(/^--qx-composer-/)
    })
  }
  expect(rings).toEqual(['var(--qx-composer-focus-width) solid var(--qx-composer-focus)'])
  expect(gaps).toContain('var(--qx-composer-focus-offset)')
  expect(gaps).toContain('calc(-1 * var(--qx-composer-focus-width))')
  for (const role of ['width', 'offset']) {
    expect(roles.get('--qx-composer-focus-' + role)).toBe(
      'var(--qx-focus-' + role + ', var(--ui-qunxue-focus-' + role + '))',
    )
  }
})

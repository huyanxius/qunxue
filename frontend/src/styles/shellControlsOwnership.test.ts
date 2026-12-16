// @vitest-environment node
import { readFileSync } from 'node:fs'
import { parse, type Root } from 'postcss'
import { expect, it } from 'vitest'

// The chrome is mounted by PageShell in both desktop and narrow views.
// app.css owns its theme; mobile.css still owns drawer geometry and touch targets.
const readSheet = (path: string) => parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const app = readSheet('./app.css')

function defaults(sheet: Root, selector: string, property: string) {
  const values: string[] = []
  sheet.walkRules((rule) => {
    if (rule.parent !== sheet || !rule.selectors.includes(selector)) return
    rule.walkDecls(property, ({ value }) => { values.push(value) })
  })
  return values
}

// Every selector arm starts inside one of the actual shell controls. Sibling
// combinators can escape that subtree, even when the left hand side is local.
// Keep this contract specific to this file: page and root styles aren't controls.
const controlOwner = /^\.(?:desktop-rail(?:__[\w-]+|--collapsed)|desktop-navigation|mobile-navigation|navigation-icon|wordmark|product-mark|skip-link|network-status-notice)(?=$|[\s.:>[#])/

function outsideControls(sheet: Root) {
  const leaks: string[] = []
  sheet.walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && rule.parent.name === 'keyframes') return
    for (const selector of rule.selectors) {
      const local = selector.replace(/^\.app-frame--rail-collapsed\s+/, '')
      if (!controlOwner.test(local) || /[+~]/.test(local)) leaks.push(selector)
    }
  })
  return leaks
}

it('keeps every shell selector local, including lists and conditional rules', () => {
  const controls = readSheet('../ui/shell-controls.css')
  expect(outsideControls(controls)).toEqual([])
  const example = parse('table { color: var(--qx-color-ink) }')
  expect(outsideControls(example)).toEqual(['table'])
  const mixed = parse('@media (max-width: 760px) { .desktop-navigation a, th, .skip-link + aside { color: inherit } }')
  expect(outsideControls(mixed)).toEqual(['th', '.skip-link + aside'])
})

it('loads one unlayered shell control owner instead of competing desktop defaults', () => {
  const imports: string[] = []
  app.walkAtRules('import', (rule) => { imports.push(rule.params) })
  expect(imports.filter((path) => path.includes('shell-controls.css')))
    .toEqual(["'../ui/shell-controls.css'"])
  for (const selector of ['.skip-link', '.desktop-navigation a', '.desktop-rail__avatar',
    '.desktop-rail__notification-tabs button', '.network-status-notice']) {
    expect(defaults(app, selector, 'color'), selector).toEqual([])
  }
})

it('uses semantic colors and geometry at the point of consumption, including in the drawer', () => {
  const controls = readSheet('../ui/shell-controls.css')
  const slots = [
    ['.desktop-navigation a', 'color', '--qx-color-ink-soft'],
    ['.desktop-navigation a', 'border-radius', '--qx-radius-compact'],
    ['.desktop-navigation a:hover', 'background', '--qx-shell-hover'],
    ['.desktop-rail__account > button:hover', 'background', '--qx-shell-hover'],
    ['.desktop-rail__avatar', 'width', '--qx-avatar-size'],
    ['.desktop-rail__avatar', 'height', '--qx-avatar-size'],
    ['.desktop-rail__notification-panel', 'border-radius', '--qx-radius-surface'],
    ['.desktop-rail__notification-tabs button', 'border-radius', '--qx-radius-compact'],
    ['.desktop-rail__notification-item time', 'color', '--qx-color-muted'],
    ['.network-status-notice', 'color', '--qx-color-ink-soft'],
    ['.network-status-notice', 'background', '--qx-color-canvas'],
    ['.skip-link', 'font-size', '--qx-text-meta'],
    ['.network-status-notice', 'font-size', '--qx-text-meta'],
  ]
  for (const [selector, property, role] of slots) {
    expect(defaults(controls, selector, property), selector + ' ' + property).toEqual(['var(' + role + ')'])
  }
  controls.walkDecls(({ prop, value }) => {
    expect(value, prop).not.toMatch(/var\(\s*--(?:app-|radius-)|light-dark\(|#[a-f\d]{3,8}\b/i)
    if (prop === 'font-size') expect(value).toMatch(/^var\(--qx-text-/)
    if (prop === 'border-radius') expect(value).toMatch(/^(?:50%|var\(--qx-)/)
    for (const [role] of value.matchAll(/--qx-shell-[\w-]+/g)) {
      expect(defaults(app, '.app-frame', role), role).toHaveLength(1)
    }
  })
})

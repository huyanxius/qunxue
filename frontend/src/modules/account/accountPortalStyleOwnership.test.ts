// @vitest-environment node
import { readFileSync } from 'node:fs'
import { parse as parseSelector, walk } from 'css-tree'
import { parse, type Root } from 'postcss'
import { expect, it } from 'vitest'

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
const layout = parse(read('./account.css'))
const controls = parse(read('../../ui/portal-controls.css'))

function slots(sheet: Root, selector: string, property: string) {
  const result: string[] = []
  sheet.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return
    rule.walkDecls(property, (decl) => { result.push(decl.value) })
  })
  return result
}

it('shares one control skin across login, registration and password recovery', () => {
  expect(read('./AccountPages.tsx')).toContain("import './account.css'")
  expect(layout.first).toMatchObject({ type: 'atrule', name: 'import', params: "'../../ui/portal-controls.css'" })
  for (const [selector, property, token] of [
    ['.account-form input', 'background', '--qx-portal-field'],
    ['.account-form input:focus-visible', 'border-color', '--qx-portal-focus'],
    ['.account-form input:-webkit-autofill', '-webkit-text-fill-color', '--qx-portal-ink'],
    ['.account-primary', 'background', '--qx-portal-ink'],
    ['.account-error', 'background', '--qx-color-danger-soft'],
    ['.account-notice', 'background', '--qx-portal-notice-soft'],
    ['.account-switch a', 'color', '--qx-portal-link'],
  ]) {
    expect(slots(controls, selector, property), selector).toEqual(['var(' + token + ')'])
    expect(slots(layout, selector, property), selector).toEqual([])
  }
  for (const selector of ['.account-form input', '.account-primary', '.account-error', '.account-notice']) {
    expect(slots(controls, selector, 'border-radius'), selector).toEqual(['var(--qx-radius-control)'])
  }
})

it('keeps portal paints and type in the theme, without retired research-list selectors', () => {
  for (const sheet of [layout, controls]) {
    sheet.walkRules((rule) => {
      if (rule.parent?.type === 'atrule' && rule.parent.name === 'keyframes') return
      walk(parseSelector(rule.selector, { context: 'selectorList' }), {
        visit: 'ClassSelector',
        enter(node) { expect(node.name, rule.selector).toMatch(/^account-/) },
      })
    })
    sheet.walkDecls((decl) => {
      expect(decl.value, decl.toString()).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|light-dark)\(|var\(--(?!qx-)/i)
      if (decl.prop === 'font-size') expect(decl.value).toMatch(/^var\(--qx-text-/)
    })
  }
})

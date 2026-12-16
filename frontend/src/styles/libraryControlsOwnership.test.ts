import { readFileSync } from 'node:fs'
import { parse, type Root, type Rule } from 'postcss'
import { describe, expect, it } from 'vitest'

function sheet(path: string) {
  return parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
}

const controls = sheet('../ui/library-controls.css')
const hub = sheet('../app/research/research-materials-workbench.css')
const panel = sheet('../app/research/research-memory-panel.css')
const coursesAndHub = sheet('../app/research/research-materials-page.css')

function owners(css: Root, selector: string, property: string) {
  const rules: Rule[] = []
  css.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return
    rule.walkDecls(property, () => { rules.push(rule) })
  })
  return rules
}

function value(css: Root, selector: string, property: string) {
  const rules = owners(css, selector, property)
  expect(rules, selector + ' ' + property).toHaveLength(1)
  let result = ''
  rules[0].walkDecls(property, (declaration) => { result = declaration.value })
  return result
}

describe('Research library control ownership', () => {
  it('loads controls only via the materials workbench and not via its course compatibility sheet', () => {
    const imports = (root: Root) => {
      const matches: string[] = []
      root.walkAtRules('import', (rule) => {
        if (rule.params.includes('/library-controls.css')) matches.push(rule.params)
      })
      return matches
    }
    expect(imports(hub)).toHaveLength(1)
    for (const root of [panel, coursesAndHub, sheet('./theme.css')]) expect(imports(root)).toEqual([])
    controls.walkRules((rule) => {
      for (const selector of rule.selectors) {
        expect(selector).toMatch(/^\.(research-hub-scene\s|research-hub__(tabs|filters)\b|research-memory\b|research-memory__\w+|research-materials-page__upload\b)/)
      }
    })
  })

  it('gives project files and both memory scopes a single filter and primary-action paint owner', () => {
    const shared = (a: string, b: string, property: string) => {
      const aRules = owners(controls, a, property)
      expect(aRules).toHaveLength(1)
      expect(aRules[0].selectors).toContain(b)
      for (const root of [hub, panel]) {
        expect(owners(root, a, property)).toHaveLength(0)
        expect(owners(root, b, property)).toHaveLength(0)
      }
    }
    shared('.research-hub__filters', '.research-memory__filters', 'font-size')
    shared('.research-hub__filters select', '.research-memory__filters select', 'color')
    shared('.research-materials-page__upload button', '.research-memory button.research-memory__primary', 'background')
  })

  it('drives the focus ring and both switch states from theme roles', () => {
    const tab = '.research-hub-scene .research-hub__tabs button:focus-visible'
    const toggle = ".research-memory__settings [role='switch']"
    expect(value(controls, tab, 'outline')).toContain('var(--qx-color-accent)')
    expect(owners(controls, tab, 'outline')[0].selectors).toContain('.research-hub-scene .research-hub__search:focus-within')
    expect(value(controls, toggle, 'width')).toBe('44px')
    expect(value(controls, toggle, 'height')).toBe('44px')
    expect(value(controls, toggle + '::before', 'width')).toBe('34px')
    expect(value(controls, toggle + '::before', 'height')).toBe('20px')
    expect(value(controls, toggle + '::after', 'background')).toBe('var(--qx-color-muted)')
    expect(value(controls, toggle + "[aria-checked='true']::after", 'background')).toBe('var(--qx-color-on-accent)')
    expect(value(controls, toggle + "[aria-checked='true']::after", 'transform')).toMatch(/translateX/)
    expect(owners(panel, toggle, 'background')).toHaveLength(0)
  })

  it('does not reintroduce inherited app aliases, fixed type or local control colors', () => {
    for (const root of [controls, hub, panel]) {
      root.walkDecls((declaration) => {
        expect(declaration.value).not.toMatch(/var\(\s*--(?:app-|sans\b|serif\b)/)
        if (['font', 'font-size'].includes(declaration.prop)) expect(declaration.value).not.toMatch(/\d+px/)
        if (root === controls) expect(declaration.value).not.toMatch(/#[a-f\d]{3,8}\b|\brgba?\(/i)
      })
    }
  })
})

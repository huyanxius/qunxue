// @vitest-environment node

import { globSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generate, ident, parse as parseCSS, walk } from 'css-tree'
import { parse, type Declaration, type Rule } from 'postcss'
import { expect, it } from 'vitest'

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sheets = globSync('**/*.css', { cwd: source }).map((path) => {
  const file = path.replaceAll('\\', '/')
  return { file, css: parse(readFileSync(join(source, path), 'utf8'), { from: file }) }
})
const base = 'styles/base.css'
const theme = 'styles/theme.css'
const controls = 'ui/workspace-controls.css'
const method = 'modules/research-method/research-method.css'
const materials = 'modules/research-materials/research-materials.css'
const compatibility = 'styles/tokens.css'
const archive = 'modules/research-exchange/research-exchange.css'
const home = 'app/home/app-home.css'
const recent = 'modules/account/recent-research.css'

const selectors = (selector: string): string[] =>
  parseCSS(selector, { context: 'selectorList' }).children.toArray().map(generate)
const valueParts = (value: string): string[] =>
  parseCSS(value, { context: 'value', parseCustomProperty: true }).children.toArray().map(generate)

function variableReferences(value: string): string[] {
  const references: string[] = []
  walk(parseCSS(value, { context: 'value', parseCustomProperty: true }), {
    visit: 'Function',
    enter(node) {
      if (ident.decode(node.name).toLowerCase() !== 'var') return
      const target = node.children.first
      if (target?.type === 'Identifier') references.push(ident.decode(target.name))
    },
  })
  return references
}

function ownRule(file: string, selector: string): Rule {
  const [hint] = selector.split(/[\s:]/, 1)
  const [name] = selectors(selector)
  const hits: { file: string; rule: Rule }[] = []
  for (const sheet of sheets) {
    sheet.css.walkRules((rule) => {
      if (rule.selector.includes(hint) && selectors(rule.selector).includes(name)) {
        hits.push({ file: sheet.file, rule })
      }
    })
  }
  expect(hits.map((hit) => ({
    file: hit.file,
    scope: hit.rule.parent?.type,
  })), 'default owner of ' + name).toEqual([{ file, scope: 'root' }])
  return hits[0].rule
}

function onlyValue(rule: Rule, property: string): string {
  const matching = rule.nodes.filter((node): node is Declaration => node.type === 'decl' && node.prop === property)
  expect(matching, rule.selector + ' needs one direct ' + property).toHaveLength(1)
  return matching[0].value
}

const sharedRing = 'var(--focus-ring,var(--accent))'
const homeRing = '--work-home-focus-ring'
const homeOutline = 'var(' + homeRing + ')'
const recentOutline = 'var(' + homeRing + ',' + sharedRing + ')'

it('takes the default keyboard outline and the visible archive picker from the shared focus geometry', () => {
  const outline = ownRule(base, 'button:focus-visible')
  for (const element of ['a', 'input', 'textarea', 'select']) {
    expect(ownRule(base, element + ':focus-visible')).toBe(outline)
  }
  const filePicker = ownRule(
    archive,
    '.research-exchange__actions label.qx-button:has(> input[type="file"]:focus-visible)',
  )
  for (const control of [outline, filePicker]) {
    expect(valueParts(onlyValue(control, 'outline')).sort())
      .toEqual(['solid', 'var(--qx-focus-width)', sharedRing].sort())
    expect(valueParts(onlyValue(control, 'outline-offset'))).toEqual(['var(--qx-focus-offset)'])
  }
  for (const dimension of ['width', 'offset']) {
    expect(defaultDeclarations('--qx-focus-' + dimension)).toEqual([{
      file: compatibility,
      source: ':root',
      value: 'var(--ui-qunxue-focus-' + dimension + ')',
    }])
  }
})

it('owns the workbench and recent-research focus color once, with the legacy fallback intact', () => {
  const owners: unknown[] = []
  for (const { file, css } of sheets) {
    css.walkDecls(homeRing, (node) => {
      const rule = node.parent
      owners.push({
        file,
        selector: rule?.type === 'rule' ? selectors(rule.selector) : undefined,
        scope: rule?.parent?.type,
      })
    })
  }
  expect(owners).toEqual([{ file: home, selector: ['.work-home'], scope: 'root' }])
  for (const selector of [
    '.workbench-destination:focus-visible',
    '.work-home__start:focus-visible',
    '.work-home__views a:focus-visible',
  ]) {
    const ring = ownRule(home, selector)
    expect(valueParts(onlyValue(ring, 'outline')), selector).toContain(homeOutline)
  }
  for (const selector of [
    '.recent-research__task:focus-visible',
    '.recent-research--empty .primary-action:focus-visible',
    '.recent-research--error button:focus-visible',
  ]) {
    const ring = ownRule(recent, selector)
    expect(valueParts(onlyValue(ring, 'outline')), selector).toContain(recentOutline)
  }
})

it('keeps the shared workspace button and its states out of leaf stylesheets and CSS layers', () => {
  const common = ownRule(controls, '.qx-button')
  const hover = ownRule(controls, '.qx-button:hover:not(:disabled)')
  ownRule(controls, '.qx-button:disabled')
  const primary = ownRule(controls, '.qx-button--primary')
  const primaryHover = ownRule(controls, '.qx-button--primary:hover:not(:disabled)')

  // Only equal-specificity pairs need this ordering. Scoped consumers (such as
  // the archive label and method history controls) can still add local rules.
  expect(common.root().index(common)).toBeLessThan(primary.root().index(primary))
  expect(hover.root().index(hover)).toBeLessThan(primaryHover.root().index(primaryHover))
  expect(valueParts(onlyValue(common, 'color'))).toEqual(['var(--qx-color-ink)'])
  expect(valueParts(onlyValue(common, 'background'))).toEqual(['var(--qx-color-surface)'])
  expect(valueParts(onlyValue(primary, 'background'))).toEqual(['var(--qx-color-accent)'])
  expect(valueParts(onlyValue(primaryHover, 'background'))).toEqual(['var(--qx-color-accent-hover)'])
})

it('keeps the root legacy ink alias pointing through the semantic role to the brand theme', () => {
  // Check the same-scope root chain only; the app shell and account paper
  // palette intentionally override these semantic roles under their own selectors.
  for (const [name, source] of [
    ['--ink-strong', '--qx-color-ink'],
    ['--qx-color-ink', '--ui-color-ink'],
  ]) {
    const aliases: { file: string; node: Declaration }[] = []
    for (const { file, css } of sheets) {
      css.walkDecls(name, (node) => {
        const rule = node.parent
        if (rule?.type === 'rule' && rule.parent?.type === 'root' &&
          rule.selector.includes(':root') && selectors(rule.selector).includes(':root')) {
          aliases.push({ file, node })
        }
      })
    }
    expect(aliases.map((alias) => alias.file), 'default root owner of ' + name).toEqual([compatibility])
    expect(valueParts(aliases[0].node.value), name).toEqual(['var(' + source + ')'])
  }
})

it('never lets root semantic tokens depend on their legacy aliases', () => {
  const tokenSheet = sheets.find((sheet) => sheet.file === compatibility)
  if (!tokenSheet) throw new Error('Missing root token owner ' + compatibility)
  const rootDeclarations: Declaration[] = []
  tokenSheet.css.walkDecls((node) => {
    const rule = node.parent
    // Check the mapping owned by tokens.css, not unrelated scoped overrides.
    if (rule?.type === 'rule' && rule.parent?.type === 'root' && selectors(rule.selector).includes(':root')) {
      rootDeclarations.push(node)
    }
  })
  const isSemantic = (name: string) => name.startsWith('--qx-')
  const nameOf = (node: Declaration) => ident.decode(node.prop)
  const legacyAliases = new Set(rootDeclarations.map(nameOf).filter((name) => name.startsWith('--') && !isSemantic(name)))
  expect(legacyAliases.size).toBeGreaterThan(0)

  const reverseEdges = new Set<string>()
  for (const declaration of rootDeclarations.filter((node) => isSemantic(nameOf(node)))) {
    for (const dependency of variableReferences(declaration.value)) {
      if (legacyAliases.has(dependency)) reverseEdges.add(nameOf(declaration) + ' → ' + dependency)
    }
  }

  expect([...reverseEdges], 'semantic token → legacy alias creates a reverse dependency').toEqual([])
})

it('owns the shell colors once and projects compatibility aliases and utilities in one direction', () => {
  const app = sheets.find((sheet) => sheet.file === 'styles/app.css')
  const utility = sheets.find((sheet) => sheet.file === theme)
  if (!app || !utility) throw new Error('Missing shell palette or utility theme')

  const shellNames = new Set<string>()
  const shellSemantic = new Map<string, string[]>()
  const compatibility = new Map<string, string[]>()
  const utilityColors = new Map<string, string[]>()
  app.css.walkRules((rule) => {
    if (rule.parent?.type !== 'root' || !selectors(rule.selector).includes('.app-frame')) return
    for (const declaration of rule.nodes) {
      if (declaration.type !== 'decl') continue
      const name = ident.decode(declaration.prop)
      if (name.startsWith('--')) shellNames.add(name)
      if (/^--qx-(?:color|shell)-/.test(name)) {
        expect(shellSemantic.has(name), name + ' must have one shell owner').toBe(false)
        shellSemantic.set(name, variableReferences(declaration.value))
      } else if (name.startsWith('--app-')) {
        expect(valueParts(declaration.value), name + ' must be a compatibility alias')
          .toEqual(variableReferences(declaration.value).map((role) => 'var(' + role + ')'))
        compatibility.set(name, variableReferences(declaration.value))
      }
    }
  })
  utility.css.walkAtRules('theme', (themeRule) => {
    themeRule.walkDecls(/^--color-/, (declaration) => {
      utilityColors.set(declaration.prop, variableReferences(declaration.value))
    })
  })

  expect(shellSemantic.has('--qx-color-ink')).toBe(true)
  expect(compatibility.size).toBeGreaterThan(0)
  expect(utilityColors.has('--color-ink')).toBe(true)
  for (const [name, dependencies] of shellSemantic) {
    for (const dependency of dependencies) {
      expect(shellNames.has(dependency) && !shellSemantic.has(dependency), name + ' → ' + dependency).toBe(false)
    }
  }
  for (const [name, dependencies] of [...compatibility, ...utilityColors]) {
    expect(dependencies, name + ' must point to a shell semantic role').toHaveLength(1)
    expect(shellSemantic.has(dependencies[0]), name + ' → ' + dependencies[0]).toBe(true)
  }
})

const textRoleBridge = {
  body: 'workbench-body',
  locator: 'dense-locator',
  meta: 'meta',
  reading: 'reading',
  title: 'title',
  section: 'section',
  heading: 'heading',
  eyebrow: 'eyebrow',
}

function defaultDeclarations(name: string) {
  const defaults: { file: string; source: string; value: string }[] = []
  for (const { file, css } of sheets) {
    css.walkDecls(name, (decl) => {
      const owner = decl.parent
      if (owner?.parent?.type !== 'root') return
      if (owner.type === 'rule' && owner.selector.includes(':root') && selectors(owner.selector).includes(':root')) {
        defaults.push({ file, source: ':root', value: decl.value })
      }
      if (owner.type === 'atrule' && owner.name === 'theme') {
        defaults.push({ file, source: '@theme ' + owner.params, value: decl.value })
      }
    })
  }
  return defaults
}

it('uses one semantic owner for both sizes and line heights exposed through Tailwind', () => {
  for (const [utility, semantic] of Object.entries(textRoleBridge)) {
    for (const suffix of ['', '--line-height']) {
      const variable = '--text-' + utility + suffix
      const token = '--qx-text-' + semantic + suffix
      expect(defaultDeclarations(variable), variable).toEqual([
        { file: theme, source: '@theme static', value: 'var(' + token + ')' },
      ])
      expect(defaultDeclarations(token).map(({ file, source }) => ({ file, source })), token).toEqual([
        { file: compatibility, source: ':root' },
      ])
    }
  }
})

it('keeps every Qunxue default motion role in its semantic owner, outside the utility sheet', () => {
  for (const name of ['--qx-motion-fast', '--qx-motion-base', '--qx-motion-slow', '--qx-ease', '--qx-ease-standard']) {
    expect(defaultDeclarations(name).map(({ file, source }) => ({ file, source })), name).toEqual([
      { file: compatibility, source: ':root' },
    ])
  }
})

it('loads the native workspace controls exactly once from the existing theme entry', () => {
  const imports: string[] = []
  for (const { file, css } of sheets) {
    css.walkAtRules('import', (rule) => {
      if (rule.params.includes('workspace-controls.css')) imports.push(file)
    })
  }
  expect(imports).toEqual([theme])
  ownRule(controls, '.qx-notice-surface')
})

function rejectLocalPaint(file: string, matches: (selector: string) => boolean, properties: RegExp) {
  const css = sheets.find((sheet) => sheet.file === file)?.css
  if (!css) throw new Error('Missing workspace stylesheet: ' + file)
  const declarations: string[] = []
  css.walkRules((rule) => {
    if (!selectors(rule.selector).some(matches)) return
    rule.walkDecls(properties, (declaration) => {
      declarations.push(rule.selector + ' | ' + declaration.prop)
    })
  })
  expect(declarations).toEqual([])
}

it('owns method and archive danger paint once without owning local notice layout', () => {
  const danger = ownRule(controls, '.qx-notice-surface.qx-notice-surface--danger')
  expect(onlyValue(danger, 'color')).toBe('var(--qx-color-danger)')
  const tint = ownRule(controls, '.qx-notice-surface.qx-notice-surface--danger-tint')
  expect(onlyValue(tint, 'background')).toBe('var(--qx-color-danger-soft)')
  const paint = /^(color|background(?:-color)?)$/
  rejectLocalPaint(archive, (selector) =>
    selector.includes('.research-exchange__notice') && /\.is-error|--danger/.test(selector), paint)
  rejectLocalPaint(method, (selector) => selector.includes('.research-method__error'), paint)
})

it('owns native field paint once while retaining native disabled and focus behavior', () => {
  const field = ownRule(controls, '.qx-native-field:is(input, select, textarea)')
  const strong = ownRule(controls, '.qx-native-field--strong:is(input, select, textarea)')
  expect(field.root().index(field)).toBeLessThan(strong.root().index(strong))
  expect(valueParts(onlyValue(field, 'border'))).toContain('var(--qx-color-rule)')
  expect(onlyValue(field, 'border-radius')).toBe('var(--qx-radius-control)')
  expect(onlyValue(field, 'color')).toBe('var(--qx-color-ink)')
  expect(onlyValue(field, 'background')).toBe('var(--qx-color-surface)')
  expect(onlyValue(strong, 'border-color')).toBe('var(--qx-color-rule-strong)')
  const paint = /^(border(?:-.+)?|color|background(?:-color)?)$/
  rejectLocalPaint(method, (selector) => /^\.research-method (select|textarea)$/.test(selector), paint)
  rejectLocalPaint(materials, (selector) => /^\.(qx-field (input|textarea)|qx-annotation__context input)$/.test(selector), paint)
  expect(onlyValue(ownRule(method, '.research-method select:disabled'), 'color')).toBe('var(--qx-color-muted)')
  expect(valueParts(onlyValue(ownRule(materials, '.qx-field textarea:focus-visible'), 'outline'))).toContain('var(--qx-color-accent)')
})

it('keeps the archive and method panels on the same neutral surface while layout stays local', () => {
  const surface = ownRule(controls, '.qx-workspace-panel-surface')
  expect(surface.nodes.map((node) => node.type === 'decl' ? node.prop : node.type)).toEqual([
    'border', 'border-radius', 'background',
  ])
  expect(onlyValue(surface, 'border')).toBe('1px solid var(--qx-color-rule)')
  expect(onlyValue(surface, 'border-radius')).toBe('var(--qx-radius-control)')
  expect(onlyValue(surface, 'background')).toBe('var(--qx-color-surface)')
  const paint = /^(border(?:-.+)?|background(?:-color)?)$/
  rejectLocalPaint(method, (selector) => /^\.research-method__(card|create-card)$/.test(selector), paint)
  rejectLocalPaint(archive, (selector) => /^\.research-exchange__actions article$/.test(selector), paint)
  const methodHost = readFileSync(join(source, 'modules/research-method/MethodPlanWorkspace.tsx'), 'utf8')
  const archiveHost = readFileSync(join(source, 'modules/research-exchange/ResearchArchivePanel.tsx'), 'utf8')
  expect(methodHost.match(/workspaceControls\.panelSurface/g)).toHaveLength(7)
  expect(archiveHost.match(/workspaceControls\.panelSurface/g)).toHaveLength(2)
})

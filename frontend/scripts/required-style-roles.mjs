import { relative, sep } from 'node:path'
import { generate, ident, parse } from 'css-tree'

// Register only direct token slots already present on main. The stable role IDs
// outlast variable names; unrelated local styles still follow the ordinary check.
export const requiredStyleRoles = {
  tokens: {
    'text.supporting': '--qx-color-muted',
    'text.primary': '--qx-color-ink',
    'shape.surface-radius': '--qx-radius-surface',
  },
  files: {
    'modules/research-materials/research-materials.css': [
      { selector: '.qx-library__search-results > button', property: 'border-radius', role: 'shape.surface-radius' },
    ],
    'ui/materials-pilot.css': [
      {
        selector: ".qx-reader__search-field input[data-slot='input']::placeholder",
        property: 'color',
        role: 'text.supporting',
      },
      { selector: '.qx-materials-delete-dialog', property: 'color', role: 'text.primary' },
    ],
  },
}

const selectors = (value) => parse(value, { context: 'selectorList' }).children.toArray().map(generate)

function roleToken(value) {
  const [entry, ...rest] = parse(value, { context: 'value' }).children.toArray()
  if (rest.length || entry?.type !== 'Function' || ident.decode(entry.name).toLowerCase() !== 'var') return
  const [name, ...fallback] = entry.children.toArray()
  if (name?.type === 'Identifier' && !fallback.length) return ident.decode(name.name)
}

function owningRule(declaration) {
  let parent = declaration.parent
  while (parent?.type === 'atrule') parent = parent.parent
  return parent?.type === 'rule' ? parent : undefined
}

function conditional(declaration) {
  for (let parent = declaration.parent; parent; parent = parent.parent) {
    if (parent.type === 'atrule' && parent.name.toLowerCase() !== 'layer') return true
  }
  return false
}

export function findRequiredStyleRoleViolations(roots, relativeTo, { tokens, files }) {
  const byFile = new Map(roots.map((root) => [
    relative(relativeTo, root.source.input.file).split(sep).join('/'), root,
  ]))
  const violations = []
  for (const [file, checks] of Object.entries(files)) {
    for (const { selector, property, role } of checks) {
      const [expectedSelector] = selectors(selector)
      const expectedToken = tokens[role]
      const report = (where, problem) => violations.push({
        requiredRole: true,
        message: `${where} required style role ${role} (${selector} | ${property}): ${problem}`,
      })
      let defaultFound = false
      byFile.get(file)?.walkDecls((declaration) => {
        const actualProperty = ident.decode(declaration.prop)
        if ((actualProperty.startsWith('--') ? actualProperty : actualProperty.toLowerCase()) !== property) return
        const rule = owningRule(declaration)
        if (!rule || !selectors(rule.selector).includes(expectedSelector)) return
        if (!conditional(declaration)) defaultFound = true
        if (!expectedToken || roleToken(declaration.value) !== expectedToken) {
          report(`${file}:${declaration.source.start.line}`, `expected var(${expectedToken})`)
        }
      })
      if (!defaultFound) report(file, 'missing unconditional declaration')
    }
  }
  return violations
}

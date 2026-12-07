import { resolve } from 'node:path'
import { ident, parse } from 'css-tree'

const themeSelector = /^:root\[\s*data-ui-theme\s*=\s*(?:"([^"]*)"|'([^']*)'|([-\w]+))\s*\]$/
const componentSelector = /^[.#][-\w]+$/

// This is the application's public theme root (<html data-ui-theme="qunxue">),
// not an approximation of every element's cascade.
function rootSelector(selector) {
  if (selector === ':root') return 1
  const theme = themeSelector.exec(selector)
  if (!theme) return 0
  return (theme[1] ?? theme[2] ?? theme[3]) === 'qunxue' ? 2 : -1
}

const valid = { state: 'valid' }
const unknown = { state: 'unknown' }
const invalid = { state: 'invalid' }

export function findSharedRootTokenViolations(roots, ownerFiles, displayPath) {
  const owners = new Set(ownerFiles.map((file) => resolve(file)))
  const declarations = new Map()
  const componentNames = new Set()
  const opaqueNames = new Set()
  const generatedNames = new Set()

  for (const root of roots) {
    const isOwner = owners.has(root.source.input.file)
    root.walkAtRules('property', (rule) => opaqueNames.add(ident.decode(rule.params.trim())))
    root.walkDecls((declaration) => {
      const name = ident.decode(declaration.prop)
      if (!name.startsWith('--')) return
      const rule = declaration.parent
      const selector = rule.type === 'rule' ? rule.selector.trim() : ''
      const rank = rootSelector(selector)
      if (rank === -1) return // A different explicit theme cannot match this root.
      if (isOwner && rank && rule.parent === root) {
        const priority = rank + (declaration.important ? 2 : 0)
        if ((declarations.get(name)?.priority ?? 0) <= priority) {
          declarations.set(name, { declaration, priority })
        }
      } else if (componentSelector.test(selector)) {
        // The document root has no component class or ID.
        componentNames.add(name)
      } else if (rule.type === 'atrule' && rule.name === 'theme') {
        // Utility aliases are compiled into a lower cascade layer; they can
        // provide a name but do not replace an unlayered theme owner.
        generatedNames.add(name)
      } else {
        // Conditional overrides, other global rules, and unsupported selectors
        // are not merged into a synthetic cascade.
        opaqueNames.add(name)
      }
    })
  }

  const active = []
  const computed = new Map()
  const cyclic = new Set()
  const cycles = new Set()
  const violations = []
  function report(name, reason) {
    const { declaration } = declarations.get(name)
    const path = displayPath(declaration.source.input.file)
    violations.push({
      key: `${path} | shared Qunxue root | ${name} | ${reason}`,
      message: `${path}:${declaration.source.start.line} ${reason}`,
      requiredRootToken: true,
    })
  }

  function substitute(node, owner) {
    if (node.type === 'Raw') return unknown
    if (node.type === 'Function' && ident.decode(node.name).toLowerCase() === 'var') {
      const [name, comma, fallback] = node.children.toArray()
      if (name?.type !== 'Identifier') return unknown
      const variable = ident.decode(name.name)
      if (!variable.startsWith('--')) return unknown
      const source = resolveToken(variable)
      if (cyclic.has(owner) || source.state !== 'invalid') return source
      if (comma && fallback) return substitute(fallback, owner)
      if (source.component === variable) {
        report(owner, `shared root token ${owner} references ${variable}, defined only in a component`)
      }
      return invalid
    }
    // Functions whose validity can depend on runtime state do not prove that
    // an outer var()'s fallback is active or inactive.
    if (node.type === 'Function' && /^(?:attr$|env$|if$|--)/i.test(ident.decode(node.name))) return unknown
    let result = valid
    for (const child of node.children ?? []) {
      const substitution = substitute(child, owner)
      if (substitution.state === 'invalid') return invalid
      if (substitution === unknown) result = unknown
    }
    return result
  }

  function resolveToken(name) {
    if (opaqueNames.has(name)) return unknown
    if (computed.has(name)) return computed.get(name)
    const entry = declarations.get(name)
    if (!entry) {
      if (generatedNames.has(name)) return unknown
      return componentNames.has(name) ? { state: 'invalid', component: name } : invalid
    }
    const prior = active.indexOf(name)
    if (prior !== -1) {
      const cycle = active.slice(prior)
      for (const member of cycle) cyclic.add(member)
      const key = [...cycle].sort().join('\0')
      if (!cycles.has(key)) {
        cycles.add(key)
        report(name, `shared root token cycle: ${[...cycle, name].join(' -> ')}`)
      }
      return invalid
    }

    active.push(name)
    const value = entry.declaration.value.trim()
    let result = unknown
    if (/^(?:initial|inherit|unset)$/i.test(value)) {
      result = invalid
    } else if (!/^revert(?:-layer)?$/i.test(value)) {
      let parsed
      try { parsed = parse(value, { context: 'value', parseCustomProperty: true }) } catch { /* outside this graph */ }
      if (parsed) result = substitute(parsed, name)
    }
    active.pop()
    if (cyclic.has(name)) result = invalid
    computed.set(name, result)
    return result
  }

  for (const name of declarations.keys()) resolveToken(name)
  return violations
}

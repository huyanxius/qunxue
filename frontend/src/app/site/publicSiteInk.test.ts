import { readFileSync } from 'node:fs'
import { parse } from 'postcss'
import { expect, it } from 'vitest'

const files = {
  owner: './public-site-ink.css',
  header: './site-header.css',
  product: './product-pages.css',
}
const roles = ['ink', 'muted'] as const

function load(path: string) {
  return parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
}

it('owns both brand text defaults once and only inside the public site', () => {
  const palette = load(files.owner)
  for (const role of roles) {
    const name = '--qx-public-site-' + role
    const owners: string[] = []
    palette.walkDecls(name, (node) => {
      expect(node.parent?.type).toBe('rule')
      if (node.parent?.type === 'rule') owners.push(node.parent.selector)
      expect(node.value).toMatch(/^light-dark\(/)
    })
    expect(owners).toEqual([':where(.site-header), :where(.product-site)'])
  }
})

it.each([
  [files.header, 'site'],
  [files.product, 'product'],
])('%s imports the public palette and only aliases its two text roles', (path, namespace) => {
  const css = load(path)
  const imports: string[] = []
  css.walkAtRules('import', (node) => { imports.push(node.params.replace(/['"]/g, '')) })
  expect(imports.filter((path) => path === files.owner)).toHaveLength(1)
  for (const role of roles) {
    const canonical = '--qx-public-site-' + role
    const aliases: string[] = []
    css.walkDecls(canonical, () => { throw new Error('Only the public palette should define ' + canonical) })
    css.walkDecls('--' + namespace + '-' + role, (node) => { aliases.push(node.value) })
    expect(aliases).toEqual(['var(' + canonical + ')'])
  }
})

// @vitest-environment node

import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'postcss'
import { expect, it } from 'vitest'

const source = fileURLToPath(new URL('../../', import.meta.url))
const owner = 'modules/knowledge-explorer/knowledge-ui.css'
const paths = ['styles/knowledge-library.css', 'modules/knowledge-explorer/knowledge-reader.css', owner]
const scope = ':where(.app-frame) .knowledge-surface'
const aliases = {
  canvas: 'canvas',
  ink: 'ink',
  'ink-soft': 'ink-soft',
  muted: 'muted',
  border: 'rule',
  'border-strong': 'rule-strong',
  surface: 'surface-strong',
}
const appRole = /var\(--app-(border-strong|ink-soft|canvas|ink|muted|border|surface)(?=\s*[,\)])/g

const sheet = (path: string) => parse(readFileSync(join(source, path), 'utf8'), { from: path })

it('defines the seven Knowledge palette roles once and only inside the product shell', () => {
  const found: unknown[] = []
  for (const file of globSync('**/*.css', { cwd: source }).map(path => path.replaceAll('\\', '/'))) {
    sheet(file).walkDecls(/^--qx-knowledge-/, decl => {
      const rule = decl.parent
      found.push([file, rule?.type === 'rule' ? rule.selector : null, rule?.parent?.type, decl.prop, decl.value])
    })
  }
  const expected = Object.values(aliases).map(role => [
    owner, scope, 'root', '--qx-knowledge-' + role, 'var(--qx-color-' + role + ')',
  ])
  expect(found).toEqual(expected)
})

it('routes the active list, shared shell and reader roles through the scoped palette and retains their old fallbacks', () => {
  for (const path of paths) {
    const roles = new Set<string>()
    sheet(path).walkDecls(decl => {
      for (const match of decl.value.matchAll(appRole)) {
        const legacy = match[1] as keyof typeof aliases
        const prefix = 'var(--qx-knowledge-' + aliases[legacy] + ', '
        expect(decl.value.slice(0, match.index), path + ': ' + decl.toString()).toMatch(
          new RegExp(prefix.replace('(', '\\(') + '$'),
        )
        roles.add(aliases[legacy])
      }
      expect(decl.value, path + ': ' + decl.prop).not.toMatch(
        /var\(--qx-knowledge-[-a-z]+,(?!\s*var\(--app-)/,
      )
    })
    expect(roles.size, path).toBeGreaterThan(0)
  }
})

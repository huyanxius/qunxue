// @vitest-environment node

import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'postcss'
import { expect, it } from 'vitest'

const src = fileURLToPath(new URL('../', import.meta.url))
const sheet = (path: string) => parse(readFileSync(join(src, path), 'utf8'), { from: path })

const dimensions = ['ontology', 'practice', 'method', 'value', 'epistemology', 'tradition', 'history']
const token = (dimension: string) => `--qx-dimension-${dimension}-ink`
const alias = (dimension: string) => `var(${token(dimension)})`

it('gives each dimension ink one definition in the product theme', () => {
  const definitions: string[] = []
  for (const path of globSync('**/*.css', { cwd: src })) {
    sheet(path).walkDecls(/^--qx-dimension-[a-z]+-ink$/, decl => {
      expect(path.replaceAll('\\', '/')).toBe('styles/tokens.css')
      const parent = decl.parent
      expect(parent?.type === 'rule' && parent.selector).toBe(':root')
      expect(decl.value).toMatch(/^light-dark\(/)
      definitions.push(decl.prop)
    })
  }
  expect(definitions.sort()).toEqual(dimensions.map(token).sort())
})

it('routes the directory, reader, and both Agent evidence displays through dimension ink', () => {
  const consumers = [
    ['modules/knowledge-explorer/knowledge-ui.css', '--taxonomy-ink', 'data-dimension-tone'],
    ['app/research-workspace/research-context-rail.css', '--tone-ink', 'data-dimension'],
    ['app/agent/research-agent-conversation.css', '--tone-ink', 'data-dimension'],
  ]
  for (const [path, property, attribute] of consumers) {
    const used: string[] = []
    sheet(path).walkDecls(property, decl => {
      const parent = decl.parent
      if (parent?.type !== 'rule') throw new Error('Expected a dimension ink rule')
      const value = parent.selector.match(new RegExp(`\\[${attribute}='([a-z0-9]+)'\\]`, 'i'))?.[1]
      const name = attribute === 'data-dimension-tone'
        ? value ?? (parent.selector === '.knowledge-surface' ? 'ontology' : undefined)
        : value && dimensions[Number(value.slice(1)) - 1]
      if (!name) throw new Error(`Unexpected dimension ink selector in ${path}: ${parent.selector}`)
      expect(decl.value).toBe(alias(name))
      used.push(name)
    })
    const intended = attribute === 'data-dimension-tone' ? ['ontology', ...dimensions] : dimensions
    expect(used.sort()).toEqual([...intended].sort())
  }
})

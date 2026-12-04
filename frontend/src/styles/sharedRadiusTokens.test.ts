import { readFileSync } from 'node:fs'
import { parse, type Root } from 'postcss'
import { expect, it } from 'vitest'

const readCss = (url: string | URL) => parse(readFileSync(new URL(url, import.meta.url), 'utf8'))
const utilities = readCss('./theme.css')
const compatibility = readCss('./tokens.css')
const brand = readCss(import.meta.resolve('@huyanxius/ui/themes/qunxue.css'))

function definitions(root: Root, name: string) {
  const values: unknown[] = []
  root.walkDecls(name, ({ parent, value }) => {
    const scope = parent?.type === 'atrule'
      ? `@${parent.name} ${parent.params}`
      : parent?.type === 'rule'
        ? parent.selector.replaceAll('"', "'")
        : undefined
    values.push({ scope, value })
  })
  return values
}

// Check the direction and owner, not today's measurements. Changing the upstream
// sizes should not require editing or re-recording any Qunxue utility values.
it.each([
  ['--radius-compact', '--qx-radius-compact', '--ui-radius-label'],
  ['--radius-field', '--qx-radius-control', '--ui-radius-control'],
  ['--radius-surface', '--qx-radius-surface', '--ui-radius-card'],
])('%s follows its role in the shared Qunxue theme', (legacy, semantic, owned) => {
  expect(definitions(utilities, legacy)).toEqual([
    { scope: '@theme static', value: `var(${semantic})` },
  ])
  expect(definitions(compatibility, semantic)).toEqual([
    { scope: ':root', value: `var(${owned})` },
  ])
  expect(definitions(brand, owned)).toEqual([
    { scope: ":root[data-ui-theme='qunxue']", value: expect.stringMatching(/^(?:0|\d*\.?\d+(?:px|r?em))$/) },
  ])
})

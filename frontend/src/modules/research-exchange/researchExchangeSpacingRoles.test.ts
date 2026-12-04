// @vitest-environment node

import { readFileSync } from 'node:fs'
import { generate, parse as parseCSS } from 'css-tree'
import { parse, type Root } from 'postcss'
import { expect, it } from 'vitest'

const sides = ['block-start', 'inline-end', 'block-end', 'inline-start'] as const
const physicalSides = new Map(['top', 'right', 'bottom', 'left'].map((name, i) => [name, sides[i]]))

function parts(value: string) {
  return parseCSS(value, { context: 'value' }).children.toArray().map(generate)
}

function spacingSlots(sheet: Root, selector: string, narrow: boolean) {
  const slots = new Map<string, { value: string; important: boolean }>()
  sheet.walkRules((rule) => {
    const parent = rule.parent
    const sameScope = narrow
      ? parent?.type === 'atrule' && parent.name === 'media' &&
        ['(max-width:760px)', '(width<=760px)'].includes(parent.params.replace(/\s/g, ''))
      : parent?.type === 'root'
    if (!sameScope) return

    const selectors = parseCSS(rule.selector, { context: 'selectorList' }).children.toArray().map(generate)
    if (!selectors.includes(selector)) return

    rule.walkDecls(/^(?:gap|row-gap|column-gap|(?:padding|margin)(?:-[a-z-]+)?)$/, (decl) => {
      const [first, second = first, third = first, fourth = second] = parts(decl.value)
      const set = (slot: string, value: string) => {
        if (decl.important || !slots.get(slot)?.important) {
          slots.set(slot, { value, important: !!decl.important })
        }
      }

      if (decl.prop === 'gap') {
        set('row-gap', first)
        set('column-gap', second)
      } else if (decl.prop.endsWith('gap')) {
        set(decl.prop, first)
      } else {
        const [kind, ...suffix] = decl.prop.split('-')
        const axis = suffix.join('-')
        if (!axis) {
          sides.forEach((side, i) => set(kind + '-' + side, [first, second, third, fourth][i]))
        } else if (axis === 'block' || axis === 'inline') {
          set(kind + '-' + axis + '-start', first)
          set(kind + '-' + axis + '-end', second)
        } else {
          set(kind + '-' + (physicalSides.get(axis) ?? axis), first)
        }
      }
    })
  })
  return slots
}

it('keeps the migrated archive spacing slots tied to their shared roles', () => {
  const sheet = parse(readFileSync(new URL('./research-exchange.css', import.meta.url), 'utf8'))
  const archive = '.research-exchange'
  const checks: [string, Record<string, number>, boolean?][] = [
    [archive, { 'padding-block-end': 12 }],
    [archive + '__actions', { 'row-gap': 3, 'column-gap': 3 }],
    [archive + '__actions article', { 'column-gap': 3 }],
    [archive + '__actions p', { 'margin-block-start': 1 }],
    [archive + '__notice', {
      'row-gap': 2, 'column-gap': 2, 'margin-block-start': 3,
      'padding-inline-start': 3, 'padding-inline-end': 3,
    }],
    [archive + '__preview', { 'row-gap': 4, 'column-gap': 6, 'margin-block-start': 4 }],
    [archive + '__preview h3', { 'margin-block-start': 1 }],
    [archive + '__preview dl div', { 'padding-inline-start': 3, 'padding-inline-end': 3 }],
    [archive + '__audit', { 'margin-block-start': 6 }],
    [archive + '__audit li', { 'row-gap': 4, 'column-gap': 4 }],
    [archive, { 'padding-inline-start': 4, 'padding-inline-end': 4 }, true],
  ]

  // Bind only migrated slots. Local dimensions remain local even if a new value
  // in the shared theme later happens to coincide with one of them.
  const actual: Record<string, string | undefined> = {}
  const expected: Record<string, string> = {}
  for (const [selector, roles, narrow = false] of checks) {
    const slots = spacingSlots(sheet, selector, narrow)
    for (const [slot, role] of Object.entries(roles)) {
      const key = (narrow ? 'compact ' : '') + selector + ' ' + slot
      actual[key] = slots.get(slot)?.value
      expected[key] = 'var(--qx-space-' + role + ')'
    }
  }
  expect(actual).toEqual(expected)
})

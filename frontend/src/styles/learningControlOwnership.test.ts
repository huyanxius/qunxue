// @vitest-environment node

import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ident, tokenize, tokenTypes } from 'css-tree'
import { parse } from 'postcss'
import { expect, it } from 'vitest'
import { learningControls } from '../ui/learningControls'
import { workspaceControls } from '../ui/workspaceControls'

const source = fileURLToPath(new URL('../', import.meta.url))
const read = (path: string) => readFileSync(join(source, path), 'utf8')
const shared = 'ui/learning-controls.css'
const sheets = [shared, ...globSync('{app/courses,modules/teaching-assistant}/**/*.css', { cwd: source })]
  .map((file) => ({ file, root: parse(read(file), { from: file }) }))

it('lets course and classroom controls follow local theme changes, not pre-resolved shell aliases', () => {
  const legacy: string[] = []
  for (const { root, file } of sheets) {
    root.walkDecls(({ value, prop }) => {
      tokenize(value, (type, start, end) => {
        if (type !== tokenTypes.Ident) return
        const name = ident.decode(value.slice(start, end))
        if (/^--(?:app-|serif$|sans$)/.test(name)) legacy.push([file, prop, name].join(' | '))
      })
    })
  }
  expect(legacy).toEqual([])
})

it('keeps teaching independent of the hosting course page’s private selectors', () => {
  const files = globSync('modules/teaching-assistant/**/*.{css,tsx}', { cwd: source })
    .filter((path) => !path.endsWith('.test.tsx'))
  expect(files.length).toBeGreaterThan(0)
  expect(files.filter((path) => read(path).includes('courses-page__'))).toEqual([])
  expect(read(shared)).not.toContain('courses-page__')
})

it('uses workspace field paint and one owner for the selected and unselected course controls', () => {
  expect(learningControls.field.split(' ')).toContain(workspaceControls.nativeField)
  const overrides: string[] = []
  const defaults: string[] = []
  for (const { file, root } of sheets) {
    root.walkRules((rule) => {
      if (/\.(?:course-catalog__tabs|course-detail-nav|classroom-workspace-tabs|qx-learning-tabs)(?: button(?:\[aria-pressed=[^\]]+\])?)?$/.test(rule.selector)) {
        rule.walkDecls(/^(?:color|background.*|border.*|font.*)$/, (decl) => {
          if (file !== shared) overrides.push(file + ': ' + rule.selector + ' ' + decl.prop)
          else if (decl.prop === 'color') defaults.push(decl.value)
        })
      }
      if (/\b(?:input|textarea)\b/.test(rule.selector)) {
        rule.walkDecls(/^(?:border(?:-radius)?|background|color)$/, (decl) => {
          if (rule.selector.includes('.course-knowledge__search') ||
            rule.selector.includes('.courses-page__manual-share') ||
            rule.selector.includes('.course-exercise') ||
            rule.selector.includes('.teacher-teaching') ||
            rule.selector.includes('.qx-learning-')) {
            overrides.push(file + ': ' + rule.selector + ' ' + decl.prop)
          }
        })
      }
    })
  }
  expect(overrides).toEqual([])
  expect(defaults.sort()).toEqual(['var(--qx-color-ink)', 'var(--qx-color-muted)'])
})

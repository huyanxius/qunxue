// @vitest-environment node
import { readFileSync } from 'node:fs'
import { ident, tokenize, tokenTypes } from 'css-tree'
import { parse, type Root } from 'postcss'
import { expect, it } from 'vitest'
import { workbenchControls } from '../../ui/workbenchControls'
import { workbenchDialogRoles } from '../../ui/workbenchDialogTheme'

const stylesheet = (path: string) => parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const home = stylesheet('./app-home.css')
const shared = stylesheet('../../ui/workbench-controls.css')
const theme = stylesheet('../../styles/tokens.css')
const recent = stylesheet('../../modules/account/recent-research.css')
const all = stylesheet('../../modules/account/my-research.css')

function matching(sheet: ReturnType<typeof stylesheet>, selector: string) {
  const values: { media: string | null; declarations: Record<string, string> }[] = []
  sheet.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return
    const declarations: Record<string, string> = {}
    for (const node of rule.nodes) if (node.type === 'decl') declarations[node.prop] = node.value
    const ctx = rule.parent
    values.push({ media: ctx?.type === 'atrule' ? ctx.params : null, declarations })
  })
  return values
}

it('keeps research panel styling in the pane sheets rather than workbench overrides', () => {
  const misplaced: string[] = []
  home.walkRules((rule) => {
    if (/\.(?:recent-research|research-table|research-row|research-library-state|work-home__research--all)/.test(rule.selector)) {
      misplaced.push(rule.selector)
    }
  })
  expect(misplaced).toEqual([])
  const [pane, expanded] = workbenchControls.allPane.split(' ')
  expect(pane).toBe(workbenchControls.recentPane)
  expect(matching(shared, '.' + pane)[0].declarations).toMatchObject({
    '--qx-workbench-pane-border': '1px solid var(--qx-workbench-rule)',
  })
  const surface = matching(shared, '.' + expanded)
  expect(surface).toHaveLength(1)
  const paint = {
    border: 'var(--qx-workbench-pane-border)',
    'border-radius': 'var(--qx-workbench-pane-radius)',
    background: 'var(--qx-workbench-surface)',
  }
  expect(surface[0].declarations).toMatchObject(paint)
  expect(matching(recent, '.' + pane + ' .recent-research')[0].declarations).toMatchObject(paint)
  expect(matching(recent, '.' + expanded + ' > .recent-research')[0].declarations).toMatchObject({
    border: '0', background: 'transparent',
  })
})

it('keeps one live card layout and the same date and mobile action rules', () => {
  expect(matching(all, '.research-row')).toHaveLength(1)
  expect(matching(all, '.research-row')[0].declarations).toMatchObject({
    'grid-template-columns': 'minmax(0, 1fr) auto',
  })
  const header = matching(all, '.research-table__header')
  expect(header).toHaveLength(1)
  expect(header[0]).toMatchObject({ media: null, declarations: { display: 'none' } })
  expect(matching(all, '.research-row > time')).toContainEqual({
    media: '(max-width: 980px)', declarations: { display: 'none' },
  })
  expect(matching(all, '.research-row__actions')).toContainEqual({
    media: '(max-width: 760px)', declarations: { 'align-self': 'start' },
  })
})

it('preserves both panes’ loading, empty and failure geometry across breakpoints', () => {
  expect(matching(recent, '.recent-research--empty').map((r) => [r.media, r.declarations['min-height']]))
    .toEqual([[null, '360px'], ['(max-width: 1120px)', '250px'], ['(max-width: 760px)', '230px']])
  expect(matching(all, '.research-library-state').map((r) => [r.media, r.declarations['min-height'], r.declarations.padding]))
    .toEqual([[null, '360px', '40px 20px 40px'], ['(max-width: 760px)', '230px', undefined]])
})

function references(sheet: Root, selector: RegExp) {
  const names = new Set<string>()
  sheet.walkRules(selector, (rule) => {
    rule.walkDecls(({ value }) => {
      tokenize(value, (kind, start, end) => {
        if (kind !== tokenTypes.Ident) return
        const name = ident.decode(value.slice(start, end))
        if (name.startsWith('--')) names.add(name)
      })
    })
  })
  return names
}

it('lets both panels consume one workbench theme without importing the host page palette', () => {
  const root = matching(theme, ':root')[0].declarations
  for (const sheet of [recent, all, home, shared]) {
    for (const name of references(sheet, /./)) {
      expect(name).not.toMatch(/^--app-/)
      if (name.startsWith('--work-home-')) expect(name).toBe('--work-home-focus-ring')
      if (name.startsWith('--qx-workbench-') && !['--qx-workbench-pane-border', '--qx-workbench-segment-width'].includes(name)) {
        expect(root).toHaveProperty(name)
      }
    }
    sheet.walkDecls((decl) => {
      if (decl.prop.startsWith('--qx-workbench-')) expect(root[decl.prop]).toBeUndefined()
      expect(decl.value).not.toMatch(/(?:light-dark|rgba?|hsla?)\(|#[a-f0-9]{3,8}\b/i)
    })
  }
  for (const sheet of [recent, all]) {
    sheet.walkRules(({ selector }) => { expect(selector).not.toContain('.work-home') })
  }
})

it('projects every role read by the portalled dialog, without copying the page or the overlay', () => {
  const projected = references(all, /^\.delete-dialog(?:\b|__)(?!-load)/)
  expect([...projected].sort()).toEqual([...workbenchDialogRoles].sort())
  const buttons = matching(all, '.delete-dialog__actions button')
  expect(buttons.map(({ media, declarations }) => [media, declarations['min-height']])).toEqual([
    [null, 'var(--qx-control-height)'],
    ['(max-width: 760px)', 'max(44px, var(--qx-control-height))'],
  ])
})

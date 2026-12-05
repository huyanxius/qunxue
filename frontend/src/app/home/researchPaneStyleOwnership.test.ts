// @vitest-environment node
import { readFileSync } from 'node:fs'
import { parse } from 'postcss'
import { expect, it } from 'vitest'

const stylesheet = (path: string) => parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const home = stylesheet('./app-home.css')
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
  const surface = matching(recent, '.work-home__research--all')
  expect(surface).toHaveLength(1)
  expect(surface[0].declarations).toMatchObject({ border: '1px solid var(--work-home-line)' })
  expect(matching(recent, '.work-home__research--all > .recent-research')[0].declarations).toMatchObject({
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

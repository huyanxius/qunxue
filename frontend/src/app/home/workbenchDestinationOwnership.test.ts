// @vitest-environment node

import { readFileSync } from 'node:fs'
import { parse, type Root, type Rule } from 'postcss'
import { expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const home = parse(read('./app-home.css'))
const tools = parse(read('../research-tools/research-tools.css'))
const shared = parse(read('../../ui/workbench-destination.css'))
const artwork = read('../../ui/WorkbenchDestinationArtwork.tsx')
const toolPage = read('../research-tools/ResearchToolsPage.tsx')
const homeCards = read('./WorkbenchDestinations.tsx')

it('loads shared card artwork without loading home styling from the tools page', () => {
  expect(toolPage).not.toMatch(/['"][^'"]*\/home\//)
  expect(tools.toString()).not.toMatch(/app-home\.css/)
  expect(artwork).toContain("import './workbench-destination.css'")
  for (const page of [homeCards, toolPage]) {
    expect(page).toContain("from '../../ui/WorkbenchDestinationArtwork'")
    expect(page).not.toContain('workbench-destination__image')
  }
})

it('shares one default card title style; only home specializes the mobile size', () => {
  function titleRules(sheet: Root) {
    const rules: Rule[] = []
    sheet.walkRules(/workbench-destination__(?:title|copy.*\b(?:strong|h2)\b)/, (rule) => {
      rules.push(rule)
    })
    return rules
  }

  const [baseTitle, ...otherTitles] = titleRules(shared)
  expect(otherTitles).toHaveLength(0)
  expect(baseTitle?.selector).toBe('.workbench-destination__title')
  expect(baseTitle?.parent?.type).toBe('root')
  expect(baseTitle?.nodes.map((node) => node.type === 'decl' && node.prop).sort()).toEqual([
    'color', 'font-size', 'font-weight', 'letter-spacing', 'line-height', 'margin', 'max-width', 'text-shadow',
  ])
  expect(titleRules(tools)).toHaveLength(0)
  const [homeTitle, ...otherHomeTitles] = titleRules(home)
  expect(otherHomeTitles).toHaveLength(0)
  expect(homeTitle?.selector).toBe('.workbench-destinations__list .workbench-destination__title')
  expect(homeTitle?.parent).toMatchObject({ type: 'atrule', name: 'media', params: '(max-width: 760px)' })
  expect(homeTitle?.nodes.map((node) => node.type === 'decl' && node.prop)).toEqual(['font-size'])
})

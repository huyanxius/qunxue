import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import { describe, expect, it } from 'vitest'

const source = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8')
const stylesheet = postcss.parse(source('./admin-operations.css'))

describe('admin runtime settings own only their own stylesheet', () => {
  it('cannot restyle an ordinary table just by being included in the app entry', () => {
    const outsiders: string[] = []
    stylesheet.walkRules((rule) => {
      for (const selector of rule.selectors) {
        if (!/^\.admin-ops-[\w-]+(?:$|[\s:])/.test(selector)) outsiders.push(selector)
      }
    })
    expect(outsiders).toEqual([])
  })

  it('uses the shared workspace roles for action, field and surface paint', () => {
    const page = source('./AdminOperationsPage.tsx')
    for (const role of ['primaryAction', 'strongNativeField', 'panelSurface', 'notice']) {
      expect(page).toContain(`workspaceControls.${role}`)
    }
    const privateAliases: string[] = []
    stylesheet.walkDecls(/^--/, ({ prop }) => { privateAliases.push(prop) })
    expect(privateAliases).toEqual([])
  })
})

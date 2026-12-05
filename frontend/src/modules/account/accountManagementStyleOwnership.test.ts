// @vitest-environment node
import { readFileSync } from 'node:fs'
import { parse as parseSelector, walk } from 'css-tree'
import { parse } from 'postcss'
import { expect, it } from 'vitest'

const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8')
const legacy = parse(read('./account-management.css'))
const used = new Set<string>()
legacy.walkRules((rule) => {
  walk(parseSelector(rule.selector, { context: 'selectorList' }), {
    visit: 'ClassSelector',
    enter(node) { used.add(node.name) },
  })
})

it('does not reintroduce the retired account settings skin in the admin and reset stylesheet', () => {
  const retired = [
    'account-settings-page', 'account-settings-nav', 'account-settings-section',
    'account-management-layout', 'account-credit-overview', 'account-credit-ledger',
    'account-session-list', 'account-privacy-row', 'account-danger-row',
    'account-dialog-backdrop',
  ]
  expect(retired.filter((name) => used.has(name))).toEqual([])
  expect(read('./AccountSettingsPage.tsx')).toContain("import './account-settings.css'")
})

it('preserves the directory, reset, and dynamic account states in their current owner', () => {
  for (const name of [
    'account-admin-directory', 'account-admin-table', 'account-management-state',
    'account-flow__sheet', 'account-flow__sheet--success', 'account-dialog-field',
    'account-status--active', 'account-status--disabled', 'account-status--deactivated',
    'account-audit-outcome--failed', 'account-audit-outcome--denied',
  ]) {
    expect(used.has(name), name).toBe(true)
  }
  for (const caller of ['./AdminUsersPage.tsx', './PasswordResetPage.tsx']) {
    expect(read(caller), caller).toContain("import './account-management.css'")
  }
})

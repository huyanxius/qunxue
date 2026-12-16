import { readFileSync } from 'node:fs'
import { parse, type Declaration } from 'postcss'
import { describe, expect, it } from 'vitest'

const text = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const workbench = '../app/research-workspace/'
const visualOwner = '../ui/document-controls.css'
const controls = parse(text(visualOwner))
const rdw = parse(text(workbench + 'research-document-workbench.css'))
const delivery = parse(text(workbench + 'm5-research-delivery.css'))

function value(selector: string, property: string) {
  const declarations: Declaration[] = []
  controls.walkRules((rule) => {
    if (rule.selectors.includes(selector)) rule.walkDecls(property, (node) => { declarations.push(node) })
  })
  expect(declarations, selector + ' ' + property).toHaveLength(1)
  return declarations[0].value
}

describe('Document, theory, and delivery share a lazy semantic control owner', () => {
  it('loads the owner once inside the document workbench, independently of other routes', () => {
    const hasOwner = (css: string) => [...text(css).matchAll(/@import .*document-controls\.css/g)]
    expect(hasOwner(workbench + 'research-document-workbench.css')).toHaveLength(1)
    for (const css of [workbench + 'm5-research-delivery.css', './theme.css', './base.css', './app.css', '../ui/materials-pilot.css']) {
      expect(hasOwner(css), css).toHaveLength(0)
    }
    for (const css of [rdw, delivery]) {
      css.walkRules((rule) => {
        expect(rule.selector).not.toMatch(/button\s*:(?:nth(?:-last)?-(?:of-type|child)|first-child|last-child)\b/)
        expect(rule.selector).not.toMatch(/\.m5-(?:primary|secondary|quiet)-button\b/)
      })
    }
  })

  it('assigns emphasis to explicit intent and only signals selected theory or document sections', () => {
    expect(value(".research-document-workbench [data-document-action='primary']", 'background')).toBe('var(--qx-document-action-fill)')
    expect(value(".research-document-workbench .theory-candidates :is([data-document-action='choice'][aria-pressed='true'], [data-document-action='primary']:not(:disabled))", 'background')).toBe('var(--qx-document-action-fill)')
    expect(value(".research-manuscript-sections [data-document-action='choice'][aria-pressed='true']", 'background')).toContain('light-dark')
    expect(value(".research-document-node__actions :is([data-document-action='menu'], [data-document-action='menu-item'], [data-document-action='quiet'])", 'background')).toBe('transparent')
    expect(value("[data-document-controls='delivery']", '--qx-document-action-fill')).toContain('var(--rdw-accent,')
    controls.walkRules((rule) => {
      expect(rule.selector).not.toMatch(/:(?:nth(?:-last)?-(?:of-type|child)|first-child|last-child)\b/)
    })
  })

  it('uses the shared theme for keyboard focus on actions and fields, without replacing normal paint', () => {
    const focus = '.research-document-workbench :is([data-document-action], [data-document-field]):focus-visible'
    expect(value(focus, 'outline')).toBe('var(--ui-qunxue-focus-width) solid var(--qx-color-accent)')
    expect(value(focus, 'outline-offset')).toBe('var(--ui-qunxue-focus-offset)')
    for (const css of [rdw, delivery]) {
      css.walkRules((rule) => {
        if (/\.m5-proposal__reason.*:focus|\[data-document-action\].*:focus/.test(rule.selector)) {
          rule.walkDecls('outline', () => { throw Error('page-level action focus override in ' + rule.selector) })
        }
      })
    }
  })

  it('marks actual native elements without remapping export or mutation handlers', () => {
    const source = text(workbench + 'ResearchDocumentWorkbench.tsx')
    expect(source).toMatch(/<summary[^>]* data-document-action="menu" aria-label=\{toolbarCopy\.exportLabel\}/)
    expect(source.match(/data-document-action="menu-item"/g)).toHaveLength(4)
    expect(source).toMatch(/data-document-action="primary" type="button" onClick=\{\(\) => void confirmDocument\(\)\}/)
    expect(source.match(/data-document-action="quiet" onClick=\{\(event\)/g)).toHaveLength(2)
    expect(source).toMatch(/data-document-action="primary"[^\n]+acceptProposal\(proposal\)/)
    expect(source).toMatch(/data-document-action="secondary"[^\n]+rejectProposal\(proposal\)/)
    expect(source.match(/data-document-action="choice" aria-pressed=\{pendingTheoryDecisions/g)).toHaveLength(4)
    for (const file of ['M5ResearchDeliveryPanel.tsx', 'M5ResearchDeliveryController.tsx']) {
      expect(text(workbench + file)).toContain('data-document-controls="delivery"')
    }
    expect(text(workbench + 'M5ProposalReview.tsx')).toMatch(/data-document-action="primary"[^\n]+decide\('accept'\)/)
    expect(text(workbench + 'M5ProposalReview.tsx')).toMatch(/data-document-action="secondary"[^\n]+decide\('reject'\)/)
  })
})

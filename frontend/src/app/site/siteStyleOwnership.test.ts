// @vitest-environment node
import { readFileSync } from 'node:fs'
import { parse } from 'postcss'
import { expect, it } from 'vitest'

const read = (file: string) => parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
const foundation = read('../foundation/foundation.css')
const header = read('./site-header.css')
const oldRoot = /\.public-header(?![\w-])/
const retired = /\.(?:public-navigation(?:__[\w-]+)?|public-header__inner)(?![\w-])/

it('keeps the public navigation skin with SiteHeader and the scroll variant alive', () => {
  const misplaced: string[] = []
  foundation.walkRules((rule) => { if (oldRoot.test(rule.selector)) misplaced.push(rule.selector) })
  expect(misplaced).toEqual([])
  const owner = header.nodes.findIndex((node) => node.type === 'rule' && node.selector === '.site-header')
  const variant = header.nodes.findIndex((node) =>
    node.type === 'rule' && node.selector === '.public-site.is-agent-header-inverted .public-header')
  expect(variant).toBeGreaterThan(1)
  expect(variant).toBeLessThan(owner)
})

it('retires the old navigation markup without removing the footer branding', () => {
  const unused: string[] = []
  for (const sheet of [foundation, header]) {
    sheet.walkRules((rule) => { if (retired.test(rule.selector)) unused.push(rule.selector) })
    sheet.walkAtRules('keyframes', (at) => { if (at.params === 'public-header-in') unused.push(at.params) })
  }
  expect(unused).toEqual([])
  const branding: string[] = []
  foundation.walkRules((rule) => {
    for (const selector of rule.selectors) if (/^\.public-footer\b.*\.public-wordmark\b/.test(selector)) branding.push(selector)
  })
  expect(branding.length).toBeGreaterThan(0)
})

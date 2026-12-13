import { describe, expect, it } from 'vitest'

import { indexMatrixCells } from './qualitativeEvidence'
import { getQualitativeWorkspaceCopy } from './qualitativeWorkspaceCopy'
import type { CaseThemeMatrixCell } from './researchAnalysisModel'

function cell(profile: string, kind: 'theme' | 'code', subject: string): CaseThemeMatrixCell {
  return {
    case_profile_id: profile, subject_kind: kind, subject_id: subject,
    cell_id: `${profile}-${kind}-${subject}`, summary: '核读原文',
    annotation_ids: ['annotation-1'], memo_ids: [], finding_kinds: ['evidence_gap'],
    version: 1, updated_at: '2026-08-31T00:00:00Z',
  }
}

describe('case × theme evidence lookup', () => {
  it('preserves the first stored record per tuple without colliding on separators or subject kinds', () => {
    const first = cell('a:code:b', 'theme', 'c')
    const duplicate = { ...first, summary: 'later record' }
    const other = cell('a', 'code', 'b:theme:c')
    const code = cell('a:code:b', 'code', 'c')
    const rows = indexMatrixCells([first, other, duplicate, code])
    expect(rows.get('a:code:b')?.get('theme:c')).toBe(first)
    expect(rows.get('a:code:b')?.get('code:c')).toBe(code)
    expect(rows.get('a')?.get('code:b:theme:c')).toBe(other)
    expect(rows.get('a')?.get('theme:c')).toBeUndefined()
    expect(rows.get('missing')).toBeUndefined()
  })

  it('reads each stored profile ID once when building and looking up a dense 100 × 20 matrix', () => {
    let reads = 0
    const cells = Array.from({ length: 2000 }, (_, n) => {
      const profile = 'p' + Math.floor(n / 20)
      return {
        ...cell(profile, 'code', String(n % 20)),
        get case_profile_id() { reads++; return profile },
      }
    })
    const rows = indexMatrixCells(cells)
    expect(reads).toBe(cells.length)
    const found = []
    for (let row = 0; row < 100; row++) {
      for (let col = 0; col < 20; col++) found.push(rows.get('p' + row)?.get('code:' + col))
    }
    expect(found.every((value, i) => value === cells[i])).toBe(true)
    expect(reads).toBe(cells.length)
  })
})

function keys(value: unknown, path = ''): string[] {
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) => keys(child, path + '.' + key))
  }
  if (typeof value === 'string') expect(value.trim()).not.toBe('')
  else expect(typeof value).toBe('function')
  return [path + ':' + typeof value]
}

it('keeps both locales complete across all evidence controls, findings and failure paths', () => {
  const zh = getQualitativeWorkspaceCopy('zh-CN')
  const en = getQualitativeWorkspaceCopy('en-US')
  expect(keys(en).sort()).toEqual(keys(zh).sort())
  expect(en.evidenceCount(1, 0)).toBe('1 passage · 0 memos')
  expect(en.theme.counts(2, 1)).toBe('2 passages · 1 code')
  expect(zh.evidenceCount(1, 0)).toBe('1 处原文 · 0 则备忘')
  expect(en.profile.sourceLabel('作者原文')).toBe('Case evidence: 作者原文')
})

import { describe, expect, it } from 'vitest'
import { getResearchWorkspaceCopy } from './researchWorkspaceCopy'

describe('research workspace copy', () => {
  it('keeps locale-specific spacing, dates and the existing zero, one and many wording', () => {
    const zh = getResearchWorkspaceCopy('zh-CN')
    const en = getResearchWorkspaceCopy('en-US')
    expect(zh.nextActionPrefix + '确认现象').toBe('下一步：确认现象')
    expect(en.nextActionPrefix + 'Confirm phenomenon').toBe('Next: Confirm phenomenon')
    expect(zh.recent.updatedAt('8/9 08:00')).toBe('更新于 8/9 08:00')
    expect(en.recent.updatedAt('8/9, 08:00 AM')).toBe('Updated 8/9, 08:00 AM')
    expect([0, 1, 2].map(zh.all.adoptedTheoryCount)).toEqual(['0 个理论', '1 个理论', '2 个理论'])
    expect([0, 1, 2].map(en.all.adoptedTheoryCount)).toEqual(['0 theories', '1 theories', '2 theories'])
  })

  it('preserves research titles in accessible action labels without modifying content', () => {
    const title = '角色 “A & B”？'
    expect(getResearchWorkspaceCopy('zh-CN').all.openActions(title)).toBe('打开研究操作：角色 “A & B”？')
    expect(getResearchWorkspaceCopy('en-US').all.openActions(title)).toBe('Open research actions: 角色 “A & B”？')
  })
})

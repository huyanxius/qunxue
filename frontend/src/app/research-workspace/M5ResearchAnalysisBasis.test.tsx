import { cleanup, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import { AppLocaleContext, type AppLocale } from '../../i18n/appLocale'
import { M5ResearchAnalysisBasis } from './M5ResearchAnalysisBasis'

afterEach(cleanup)

describe('M5ResearchAnalysisBasis', () => {
  it('shows the confirmed material analysis pinned to this document version', () => {
    render(
      <M5ResearchAnalysisBasis
        basis={{
          contentHash: 'sha256:9c663f38e254',
          codes: [
            { id: 'code-1', label: '时间压力', definition: '参与者将准备时间视为稀缺资源。' },
            { id: 'code-2', label: '同伴支持', definition: '同伴关系缓解学习不确定性。' },
          ],
          memos: [
            { id: 'memo-1', title: '资源差异不只是个人策略', kindLabel: '分析备忘' },
          ],
          comparisons: [
            {
              id: 'comparison-1',
              title: '两个学习场域的资源差异',
              theoryImplication: '现有解释需要区分制度供给与同伴网络。',
            },
          ],
          unavailableAnnotationCount: 1,
        }}
      />,
    )

    const region = screen.getByRole('region', { name: '本版材料分析依据' })
    expect(within(region).getByText('2 个编码 · 1 则备忘 · 1 项案例比较')).toBeVisible()
    expect(within(region).getByText('时间压力')).toBeVisible()
    expect(within(region).getByText('资源差异不只是个人策略')).toBeVisible()
    expect(within(region).getByText('两个学习场域的资源差异')).toBeVisible()
    expect(within(region).getByText('1 处原文已删除，仅保留来源记录')).toBeVisible()
    expect(within(region).getByText('依据版本 9c663f38e254')).toBeVisible()
  })

  it('states when a document version does not use personal material analysis', () => {
    render(<M5ResearchAnalysisBasis basis={null} />)

    expect(screen.getByRole('region', { name: '本版材料分析依据' })).toHaveTextContent(
      '本版尚未纳入已确认的个人材料分析。',
    )
  })
})

const existingBasis = {
  contentHash: 'sha256:abcdef1234569876543210',
  codes: [
    { id: 'code-1', label: '原样编码一', definition: '保留定义 1' },
    { id: 'code-2', label: '原样编码二', definition: '保留定义 2' },
  ],
  memos: [{ id: 'memo-1', title: '服务器备忘原题', kindLabel: 'Adapter label, never translated' }],
  comparisons: [{ id: 'comparison-1', title: '比较原题', theoryImplication: '案例解释原文' }],
  unavailableAnnotationCount: 2,
}

const view = (locale: AppLocale, basis: ComponentProps<typeof M5ResearchAnalysisBasis>['basis']) => (
  <AppLocaleContext.Provider value={{ locale, setLocale: () => {}, text: (zh, en) => locale === 'en-US' ? en : zh }}>
    <M5ResearchAnalysisBasis basis={basis} />
  </AppLocaleContext.Provider>
)

it('shows the English provenance warning without translating pinned source data', () => {
  const { rerender } = render(view('en-US', existingBasis))
  const region = screen.getByRole('region', { name: 'Analysis basis for this version' })
  expect(within(region).getByText('2 codes · 1 memo · 1 case comparison')).toBeVisible()
  expect(within(region).getByText('2 original passages were deleted. Only source records remain.')).toBeVisible()
  for (const unchanged of ['原样编码一', '保留定义 1', '服务器备忘原题', 'Adapter label, never translated', '比较原题', '案例解释原文']) {
    expect(within(region).getByText(unchanged)).toBeVisible()
  }
  expect(within(region).getByText('Basis version abcdef123456')).toBeVisible()

  rerender(view('zh-CN', existingBasis))
  expect(screen.getByRole('region', { name: '本版材料分析依据' })).toHaveTextContent('2 处原文已删除，仅保留来源记录')
  expect(screen.getByText('依据版本 abcdef123456')).toBeVisible()
  expect(screen.getByText('Adapter label, never translated')).toBeVisible()
})

it('keeps absent and present-but-traceable basis states distinct after localization', () => {
  const { rerender } = render(view('en-US', null))
  const region = screen.getByRole('region', { name: 'Analysis basis for this version' })
  expect(within(region).getByText('This version does not include confirmed analysis of your materials.')).toBeVisible()
  expect(region.querySelector('footer')).toBeNull()
  rerender(view('en-US', { ...existingBasis, unavailableAnnotationCount: 0 }))
  expect(within(region).getByText('All original passages can be traced.')).toBeVisible()
  expect(within(region).queryByText(/were deleted/)).not.toBeInTheDocument()
  rerender(view('en-US', { ...existingBasis, unavailableAnnotationCount: 1 }))
  expect(within(region).getByText('1 original passage was deleted. Only source records remain.')).toBeVisible()
})

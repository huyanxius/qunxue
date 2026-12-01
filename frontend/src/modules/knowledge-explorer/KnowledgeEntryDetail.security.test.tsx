import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import { KnowledgeEntryDetail as DetailView } from './KnowledgeEntryDetail'
import type { KnowledgeEntryDetail } from './types'

afterEach(cleanup)

const detail: KnowledgeEntryDetail = {
  knowledgeId: 'D1:C1', knowledgeReleaseId: 'synthetic', contentVersion: 1,
  title: '合成条目', category: '概念', categoryId: 'C1', dimension: '本体论', dimensionId: 'D1',
  directoryPath: [], reviewStatus: 'reviewed', aliases: [], relations: [],
  content: '## 正常正文\n\n<script>alert(1)</script>\n\n[恶意链接](javascript:alert%281%29)',
  sources: [{ sourceId: 'synthetic-source', title: '合成来源', authorsOrInstitution: [],
    sourceType: '网页', verificationStatus: 'pending', useBoundary: '合成数据',
    url: 'data:text/html,<script>alert(1)</script>' }],
}

it('keeps raw HTML and unsupported source links inert in the knowledge reader', () => {
  const { container } = render(<DetailView detail={detail} onStartResearch={() => {}} />)
  expect(screen.getByText('合成来源')).toBeVisible()
  expect(screen.queryByRole('link', { name: '合成来源' })).not.toBeInTheDocument()
  expect(container.querySelector('script,img,iframe')).toBeNull()
  for (const anchor of container.querySelectorAll('a[href]')) {
    expect(anchor.getAttribute('href')).not.toMatch(/^(?:javascript|data):/i)
  }
})

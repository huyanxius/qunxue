import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ResearchContextRail,
  type ResearchActivity,
  type ResearchCitation,
} from './ResearchContextRail'

afterEach(cleanup)

const activity: ResearchActivity = {
  id: 'activity-1',
  tool: 'search_knowledge',
  label: '检索知识库',
  status: 'completed',
  input: { query: '社会行动四类型' },
  detail: '检索完成，返回 1 条结果。',
  resultItems: [
    {
      id: 'entry-1',
      title: '社会行动四类型',
      excerpt: '韦伯将社会行动区分为四类。',
    },
  ],
}

const citation: ResearchCitation = {
  id: 'citation-1',
  title: '社会行动四类型',
  kind: 'knowledge',
  subtitle: '知识条目 · D1:C029',
  excerpt: '韦伯将社会行动区分为目的理性、价值理性、情感和传统四类。',
}

describe('ResearchContextRail', () => {
  it('has a single research panel containing four sections, without a tab bar', () => {
    const onClose = vi.fn()

    render(<ResearchContextRail activeTab="activity" onClose={onClose} />)

    expect(screen.queryByRole('tab')).not.toBeInTheDocument()
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    const panel = screen.getByRole('region', { name: '研究面板' })
    expect(within(panel).getAllByRole('group').map((group) => group.getAttribute('aria-label')))
      .toEqual(['知识库', '网页', '用户文件', '工作流程'])
    const headers = within(panel).getAllByRole('button').filter((button) => button.hasAttribute('aria-controls'))
    expect(headers.map((button) => button.style.getPropertyValue('--rail-sticky-index'))).toEqual(['0', '1', '2', '3'])

    fireEvent.click(screen.getByRole('button', { name: '返回对话' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('renders real activity records and delegates selection to the host', () => {
    const onActivitySelect = vi.fn()

    render(
      <ResearchContextRail
        activeTab="activity"
        activities={[activity]}
        onActivitySelect={onActivitySelect}
      />,
    )

    const panel = screen.getByRole('group', { name: '工作流程' })
    expect(panel).toHaveTextContent('检索知识库')
    expect(panel).toHaveTextContent('检索完成，返回 1 条结果。')
    expect(panel).toHaveTextContent('社会行动四类型')
    expect(panel).toHaveTextContent('韦伯将社会行动区分为四类。')

    fireEvent.click(within(panel).getByRole('button', { name: /检索知识库/ }))
    expect(onActivitySelect).toHaveBeenCalledWith(activity)
  })

  it('renders citations without adding records and reports the selected citation', () => {
    const onCitationSelect = vi.fn()

    render(
      <ResearchContextRail
        activeTab="sources"
        citations={[citation]}
        onCitationSelect={onCitationSelect}
        selectedCitationId={citation.id}
      />,
    )

    const panel = screen.getByRole('group', { name: '知识库' })
    expect(panel).toHaveTextContent('知识条目 · D1:C029')
    expect(panel.querySelector(`[data-citation-id="${citation.id}"]`)).toHaveAttribute(
      'aria-current',
      'true',
    )

    fireEvent.click(within(panel).getByRole('button', { name: /社会行动四类型/ }))
    expect(onCitationSelect).toHaveBeenCalledWith(citation)
  })

  it('groups every source and preserves the citation numbers from the conversation', () => {
    const webCitation: ResearchCitation = {
      id: 'citation-web-1',
      title: '高校毕业生就业政策',
      kind: 'source',
      subtitle: '来源 · gov.cn',
      group: 'web',
    }

    render(
      <ResearchContextRail
        activeTab="sources"
        activities={[activity]}
        citations={[webCitation, { id: 'citation-file-1', title: '合成的用户文件', kind: 'material', group: 'material' }, citation]}
        elapsedSeconds={39}
      />,
    )

    const panel = screen.getByRole('region', { name: '研究面板' })
    expect(within(panel).getByRole('group', { name: '知识库' })).toHaveTextContent('知识条目 · D1:C029')
    expect(within(panel).getByRole('group', { name: '网页' })).toHaveTextContent('高校毕业生就业政策')
    expect(within(panel).getByRole('group', { name: '用户文件' })).toHaveTextContent('合成的用户文件')
    expect(within(panel).getByRole('button', { name: /^3.*社会行动四类型/ })).toBeVisible()
    expect(within(panel).getByRole('button', { name: /^1.*高校毕业生就业政策/ })).toBeVisible()
    expect(within(panel).getByRole('button', { name: /^2.*合成的用户文件/ })).toBeVisible()
    expect(within(panel).getByRole('group', { name: '知识库' })).not.toHaveTextContent('高校毕业生就业政策')
    const workflow = within(panel).getByRole('group', { name: '工作流程' })
    expect(workflow).toHaveTextContent('检索知识库')
    expect(panel).toHaveTextContent('用时 39 秒')
  })

  it('says what is still missing instead of hiding an empty section', () => {
    render(<ResearchContextRail activeTab="sources" />)

    const panel = screen.getByRole('region', { name: '研究面板' })
    expect(within(panel).getByRole('group', { name: '网页' })).toHaveTextContent('这次回答还没有读取网页。')
    expect(within(panel).getByRole('group', { name: '用户文件' })).toHaveTextContent('这次回答还没有引用你选择的文件。')
  })

  it('returns from a basis view to the stacked panel', () => {
    const onBack = vi.fn()

    render(
      <ResearchContextRail
        activeTab="basis"
        basisContent={<p>来自当前条目的证据正文。</p>}
        onBack={onBack}
      />,
    )

    expect(screen.getByRole('region', { name: '依据' })).toHaveTextContent('来自当前条目的证据正文。')
    fireEvent.click(screen.getByRole('button', { name: '依据' }))
    expect(onBack).toHaveBeenCalledOnce()
  })

  it('keeps a collapsed section while the owning conversation refreshes data', () => {
    const { rerender } = render(<ResearchContextRail />)
    const web = screen.getByRole('button', { name: /^网页/ })
    const bodyId = web.getAttribute('aria-controls')
    fireEvent.click(web)
    expect(web).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById(bodyId!)).toHaveAttribute('hidden')

    rerender(<ResearchContextRail citations={[{ id: 'web', title: '后来的来源', kind: 'source', group: 'web' }]} />)
    expect(web).toHaveAttribute('aria-expanded', 'false')
    expect(web).toHaveAttribute('aria-controls', bodyId)
    expect(document.getElementById(bodyId!)).toHaveAttribute('hidden')
    fireEvent.click(web)
    expect(screen.getByRole('group', { name: '网页' })).toHaveTextContent('后来的来源')
  })

  it('uses host-provided basis content and keeps the empty state honest', () => {
    const { rerender } = render(
      <ResearchContextRail activeTab="basis" basisContent={<p>来自当前条目的证据正文。</p>} />,
    )

    expect(screen.getByRole('region', { name: '依据' })).toHaveTextContent(
      '来自当前条目的证据正文。',
    )

    rerender(<ResearchContextRail activeTab="basis" />)
    expect(screen.getByRole('region', { name: '依据' })).toHaveTextContent(
      '选择一条来源后，这里会显示它的依据。',
    )
  })
})

it.each(['sources', 'basis'] as const)('can close the sections rail from %s', (activeTab) => {
  const onClose = vi.fn()
  render(<ResearchContextRail activeTab={activeTab} citations={[citation]} onClose={onClose} />)
  fireEvent.click(screen.getByRole('button', { name: '返回对话' }))
  expect(onClose).toHaveBeenCalledOnce()
})

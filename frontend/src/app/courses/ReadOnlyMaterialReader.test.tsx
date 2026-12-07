import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ReadOnlyMaterialReader } from './ReadOnlyMaterialReader'
import { AppLocaleProvider } from "../../i18n/AppLocaleProvider"
import { useAppLocale } from "../../i18n/appLocale"
import type { SharedSource } from '../../modules/shared-knowledge'

beforeAll(() => { HTMLElement.prototype.scrollIntoView = vi.fn() })
afterEach(cleanup)
const source: SharedSource = {
  knowledgeBaseId: 'course-1', knowledgeBaseName: '调查方法',
  document: { id: 'doc-1', filename: '课件.txt', mediaType: 'text/plain', sizeBytes: 1000, parseId: 'parse-1', status: 'ready', knowledgeStatus: 'ready', indexStatus: 'ready', knowledgeError: null, indexError: null, errorMessage: null, warnings: [], createdAt: '2026-09-08', knowledge: { summary: '课堂材料', topics: [{ title: '访谈方法', summary: '围绕访谈组织材料', segmentIds: ['s29'] }], relations: [] } },
  segments: Array.from({ length: 30 }, (_, index) => ({ id: `s${index}`, parseId: 'parse-1', ordinal: index, kind: index === 29 ? 'heading' : 'paragraph', text: `课堂原文 ${index}`, location: { page: null, headingPath: index === 29 ? ['最后一章'] : [], paragraph: index + 1, lineStart: null, lineEnd: null, charStart: null, charEnd: null, blockIndex: null } })),
}
it('keeps professional pagination and opens an anchored segment on its own page', () => {
  render(<ReadOnlyMaterialReader source={source} selectedSegmentId="s29" onBack={() => {}} />)
  expect(screen.getByText('第 2 / 2 页')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '课堂原文 29' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '上一页' }))
  expect(screen.getByText('课堂原文 0')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '新建编码' })).not.toBeInTheDocument()
})
it('locates knowledge in the original document while retaining a mounted Agent panel', () => {
  render(<ReadOnlyMaterialReader source={source} onBack={() => {}} agentPanel={<textarea aria-label="学习草稿" />} />)
  fireEvent.click(screen.getByRole('tab', { name: 'Agent' }))
  fireEvent.change(screen.getByRole('textbox', { name: '学习草稿' }), { target: { value: '问题草稿' } })
  fireEvent.click(screen.getByRole('tab', { name: '知识点' }))
  fireEvent.click(screen.getByRole('button', { name: '访谈方法' }))
  expect(screen.getByText('第 2 / 2 页')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('tab', { name: 'Agent' }))
  expect(screen.getByRole('textbox', { name: '学习草稿' })).toHaveValue('问题草稿')
})

it('uses the active interface language for search, pagination, and evidence without translating the source', () => {
  function LocaleSwitch() {
    const { setLocale } = useAppLocale()
    return <button onClick={() => setLocale('zh-CN')}>中文界面</button>
  }
  window.localStorage.setItem('qunxue.interface-locale', 'en-US')
  try {
    render(<AppLocaleProvider><LocaleSwitch /><ReadOnlyMaterialReader source={source} selectedSegmentId="s29" onBack={() => {}} agentPanel={<textarea aria-label="Draft fixture" />} /></AppLocaleProvider>)
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '课堂原文 29' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Go to 最后一章 · Paragraph 30' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Find in document' }))
    const search = screen.getByRole('searchbox', { name: 'Find in document' })
    fireEvent.change(search, { target: { value: 'Paragraph 30' } })
    expect(screen.getByText('1 match')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '课堂原文 29' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Agent' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Draft fixture' }), { target: { value: 'keep my draft' } })
    fireEvent.click(screen.getByRole('button', { name: '中文界面' }))
    expect(screen.getByRole('textbox', { name: 'Draft fixture' })).toHaveValue('keep my draft')
    expect(screen.getByRole('searchbox', { name: '在材料中查找' })).toHaveValue('Paragraph 30')
    expect(screen.getByText('1 处命中')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'no possible match here' } })
    expect(screen.getByText('没有匹配的原文。换个词试试。')).toBeInTheDocument()
  } finally {
    window.localStorage.removeItem('qunxue.interface-locale')
  }
})

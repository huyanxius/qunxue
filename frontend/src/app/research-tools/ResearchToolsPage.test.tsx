import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleProvider } from '../../i18n/AppLocaleProvider'
import { useAppLocale, type AppLocale } from '../../i18n/appLocale'
import { ResearchToolsPage } from './ResearchToolsPage'

vi.mock('./ResearchToolsShader', () => ({ ResearchToolsShader: () => null }))

const localeKey = 'qunxue.interface-locale'
const origin = '/research/tools'
const codingPath = '/research/materials?entry=batch-coding'
const interviewsPath = '/research/materials?view=interviews'

const cases = [
  {
    locale: 'zh-CN',
    region: '研究工具列表',
    title: '研究工具',
    names: ['质性编码', '数据清洗', '问卷分析', '访谈整理'],
    descriptions: ['标记原文，建立编码与主题', '处理缺失、重复与异常', '暂未开放', '转写、分段并整理访谈'],
    links: ['打开质性编码', '打开访谈整理'],
  },
  {
    locale: 'en-US',
    region: 'Research tools list',
    title: 'Research tools',
    names: ['Qualitative coding', 'Data cleaning', 'Survey analysis', 'Interview notes'],
    descriptions: ['Mark excerpts and build codes and themes', 'Handle missing values, duplicates, and anomalies', 'Not yet available', 'Transcribe, segment, and organize interviews'],
    links: ['Open Qualitative coding', 'Open Interview notes'],
  },
] as const

function RouteProbe() {
  const { pathname, search } = useLocation()
  const { setLocale } = useAppLocale()

  return (
    <>
      <button type="button" onClick={() => setLocale('en-US')}>Switch test locale</button>
      <output aria-label="Current route">{pathname + search}</output>
    </>
  )
}

function renderTools(locale: AppLocale) {
  window.localStorage.setItem(localeKey, locale)
  render(
    <MemoryRouter initialEntries={[origin]}>
      <AppLocaleProvider>
        <RouteProbe />
        <ResearchToolsPage />
      </AppLocaleProvider>
    </MemoryRouter>,
  )
}

afterEach(() => {
  cleanup()
  window.localStorage.removeItem(localeKey)
})

it.each(cases)('uses $locale for accessible tool UI without changing the destinations', ({ locale, region, title, names, descriptions, links }) => {
  renderTools(locale)

  const page = within(screen.getByRole('region', { name: region }))
  expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible()
  const cards = page.getAllByRole('article')
  expect(cards).toHaveLength(names.length)
  names.forEach((name, index) => {
    const card = within(cards[index]!)
    expect(card.getByRole('heading', { name, level: 2 })).toBeVisible()
    expect(card.getByText(descriptions[index]!)).toBeVisible()
  })

  const coding = page.getByRole('link', { name: links[0] })
  const interviews = page.getByRole('link', { name: links[1] })
  expect(page.getAllByRole('link')).toHaveLength(2)
  expect(coding).toHaveAttribute('href', codingPath)
  expect(interviews).toHaveAttribute('href', interviewsPath)
  expect(within(cards[1]!).queryByRole('link')).not.toBeInTheDocument()
  expect(cards[2]).toHaveAttribute('aria-disabled', 'true')
  expect(within(cards[2]!).queryByRole('link')).not.toBeInTheDocument()

  const current = screen.getByLabelText('Current route')
  fireEvent.click(coding)
  expect(current).toHaveTextContent(codingPath)
  fireEvent.click(interviews)
  expect(current).toHaveTextContent(interviewsPath)
})

it('updates the existing controls when the interface locale changes', () => {
  renderTools('zh-CN')
  const originalRegion = screen.getByRole('region', { name: '研究工具列表' })
  const originalLink = within(originalRegion).getByRole('link', { name: '打开质性编码' })
  originalLink.focus()
  fireEvent.click(screen.getByRole('button', { name: 'Switch test locale' }))

  expect(screen.getByRole('region', { name: 'Research tools list' })).toBe(originalRegion)
  const updatedLink = within(originalRegion).getByRole('link', { name: 'Open Qualitative coding' })
  expect(updatedLink).toBe(originalLink)
  expect(updatedLink).toHaveFocus()
  expect(screen.getByLabelText('Current route')).toHaveTextContent(origin)
})

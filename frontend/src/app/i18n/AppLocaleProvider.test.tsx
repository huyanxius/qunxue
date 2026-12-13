import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { AppLocaleProvider } from './AppLocaleProvider'
import { useAppLocale } from '../../i18n/appLocale'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

const localeKey = 'qunxue.interface-locale'

function LocaleProbe() {
  const { locale, setLocale, text } = useAppLocale()
  return (
    <>
      <span>{text('工作台', 'Workbench')}</span>
      <span>{locale}</span>
      <button type="button" onClick={() => setLocale('zh-CN')}>中文</button>
      <button type="button" onClick={() => setLocale('en-US')}>English</button>
    </>
  )
}

it('shares one locale across the app and updates the document language', () => {
  render(<AppLocaleProvider><LocaleProbe /></AppLocaleProvider>)

  fireEvent.click(screen.getByRole('button', { name: 'English' }))

  expect(screen.getByText('Workbench')).toBeVisible()
  expect(screen.getByText('en-US')).toBeVisible()
  expect(document.documentElement).toHaveAttribute('lang', 'en')
  expect(localStorage.getItem(localeKey)).toBe('en-US')
})

it('keeps the workspace mounted and restores the document language when storage is blocked', () => {
  const previousLanguage = document.documentElement.lang
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('Storage unavailable', 'SecurityError')
  })

  const view = render(<AppLocaleProvider><LocaleProbe /></AppLocaleProvider>)
  expect(screen.getByText('工作台')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'English' }))
  expect(screen.getByText('Workbench')).toBeVisible()
  expect(document.documentElement).toHaveAttribute('lang', 'en')
  view.unmount()
  expect(document.documentElement.lang).toBe(previousLanguage)
})

it('does not replace an unreadable preference with a guessed default or a preview', () => {
  localStorage.setItem(localeKey, 'en-US')
  const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('Read denied', 'SecurityError')
  })
  const write = vi.spyOn(Storage.prototype, 'setItem')
  render(<AppLocaleProvider><LocaleProbe /></AppLocaleProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'English' }))
  fireEvent.click(screen.getByRole('button', { name: '中文' }))
  expect(screen.getByText('工作台')).toBeVisible()
  expect(write).not.toHaveBeenCalled()
  read.mockRestore()
  expect(localStorage.getItem(localeKey)).toBe('en-US')
})

it('honors a readable preference and subsequent choices without evicting data when storage is full', () => {
  localStorage.setItem(localeKey, 'en-US')
  localStorage.setItem('other-preference', 'preserved')
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage full', 'QuotaExceededError')
  })

  render(<AppLocaleProvider><LocaleProbe /></AppLocaleProvider>)
  expect(screen.getByText('Workbench')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '中文' }))
  expect(screen.getByText('工作台')).toBeVisible()
  expect(document.documentElement).toHaveAttribute('lang', 'zh-CN')
  expect(write).toHaveBeenCalledWith(localeKey, 'zh-CN')
  expect(localStorage.getItem(localeKey)).toBe('en-US')
  expect(localStorage.getItem('other-preference')).toBe('preserved')
})

import { createContext, useContext } from 'react'

export type AppLocale = 'zh-CN' | 'en-US'

export type AppLocaleContextValue = {
  locale: AppLocale
  setLocale(locale: AppLocale): void
  text(zh: string, en: string): string
}

const defaultLocaleContext: AppLocaleContextValue = {
  locale: 'zh-CN',
  setLocale: () => undefined,
  text: (zh) => zh,
}

export const AppLocaleContext = createContext(defaultLocaleContext)

export function useAppLocale() {
  return useContext(AppLocaleContext)
}

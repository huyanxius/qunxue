import { useEffect, useMemo, useState } from 'react'
import type { PropsWithChildren } from 'react'

import { AppLocaleContext, type AppLocale, type AppLocaleContextValue } from './appLocale'

export type { AppLocale } from './appLocale'

const localeStorageKey = 'qunxue.interface-locale'

function storedLocale(): AppLocale {
  if (typeof window === 'undefined') return 'zh-CN'
  return window.localStorage.getItem(localeStorageKey) === 'en-US' ? 'en-US' : 'zh-CN'
}

export function AppLocaleProvider({ children }: PropsWithChildren) {
  const [initialLocale] = useState(() => {
    try {
      return storedLocale()
    } catch {
      // Don't overwrite a preference we couldn't read with the default.
      return undefined
    }
  })
  const [locale, setLocale] = useState<AppLocale>(initialLocale ?? 'zh-CN')

  useEffect(() => {
    const previousLanguage = document.documentElement.lang
    document.documentElement.lang = locale === 'en-US' ? 'en' : 'zh-CN'
    return () => {
      document.documentElement.lang = previousLanguage
    }
  }, [locale])

  useEffect(() => {
    if (initialLocale === undefined) return
    try {
      window.localStorage.setItem(localeStorageKey, locale)
    } catch {
      // The selected language remains active even if the cache is full.
    }
  }, [initialLocale, locale])

  const value = useMemo<AppLocaleContextValue>(() => ({
    locale,
    setLocale,
    text: (zh, en) => (locale === 'en-US' ? en : zh),
  }), [locale])

  return <AppLocaleContext.Provider value={value}>{children}</AppLocaleContext.Provider>
}

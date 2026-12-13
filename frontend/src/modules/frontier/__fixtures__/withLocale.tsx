import type { ReactNode } from 'react'
import { AppLocaleContext, type AppLocale } from '../../../i18n/appLocale'

// Keep one provider identity on rerender, as in the application shell.
export function withLocale(locale: AppLocale, children: ReactNode) {
  return <AppLocaleContext.Provider value={{
    locale,
    setLocale: () => undefined,
    text: (zh, en) => locale === 'en-US' ? en : zh,
  }}>{children}</AppLocaleContext.Provider>
}

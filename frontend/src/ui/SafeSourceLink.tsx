import type { ReactNode } from 'react'

function sourceHref(value: string | null | undefined): string | null {
  if (!value || Array.from(value).some((char) => {
    const code = char.charCodeAt(0)
    return code <= 32 || code === 127 || char === '\\'
  })) return null
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    // Require an authored absolute URL, not the URL parser's repaired "https:example" form.
    return /^https?:\/\//i.test(value) ? url.href : null
  } catch {
    return null
  }
}

export function SafeSourceLink({ href, children, newTab = false, className }: {
  href?: string | null
  className?: string
  children: ReactNode
  newTab?: boolean
}) {
  const safeHref = sourceHref(href)
  return safeHref
    ? <a className={className} href={safeHref} target={newTab ? '_blank' : undefined} rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>
}

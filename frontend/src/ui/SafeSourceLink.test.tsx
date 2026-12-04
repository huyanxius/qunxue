import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import { SafeSourceLink } from './SafeSourceLink'

afterEach(cleanup)

it.each([
  'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\nscript:alert(1)',
  'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)',
  'file:///private.txt', 'ftp://example.test/file', 'mailto:user@example.test',
  '//example.test/path', '/local', 'https:example.test', 'https://user:password@example.test',
  'https://example.test/\u0000', 'https://example.test\\@evil.test', 'https://[broken', '', null,
])('renders unsupported source as text: %s', (href) => {
  render(<SafeSourceLink href={href} newTab>{'<img src=x onerror=alert(1)>'}</SafeSourceLink>)
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
  expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeVisible()
  expect(document.querySelector('img,script')).toBeNull()
})

it.each(['https://example.test/paper?a=1&b=2#note', 'http://example.test/paper'])(
  'preserves ordinary source and opener protection: %s', (href) => {
    render(<SafeSourceLink href={href} newTab>Source</SafeSourceLink>)
    expect(screen.getByRole('link', { name: 'Source' })).toHaveAttribute('href', href)
    expect(screen.getByRole('link')).toHaveAttribute('target', '_blank')
    expect(screen.getByRole('link')).toHaveAttribute('rel', 'noopener noreferrer')
  },
)

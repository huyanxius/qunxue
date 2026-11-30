import { marked } from 'marked'

// Printable fragments contain text and layout, not their own network resources or runtime.
export const PRINT_DOCUMENT_POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`

const printableElements = new Set([
  'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'cite', 'code', 'dd', 'del', 'div',
  'dl', 'dt', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'li', 'ol', 'p',
  'pre', 's', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'tr', 'u', 'ul',
])
const printableClasses = /^(?:csl-[\w-]+|language-[\w-]+)$/
const htmlNamespace = 'http://www.w3.org/1999/xhtml'

export function escapePrintHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function printLinkHref(value: string) {
  // Use the same vocabulary for citation and document links. The base is only for
  // checking the protocol; leave the original relative path or fragment intact.
  if (Array.from(value).some((character) => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127
  })) return null
  const raw = value.trim()
  if (!raw) return null
  try {
    const parsed = new URL(raw, 'https://print.invalid/')
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? raw : null
  } catch {
    return null
  }
}

export function sanitizePrintMarkup(markup: string) {
  // Both the input and the serialization target are inert template fragments.
  const source = document.createElement('template')
  source.innerHTML = markup
  const safe = document.createElement('template')

  function copy(node: Node, parent: DocumentFragment | HTMLElement) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(node.textContent ?? ''))
      return
    }
    if (!(node instanceof Element) || node.namespaceURI !== htmlNamespace) return
    const name = node.localName
    if (name === 'img') {
      const alt = node.getAttribute('alt')
      if (alt) parent.append(document.createTextNode(alt))
      return
    }
    if (!printableElements.has(name)) return

    const element = document.createElement(name)
    if (name === 'a') {
      const href = printLinkHref(node.getAttribute('href') ?? '')
      if (href !== null) element.setAttribute('href', href)
    }
    const title = node.getAttribute('title')
    if (title) element.setAttribute('title', title)
    const classNames = (node.getAttribute('class') ?? '').split(/\s+/).filter(
      (value) => printableClasses.test(value),
    )
    if (classNames.length) element.className = classNames.join(' ')
    const numericAttributes = name === 'ol'
      ? ['start']
      : name === 'td' || name === 'th' ? ['rowspan', 'colspan'] : []
    for (const attribute of numericAttributes) {
      const value = node.getAttribute(attribute)
      if (value && /^\d{1,5}$/.test(value)) element.setAttribute(attribute, value)
    }
    for (const child of node.childNodes) copy(child, element)
    parent.append(element)
  }

  for (const node of source.content.childNodes) copy(node, safe.content)
  return safe.innerHTML
}

export function renderPrintMarkdown(markdown: string) {
  const literalHtml = markdown.replace(/<(?=\/?[A-Za-z!])/g, '&lt;')
  return sanitizePrintMarkup(marked.parse(literalHtml, { async: false }))
}

export function openPrintPreview(html: string, blockedMessage: string) {
  // We need the blank window's handle to write/focus/print. Sever its opener before
  // adding any content rather than passing noopener and losing the handle.
  const preview = window.open('', '_blank')
  if (!preview) throw new Error(blockedMessage)
  try {
    preview.opener = null
    if (preview.opener !== null) throw new Error(blockedMessage)
    preview.document.write(html)
    preview.document.close()
    preview.focus()
    const print = () => {
      if (!preview.closed) preview.print()
    }
    if (preview.document.readyState === 'complete') print()
    else preview.addEventListener('load', print, { once: true })
    return preview
  } catch (error) {
    preview.close()
    throw error
  }
}

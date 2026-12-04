import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildResearchReportHtml, openResearchReportPrintWindow } from '../modules/research-agent'
import { buildPrintableDocument } from '../modules/research-document'
import { openPrintPreview, printLinkHref, sanitizePrintMarkup } from '../ui/printDocument'

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')
const regular = 'https://example.test/source?x=1&y=2'
const retired = 'ftp://example.test/archive'
const report = {
  title: 'Field notes & sources',
  subtitle: 'Report fixture',
  meta: ['Two sources'],
  notice: 'Synthetic print fixture.',
  sections: [{
    question: 'How was care organized?',
    answer: `## Observations\n\n**Shared reading** [archive](${retired}).\n\n[Local](/notes#one)`,
  }],
  references: [
    { index: 1, group: 'web' as const, title: 'Ordinary source', detail: 'Page 4', url: regular },
    { index: 2, group: 'web' as const, title: 'Retired archive', detail: null, url: retired },
  ],
}

afterEach(() => vi.restoreAllMocks())

describe('shared print policy', () => {
  it('drops active markup and event attributes while preserving ordinary research text', () => {
    const doc = parse(sanitizePrintMarkup(
      '<script>alert(1)</script><iframe srcdoc="bad"></iframe><svg onload="bad()"><a>bad</a></svg>' +
      '<form action="/api/session/logout"><input name="x"></form>' +
      '<p onclick="bad()" style="background:url(https://evil.invalid)">Normal <strong>text</strong></p>' +
      '<a href="java&#x09;script:alert(1)" onmouseover="bad()">Unsafe link</a>' +
      '<img src="https://evil.invalid/track" onerror="bad()" alt="Safe caption">',
    ))
    expect(doc.querySelector('script,iframe,svg,form,input,img,[onclick],[onerror],[onmouseover],[style]')).toBeNull()
    expect(doc.querySelector('a')?.hasAttribute('href')).toBe(false)
    expect(doc.querySelector('strong')?.textContent).toBe('text')
    expect(doc.body.textContent).toContain('Safe caption')
  })

  it.each([regular, 'http://example.test/info', '/paper#note', '../appendix', '#end'])(
    'preserves ordinary links: %s',
    (url) => expect(printLinkHref(url)).toBe(url),
  )

  it.each(['', ' ', retired, 'file:///notes.txt', 'mailto:author@example.test', 'http://[broken'])(
    'does not make an unsupported location into a printable link: %s',
    (url) => expect(printLinkHref(url)).toBeNull(),
  )

  it('keeps text, bibliography classes, table structure, and only documented link attributes', () => {
    const html = sanitizePrintMarkup(
      '<div class="csl-bib-body unrelated"><p title="Entry">Care <em>studies</em></p>' +
      '<table><tr><td colspan="2">A</td></tr></table>' +
      '<a href="/reference?x=1&amp;y=2" target="_blank" download>Source</a>' +
      '<img src="/thumbnail" alt="Map caption"><details><summary>Extra</summary></details></div>',
    )
    const doc = parse(html)
    expect(doc.querySelector('.csl-bib-body')?.className).toBe('csl-bib-body')
    expect(doc.querySelector('p[title="Entry"] em')?.textContent).toBe('studies')
    expect(doc.querySelector('table tbody td')?.getAttribute('colspan')).toBe('2')
    const link = doc.querySelector('a')
    expect(link?.getAttribute('href')).toBe('/reference?x=1&y=2')
    expect(link?.getAttributeNames()).toEqual(['href'])
    expect(doc.querySelector('img, details')).toBeNull()
    expect(doc.body.textContent).toContain('Map caption')
  })

  it('uses the same URL policy in report body and direct references', () => {
    const doc = parse(buildResearchReportHtml(report))
    expect(doc.title).toBe(report.title)
    expect(doc.querySelector('header svg')).not.toBeNull()
    expect(doc.querySelector('main strong')?.textContent).toBe('Shared reading')
    expect(doc.querySelector('main a[href]')?.getAttribute('href')).toBe('/notes#one')
    expect([...doc.querySelectorAll('.references a')].map((a) => a.getAttribute('href'))).toEqual([
      regular,
    ])
    expect(doc.querySelector('.references span.url')?.textContent).toBe(retired)
    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'))
      .toContain("default-src 'none'")
  })

  it('uses the same URL policy in manuscript body and CSL bibliography', () => {
    const doc = parse(buildPrintableDocument({
      title: 'Care practices',
      templateId: 'custom',
      sections: [{ title: 'Findings', markdown: `[source](${regular}) [archive](${retired})` }],
      bibliographyHtml: '<div class="csl-entry"><i>Care studies</i> <a href="/notes">Note</a>' +
        ` <a href="${retired}">Old catalog</a></div>`,
      citationAudit: [],
      customCss: '.title-page { color: rgb(12, 34, 56); }',
    }))
    expect(doc.title).toBe('Care practices')
    expect([...doc.querySelectorAll('main a[href]')].map((a) => a.getAttribute('href'))).toEqual([
      regular,
    ])
    expect(doc.querySelector('.csl-entry i')?.textContent).toBe('Care studies')
    expect([...doc.querySelectorAll('.bibliography a[href]')].map((a) => a.getAttribute('href')))
      .toEqual(['/notes'])
    expect(doc.querySelector('style')?.textContent).toContain('rgb(12, 34, 56)')
    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'))
      .toContain("default-src 'none'")
  })
})

describe('print preview context', () => {
  function fakeWindow(readyState: DocumentReadyState) {
    const preview = {
      opener: window,
      document: { readyState, write: vi.fn(), close: vi.fn() },
      focus: vi.fn(),
      print: vi.fn(),
      close: vi.fn(),
      closed: false,
      load: new EventTarget(),
      addEventListener(type: string, listener: EventListener, options: AddEventListenerOptions) {
        this.load.addEventListener(type, listener, options)
      },
    }
    vi.spyOn(window, 'open').mockReturnValue(preview as unknown as Window)
    return preview
  }

  it('severs the opener before the report writes and focuses/prints once when ready', () => {
    const preview = fakeWindow('complete')
    preview.document.write.mockImplementation(() => expect(preview.opener).toBeNull())
    openResearchReportPrintWindow(report)
    expect(preview.document.write).toHaveBeenCalledOnce()
    expect(preview.document.close).toHaveBeenCalledOnce()
    expect(preview.focus).toHaveBeenCalledOnce()
    expect(preview.print).toHaveBeenCalledOnce()
    expect(preview.close).not.toHaveBeenCalled()
  })

  it('schedules exactly one normal print after a document that is loading', () => {
    const preview = fakeWindow('loading')
    openPrintPreview('<p>Manuscript preview</p>', 'Blocked')
    expect(preview.focus).toHaveBeenCalledOnce()
    expect(preview.print).not.toHaveBeenCalled()
    preview.load.dispatchEvent(new Event('load'))
    preview.load.dispatchEvent(new Event('load'))
    expect(preview.print).toHaveBeenCalledOnce()
  })

  it('keeps per-caller blocked-popup feedback and closes a failed write', () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    expect(() => openPrintPreview('Ordinary document', 'Blocked message')).toThrow('Blocked message')
    vi.restoreAllMocks()
    const preview = fakeWindow('complete')
    preview.document.write.mockImplementation(() => { throw new Error('Write unavailable') })
    expect(() => openPrintPreview('Ordinary document', 'Blocked')).toThrow('Write unavailable')
    expect(preview.close).toHaveBeenCalledOnce()
    expect(preview.print).not.toHaveBeenCalled()
  })
})

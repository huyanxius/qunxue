import CSL from 'citeproc'

import asaStyle from '../csl/american-sociological-association.csl?raw'
import gbStyle from '../csl/china-national-standard-gb-t-7714-2015-author-date.csl?raw'
import chicagoStyle from '../csl/chicago-author-date.csl?raw'
import enUsLocale from '../csl/locales-en-US.xml?raw'
import zhCnLocale from '../csl/locales-zh-CN.xml?raw'
import { sanitizePrintMarkup } from '../../../ui/printDocument'
import { getCustomCslStyle, prepareBibliography, type PreparedBibliography } from './documentCslRegistry'
import type { ExportCitation } from './documentExport'

const STYLE_XML: Record<string, string> = {
  'american-sociological-association': asaStyle,
  'china-national-standard-gb-t-7714-2015-author-date': gbStyle,
  'chicago-author-date': chicagoStyle,
}

const LOCALE_XML: Record<string, string> = {
  'en-US': enUsLocale,
  'zh-CN': zhCnLocale,
}

export function renderBibliography({ items, styleId, locale: localeName }: PreparedBibliography) {
  const style = getCustomCslStyle(styleId) ?? STYLE_XML[styleId]
  if (!style) throw new Error(`未找到 CSL 样式：${styleId}`)
  const itemById = Object.fromEntries(items.map((item) => [item.id, item]))
  const locale = LOCALE_XML[localeName] ?? LOCALE_XML['en-US']
  const processor = new CSL.Engine({
    retrieveItem: (id: string) => itemById[id],
    retrieveLocale: () => locale,
  }, style, localeName, true)
  processor.setOutputFormat('html')
  processor.updateItems(items.map((item) => item.id))
  const bibliography = processor.makeBibliography()
  if (!bibliography) return ''
  const [parameters, entries] = bibliography
  return sanitizePrintMarkup(`${parameters.bibstart}${entries.join('')}${parameters.bibend}`)
}

export function formatBibliography(
  citations: ExportCitation[],
  options: Parameters<typeof prepareBibliography>[1],
) {
  const prepared = prepareBibliography(citations, options)
  return prepared ? renderBibliography(prepared) : ''
}

import type { ExportCitation } from './documentExport'

type BibliographyOptions = { styleId: string; locale: string; customStyleXml?: string }
type CslItem = NonNullable<ExportCitation['csl']>

const customStyles = new Map<string, string>()

export function registerCustomCslStyle(styleId: string, xml: string) {
  const normalizedId = styleId.trim()
  if (!normalizedId || !xml.includes('<style')) throw new Error('CSL 样式文件无效。')
  customStyles.set(normalizedId, xml)
  return normalizedId
}

export function getCustomCslStyle(styleId: string) {
  return customStyles.get(styleId)
}

export function prepareBibliography(citations: ExportCitation[], options: BibliographyOptions) {
  if (options.customStyleXml) registerCustomCslStyle(options.styleId, options.customStyleXml)
  const items: CslItem[] = citations.flatMap((citation) => citation.csl ? [citation.csl] : [])
  return items.length ? { items, styleId: options.styleId, locale: options.locale } : null
}

export type PreparedBibliography = NonNullable<ReturnType<typeof prepareBibliography>>
export type RenderDocumentBibliography = (prepared: PreparedBibliography) => string

export function loadDocumentBibliography() {
  return import('./documentBibliography')
}

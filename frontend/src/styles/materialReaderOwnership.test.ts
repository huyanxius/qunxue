import { readFileSync } from 'node:fs'
import { parse } from 'postcss'
import { describe, expect, it } from 'vitest'

const text = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const base = '../modules/research-materials/'
const readerName = '../ui/document-reader.css'
const privateName = base + 'research-materials.css'
const shared = parse(text(readerName))
const privateStyles = parse(text(privateName))
const core = parse(text('../ui/workspace-controls.css'))
const has = (root: typeof shared, selector: string) => {
  let found = false
  root.walkRules((rule) => { if (rule.selectors.includes(selector)) found = true })
  return found
}

describe('Public reading and private workspace styles', () => {
  it('owns original-text layout in the shared reader, not in editor, archival or coding paint', () => {
    for (const selector of [
      '.qx-reader', '.qx-reader__scroll', '.qx-reader__doc', '.qx-segment__text',
      '.qx-reader__search', '.qx-reader__chapter-tree', '.qx-reader__pagination',
    ]) {
      expect(has(shared, selector), selector).toBe(true)
      expect(has(privateStyles, selector), selector).toBe(false)
    }
    for (const selector of [
      '.qx-materials__shell', '.qx-library', '.qx-code-node',
      '.qx-reader__code-tree', '.qx-reader__coding-actions', '.qx-coded-text',
    ]) {
      expect(has(privateStyles, selector), selector).toBe(true)
      expect(has(shared, selector), selector).toBe(false)
    }
  })

  it('keeps course error notices available without either reader or editor CSS', () => {
    for (const selector of ['.qx-message', '.qx-message.is-error', '.qx-icon-button']) {
      expect(has(core, selector), selector).toBe(true)
      expect(has(privateStyles, selector), selector).toBe(false)
      expect(has(shared, selector), selector).toBe(false)
    }
  })

  it('loads the reader with its owning entries and defers only private view code', () => {
    for (const entry of [
      '../app/courses/ReadOnlyMaterialReader.tsx',
      '../modules/teaching-assistant/student/StudentActivityDetail.tsx',
      '../modules/teaching-assistant/teacher/TeacherSources.tsx',
    ]) {
      const source = text(entry)
      expect(source, entry).toMatch(/import ['"](?:\.\.\/)+ui\/document-reader\.css['"]/)
      expect(source, entry).not.toContain('research-materials.css')
    }
    expect(text(base + 'ResearchMaterialsPanel.tsx')).toMatch(/import ['"]\.\.\/\.\.\/ui\/document-reader\.css['"][\s\S]+import ['"]\.\/research-materials\.css['"]/)
    expect(text(base + 'ResearchAnalysisPanel.tsx')).toContain("import './research-materials.css'")
    const index = text(base + 'index.ts')
    expect(index).not.toMatch(/export \{ Research(Materials|Analysis)Panel \} from '\.\/Research/)
    expect(index).toContain("export { ResearchMaterialsPanel } from './materialPanelEntries'")
    expect(index).toContain("export { ResearchAnalysisPanel } from './materialPanelEntries'")
    expect(index).toContain("export { MaterialReaderView } from './materialPanelEntries'")
    expect(index).not.toContain("from './MaterialReaderView'")
    const lazyEntries = text(base + 'materialPanelEntries.tsx')
    expect(lazyEntries).toContain("lazy(() => import('./ResearchMaterialsPanel')")
    expect(lazyEntries).toContain("lazy(() => import('./ResearchAnalysisPanel')")
    expect(lazyEntries).toContain("lazy(() => import('./MaterialReaderView')")
    expect(text(base + 'MaterialReaderView.tsx')).toContain("import '../../ui/document-reader.css'")
    expect(text(base + 'MaterialReaderView.tsx')).toContain("import './research-materials.css'")
    expect(text(base + 'ResearchMaterialsPanel.tsx')).toContain("import { MaterialReaderView, type ReaderHeading } from './MaterialReaderView'")
    expect(lazyEntries).not.toMatch(/\.css['"]/)
    expect(text('../styles/theme.css')).not.toContain('document-reader.css')
    // Reader CSS may arrive after its course/shell overrides. Negated owner
    // guards and keyboard focus guard must not depend on insertion order.
    expect(has(shared, '.coding-workspace__navigation:where(:not(.course-reading-workspace__navigation))')).toBe(true)
    expect(has(shared, '.qx-reader__search-field input:where(:not(:focus-visible))')).toBe(true)
    expect(has(shared, '.coding-workspace:where(:not(.course-reading-workspace)) .qx-reader__tools')).toBe(true)
    expect(lazyEntries).toContain('href=""')
    expect(lazyEntries).toContain('canReload={!embedded}')
    expect(lazyEntries).toContain("canReload={presentation === 'workspace' && !onClose}")
    expect(lazyEntries).not.toContain('window.location')
  })
})

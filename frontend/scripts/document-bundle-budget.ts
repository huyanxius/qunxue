import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'

const editorSource = 'src/app/research-workspace/ResearchDocumentWorkbench.tsx'
const optionalExportPackage = /\/node_modules\/(citeproc|docx)\//
const onDemandGraphPackage = /\/node_modules\/(@xyflow\/(?:react|system))\//
// Main's ordinary editor static increment is ~168 kB. The existing startup
// gate owns its separate limit; reserve roughly 10% headroom here.
const editorBudget = 185_000

function normalized(id: string) {
  return id.replaceAll('\\', '/').split('?')[0]
}

export function documentBundleBudget(): Plugin {
  let root: string
  return {
    name: 'qunxue:document-bundle-budget',
    apply: 'build',
    configResolved(config) {
      root = config.root
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const output = Object.values(bundle)
        const startupId = normalized(resolve(root, 'index.html'))
        const editorId = normalized(resolve(root, editorSource))
        const startup = output.find((asset) => asset.type === 'chunk' && asset.isEntry
          && asset.facadeModuleId && normalized(asset.facadeModuleId) === startupId)
        const editor = output.find((asset) => asset.type === 'chunk' && asset.facadeModuleId
          && normalized(asset.facadeModuleId) === editorId)
        if (!startup || !editor) this.error('Bundle budget: expected SPA and lazy research document entries')

        const closure = (entry: string, label: string) => {
          const files = new Set<string>()
          const pending = [entry]
          while (pending.length) {
            const file = pending.pop()!
            if (files.has(file)) continue
            const asset = bundle[file]
            if (!asset) this.error(`Bundle budget (${label}): missing asset ${file}`)
            files.add(file)
            if (asset.type !== 'chunk') continue
            const leaked = asset.moduleIds.map(normalized).map((id) => id.match(optionalExportPackage)?.[1]).find(Boolean)
            if (leaked) this.error(`Bundle budget (${label}): export-only ${leaked} entered the static dependency graph`)
            const graph = asset.moduleIds.map(normalized).filter((id) => !id.endsWith('.css'))
              .map((id) => id.match(onDemandGraphPackage)?.[1]).find(Boolean)
            if (graph) this.error(`Bundle budget (${label}): graph-only ${graph} entered the static dependency graph`)
            pending.push(...asset.imports, ...(asset.viteMetadata?.importedCss ?? []))
          }
          return files
        }
        const home = closure(startup.fileName, 'startup')
        if (home.has(editor.fileName)) this.error('Bundle budget: research document is no longer lazy')
        const document = closure(editor.fileName, 'ordinary research document')
        const increment = [...document].filter((file) => !home.has(file))

        const compressedBytes = (files: Iterable<string>) => {
          let bytes = 0
          for (const file of files) {
            const asset = bundle[file]
            bytes += gzipSync(asset.type === 'chunk' ? asset.code : asset.source).length
          }
          return bytes
        }
        const homeBytes = compressedBytes(home)
        const editorBytes = compressedBytes(increment)
        console.log(`Startup static JS/CSS gzip: ${homeBytes} B (${home.size} files)`)
        console.log(`Ordinary research document, incremental static JS/CSS gzip: ${editorBytes} B `
          + `(limit ${editorBudget} B, ${increment.length} files)`)
        if (editorBytes > editorBudget) {
          this.error(`Bundle budget (ordinary research document): exceeds gzip limit by ${editorBytes - editorBudget} B`)
        }
      },
    },
  }
}

import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

const [root, out, receipt] = process.argv.slice(2)
const fromFrontend = createRequire(join(root, 'package.json'))
const { build, version, rolldownVersion } = await import(pathToFileURL(fromFrontend.resolve('vite')))
const assets = []
let publicDir
const inside = p => p?.startsWith(root + '/') ? relative(root, p) : p
await build({
  root,
  build: { outDir: out, emptyOutDir: true },
  plugins: [{
    name: 'qunxue:asset-copy-origins',
    enforce: 'post',
    configResolved(config) { publicDir = config.publicDir ? inside(config.publicDir) : null },
    generateBundle: {
      order: 'post',
      handler(_options, output) {
        for (const asset of Object.values(output)) {
          if (asset.type !== 'asset') continue
          assets.push({
            file: asset.fileName,
            sha256: createHash('sha256').update(asset.source).digest('hex'),
            originals: (asset.originalFileNames ?? []).map(inside),
          })
        }
      },
    },
  }],
})
await writeFile(receipt, JSON.stringify({ node: process.version, vite: version,
  rolldown: rolldownVersion, publicDir, assets }))

import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [root, outDir, toolInfo] = process.argv.slice(2)
const fromFrontend = createRequire(join(root, 'package.json'))
const vite = await import(pathToFileURL(fromFrontend.resolve('vite')))
await vite.build({
  root,
  build: { outDir, license: { fileName: '.vite/qunxue-private-license-evidence.json' } },
})
await writeFile(toolInfo, JSON.stringify({ node: process.version, vite: vite.version, rolldown: vite.rolldownVersion }))

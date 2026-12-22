// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'
import { documentBundleBudget } from './document-bundle-budget.ts'

const require = createRequire(import.meta.url)

type Case = 'optional' | 'eager' | 'oversize'
type Renderer = 'citeproc' | '@xyflow/react'

function workbenchSource(scenario: Case) {
  if (scenario === 'optional') return "export const open = () => import('../../renderer').then(({ show }) => show())"
  if (scenario === 'eager') return "import { show } from '../../renderer'\nexport const open = show"
  const payload = Buffer.concat(Array.from({ length: 8_000 }, (_, id) => (
    createHash('sha256').update(String(id)).digest()
  ))).toString('base64')
  return `export const open = () => console.log(${JSON.stringify(payload)})`
}

async function buildDocumentFixture(scenario: Case, renderer: Renderer = 'citeproc') {
  const root = await mkdtemp(join(tmpdir(), 'document-bundle-budget-'))
  const workbench = 'src/app/research-workspace/ResearchDocumentWorkbench.tsx'
  try {
    await mkdir(dirname(join(root, workbench)), { recursive: true })
    await Promise.all([
      writeFile(join(root, 'index.html'), '<script type="module" src="/src/index.ts"></script>'),
      writeFile(join(root, 'src/index.ts'), `void import('./app/research-workspace/ResearchDocumentWorkbench').then(({ open }) => open())`),
      writeFile(join(root, 'src/renderer.ts'), `import * as renderer from '${renderer}'\nexport const show = () => console.log(renderer.${renderer === 'citeproc' ? 'default.Engine' : 'ReactFlow'})`),
      writeFile(join(root, workbench), workbenchSource(scenario)),
    ])
    return await build({
      configFile: false,
      root,
      plugins: [documentBundleBudget()],
      resolve: { alias: { [renderer]: require.resolve(renderer) } },
      logLevel: 'silent',
      build: { write: false, reportCompressedSize: false },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe('document production bundle budget', () => {
  it('leaves dynamic exports out of the ordinary editor closure', async () => {
    await expect(buildDocumentFixture('optional')).resolves.toBeDefined()
  })

  it('rejects the same renderer in the ordinary editor static closure', async () => {
    await expect(buildDocumentFixture('eager')).rejects.toThrow(
      'Bundle budget (ordinary research document): export-only citeproc entered the static dependency graph',
    )
  })

  it('leaves the interactive graph out of the static editor, but allows loading it on demand', async () => {
    await expect(buildDocumentFixture('optional', '@xyflow/react')).resolves.toBeDefined()
    await expect(buildDocumentFixture('eager', '@xyflow/react')).rejects.toThrow(
      /Bundle budget \(ordinary research document\): graph-only @xyflow\/(?:react|system) entered the static dependency graph/,
    )
  })

  it('rejects a larger static editor even without an export package', async () => {
    await expect(buildDocumentFixture('oversize')).rejects.toThrow(
      'Bundle budget (ordinary research document): exceeds gzip limit by',
    )
  })
})

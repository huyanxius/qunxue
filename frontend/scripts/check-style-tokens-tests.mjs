import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { findStyleViolations } from './check-style-tokens.mjs'

const checker = new URL('./check-style-tokens.mjs', import.meta.url)

function runChecker(...styles) {
  const fixtureDir = mkdtempSync(join(tmpdir(), 'qunxue-style-check-'))
  const fixtures = styles.map((css, index) => {
    const fixture = join(fixtureDir, `fixture-${index}.css`)
    writeFileSync(fixture, css)
    return fixture
  })
  const result = spawnSync(process.execPath, [fileURLToPath(checker), ...fixtures], { encoding: 'utf8' })
  rmSync(fixtureDir, { recursive: true, force: true })
  return result
}

test('accepts structural values expressed through semantic tokens', () => {
  const result = runChecker(`
    :root {
      --spacing-tool-control: 2rem;
      --radius-compact: 4px;
      --text-meta: 0.75rem;
    }
    .control {
      min-height: var(--spacing-tool-control);
      border-radius: var(--radius-compact);
      font-size: var(--text-meta);
    }
  `)

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Style tokens: ok/)
})

test('rejects new raw structural values without policing page colors', () => {
  const result = runChecker(`
    .control {
      min-height: 1.9rem;
      border-radius: 0.35rem;
      color: #654321;
      font-size: 0.62rem;
    }
  `)

  assert.equal(result.status, 1)
  assert.match(result.stderr, /raw control size/)
  assert.match(result.stderr, /raw radius/)
  assert.match(result.stderr, /raw type size/)
  assert.doesNotMatch(result.stderr, /raw color/)
})

test('R03 reports undefined custom properties without a usable fallback', () => {
  const result = runChecker(`
    .workbench {
      background: var(--qx-color-surface-subtle);
      gap: var(--qx-space-5);
      margin: var(--local, var(--missing-backup));
    }
  `)

  assert.deepEqual(
    [...result.stderr.matchAll(/undefined custom property (--[\w-]+)/g)].map((match) => match[1]),
    ['--qx-color-surface-subtle', '--qx-space-5', '--missing-backup'],
  )
  assert.equal(result.status, 1)
})

test('R03 accepts shared declarations, theme overrides and valid fallbacks', () => {
  const result = runChecker(`
    :root { --qx-space-1: 4px; }
    [data-theme='compact'] { --qx-space-1: 2px; }
  `, `
    .workbench {
      gap: var(--qx-space-1);
      margin: var(--local, calc(1px + var(--qx-space-1)));
      content: "var(--example)" var(--optional,);
    }
  `)

  assert.equal(result.status, 0, result.stderr)
})

const hint = ".hint input[data-slot='input']::placeholder"
const dialog = '.file-dialog'
const roleChecks = {
  tokens: { 'text.supporting': '--support', 'text.primary': '--ink' },
  files: {
    'pilot.css': [
      { selector: hint, property: 'color', role: 'text.supporting' },
      { selector: dialog, property: 'color', role: 'text.primary' },
    ],
  },
}
const rootTokens = ':root { --support: #666; --ink: #111; }'
const activeSlots = `${hint} { color: var(--support); } ${dialog} { color: var(--ink); }`

function requiredRoleFailures(css, requiredRoles = roleChecks) {
  const fixtureDir = mkdtempSync(join(tmpdir(), 'qunxue-required-style-roles-'))
  try {
    const file = join(fixtureDir, 'pilot.css')
    writeFileSync(file, css)
    return findStyleViolations([file], {
      structuralFiles: [], definitionFiles: [], relativeTo: fixtureDir, requiredRoles,
    }).filter((failure) => failure.requiredRole).map((failure) => failure.message)
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true })
  }
}

test('rejects a raw declaration or a fallback at a migrated role', () => {
  for (const value of ['#666', 'var(--support, #666)']) {
    const failures = requiredRoleFailures(`${rootTokens} ${activeSlots.replace('var(--support)', value)}`)
    assert.equal(failures.length, 1)
    assert.match(failures[0], /text\.supporting.+expected var\(--support\)/)
  }
})

test('rejects an existing token for a different semantic role', () => {
  const failures = requiredRoleFailures(`${rootTokens} ${activeSlots.replace('var(--support)', 'var(--ink)')}`)
  assert.equal(failures.length, 1)
  assert.match(failures[0], /text\.supporting.+expected var\(--support\)/)
})

test('rejects a matching selector in a grouped media override and a nested media declaration', () => {
  const failures = requiredRoleFailures(`
    ${rootTokens}
    ${activeSlots}
    @media (max-width: 40rem) { .other, .hint input[data-slot="input"]::placeholder { CoLoR: red; } }
    .file-dialog { @media (prefers-color-scheme: dark) { color: var(--support); } }
  `)
  assert.equal(failures.length, 2)
  assert.ok(failures.some((value) => /text\.supporting/.test(value)))
  assert.ok(failures.some((value) => /text\.primary/.test(value)))
})

test('rejects removal, rename or media-only replacement of the default declaration', () => {
  for (const missing of [
    `${hint} { border-color: var(--support); }`,
    '.renamed { color: var(--support); }',
    `@media (max-width: 40rem) { ${hint} { color: var(--support); } }`,
  ]) {
    const failures = requiredRoleFailures(`${rootTokens} ${missing} ${dialog} { color: var(--ink); }`)
    assert.equal(failures.length, 1)
    assert.match(failures[0], /text\.supporting.+missing unconditional declaration/)
  }
})

test('accepts legal local CSS and a compliant override without policing other roles', () => {
  assert.deepEqual(requiredRoleFailures(`
    ${rootTokens}
    @layer components { ${activeSlots} }
    @media (max-width: 40rem) {
      .swatch { color: #bb8877; width: 13px; }
      ${hint} { color: var(--support); }
      ${dialog}:focus-visible { outline: 2px solid #333; color: pink; }
    }
    ${dialog} { border-radius: 6px; max-height: 92svh; }
  `), [])
})

test('keeps the role and target when the canonical token is deliberately renamed', () => {
  const renamed = {
    ...roleChecks,
    tokens: { ...roleChecks.tokens, 'text.supporting': '--supporting-copy-color' },
  }
  const renamedCss = `${rootTokens} ${activeSlots}`.replaceAll('--support', '--supporting-copy-color')
  assert.deepEqual(requiredRoleFailures(renamedCss, renamed), [])
  const failures = requiredRoleFailures(`${rootTokens} ${activeSlots}`, renamed)
  assert.equal(failures.length, 1)
  assert.match(failures[0], /text\.supporting.+expected var\(--supporting-copy-color\)/)
})

function sharedRootFailures({ project, brand = '', components = '' }) {
  const fixtureDir = mkdtempSync(join(tmpdir(), 'qunxue-shared-root-tokens-'))
  try {
    const projectFile = join(fixtureDir, 'tokens.css')
    const brandFile = join(fixtureDir, 'qunxue.css')
    const componentFile = join(fixtureDir, 'components.css')
    writeFileSync(projectFile, project)
    writeFileSync(brandFile, brand)
    writeFileSync(componentFile, components)
    return findStyleViolations([projectFile, componentFile], {
      structuralFiles: [], definitionFiles: [brandFile], relativeTo: fixtureDir,
      rootThemeFiles: [brandFile, projectFile],
    }).filter((failure) => failure.requiredRootToken).map((failure) => failure.message)
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true })
  }
}

test('R27 rejects a cycle across the pinned theme, semantic token and legacy alias', () => {
  const failures = sharedRootFailures({
    brand: ":root[data-ui-theme='qunxue'] { --ui-radius: var(--legacy-radius); }",
    project: ':root { --qx-radius: var(--ui-radius); --legacy-radius: var(--qx-radius); }',
  })
  assert.equal(failures.length, 1)
  assert.match(failures[0], /shared root token cycle: --ui-radius -> --legacy-radius -> --qx-radius -> --ui-radius/)
})

test('R27 follows an active fallback and recognizes escaped custom property names', () => {
  const failures = sharedRootFailures({
    project: String.raw`:root {
      --qx-radius: var(--not-set, var(--\6c egacy-radius));
      --legacy-radius: calc(1px + var(--qx-radius));
      --usable: var(--qx-radius, 4px);
    }`,
  })
  assert.equal(failures.length, 1)
  assert.match(failures[0], /shared root token cycle: --qx-radius -> --legacy-radius -> --qx-radius/)
})

test('R27 does not follow a fallback when the selected theme provides the primary value', () => {
  assert.deepEqual(sharedRootFailures({
    brand: ':root[data-ui-theme="qunxue"] { --ui-radius: 12px; }',
    project: ':root { --qx-radius: var(--ui-radius, var(--legacy-radius)); --legacy-radius: var(--qx-radius); }',
  }), [])
})

test('R27 rejects root aliases to component-only variables but leaves scoped uses and fallbacks alone', () => {
  const failures = sharedRootFailures({
    project: ':root { --qx-broken: var(--component-radius); --qx-safe: var(--component-radius, 8px); }',
    components: '.dialog { --component-radius: 4px; border-radius: var(--component-radius); }',
  })
  assert.equal(failures.length, 1)
  assert.match(failures[0], /shared root token --qx-broken references --component-radius, defined only in a component/)
})

test('R27 respects a winning root override instead of unioning every declared dependency', () => {
  assert.deepEqual(sharedRootFailures({
    brand: ":root[data-ui-theme='qunxue'] { --qx-radius: 12px; }",
    project: `
      :root { --qx-radius: var(--legacy-radius); --legacy-radius: var(--qx-radius); }
      :root { --legacy-angle: var(--qx-angle); --qx-angle: 1deg !important; }
      :root { --qx-angle: var(--legacy-angle); }
    `,
  }), [])
})

test('R27 does not merge unrelated themes, media branches or registered properties', () => {
  assert.deepEqual(sharedRootFailures({
    brand: ":root[data-ui-theme='qunxue'] { --ui-radius: 12px; }",
    project: `
      :root { --legacy-radius: var(--ui-radius); --legacy-gap: var(--qx-gap); --qx-gap: 1px; }
      :root[data-ui-theme='inkpaw'] { --ui-radius: var(--legacy-radius); }
      @media (prefers-color-scheme: dark) {
        :root { --legacy-gap: 6px; --qx-gap: var(--legacy-gap); }
      }
      :root { --qx-registered: var(--runtime-token); }
    `,
    components: `
      @property --runtime-token { syntax: '<length>'; inherits: false; initial-value: 3px; }
      .dialog { --runtime-token: 4px; }
    `,
  }), [])
})

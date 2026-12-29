import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { VERSION } from '../src/version.ts'

test('the version in the code matches package.json, and the package has our name', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(VERSION, pkg.version)
  // The plain name isn't ours on npm.
  assert.equal(pkg.name, '@traceguard/cli')
  assert.equal(pkg.license, 'Apache-2.0')
})

test('the release notes are about this version, and list the code of each app file', () => {
  const folder = mkdtempSync(join(tmpdir(), 'traceguard-notes-'))
  try {
    for (const file of ['TraceGuard.exe', 'TraceGuard-mac.zip', 'TraceGuard-linux.tar.gz']) writeFileSync(join(folder, file), 'made up')
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/release-notes.mjs', import.meta.url)), folder], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.doesNotMatch(r.stdout, /\{version\}|<!--/)
    assert.ok(r.stdout.includes(`/blob/v${VERSION}/docs/`))
    // docs/app.md sends people to this heading.
    const codes = r.stdout.slice(r.stdout.indexOf('## Check your download'))
    assert.equal(codes.match(/^[0-9a-f]{64} {2}TraceGuard/gm)?.length, 3)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

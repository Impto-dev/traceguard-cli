import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Report } from '../src/model.ts'
import { scan } from '../src/scan.ts'
import { applyFix, looser } from './apply.ts'
import { build, checkFixes } from './fixes.ts'
import { samples } from './samples.ts'

checkFixes((name) => name.startsWith('codex'), 'linux')

test('the check itself notices a fix that loosens access', () => {
  const m = build(samples.codexSafe, 'linux')
  const before = scan(m.context)
  const fix = { ...before.findings[0]!.fix, changes: [{ file: '~/.codex/config.toml', line: 1, remove: 'sandbox_mode = "read-only"', add: ['sandbox_mode = "workspace-write"'] }] } as unknown as Report['findings'][0]['fix']
  applyFix(m, fix)
  assert.deepEqual(looser(before, scan(m.context)), ['codex:file:write:Project files: ask -> allow in a sandbox'])
})

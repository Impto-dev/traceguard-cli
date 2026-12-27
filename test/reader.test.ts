import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { isSecretFile, Reader } from '../src/reader.ts'
import { guardedFs, makeTree, OutsideRead } from './helpers.ts'

test('reading outside the made-up folders fails loudly', () => {
  const root = makeTree({ 'a.json': '{}' })
  const reader = new Reader(guardedFs(root))
  assert.deepEqual(reader.read(join(root, 'a.json')), { status: 'ok', text: '{}' })
  const outside = join(dirname(root), 'elsewhere.json')
  for (const attempt of [() => reader.read(outside), () => reader.exists(outside), () => reader.list(tmpdir()), () => reader.isFolder(tmpdir()), () => reader.read(join(root, '..', 'x'))]) {
    assert.throws(attempt, OutsideRead)
  }
})

test('missing files, folders and odd files are reported, not thrown', () => {
  const root = makeTree({ 'a.json': '{}' })
  const reader = new Reader(guardedFs(root))
  assert.equal(reader.read(join(root, 'nope.json')).status, 'missing')
  assert.equal(reader.read(join(root, 'a.json', 'below')).status, 'missing')
  assert.equal(reader.read(root).status, 'unreadable')
  assert.equal(reader.exists(join(root, 'nope')), false)
  assert.deepEqual(reader.list(join(root, 'nope')), [])
})

test('secret files are never opened', () => {
  for (const path of ['/p/.env', '/p/.env.local', '/h/.ssh/id_rsa', '/h/.ssh/config', '/h/.aws/credentials', 'C:\\h\\.codex\\auth.json', '/h/.kube/config', '/x/server.pem', '/h/.claude/.credentials.json']) {
    assert.equal(isSecretFile(path), true, path)
  }
  for (const path of ['/p/.claude/settings.json', '/h/.claude.json', '/h/.codex/config.toml', '/p/.mcp.json', '/h/code/env/.claude/settings.json']) {
    assert.equal(isSecretFile(path), false, path)
  }
  const root = makeTree({ '.env': 'TOKEN=hunter2' })
  let opened = 0
  const fs = guardedFs(root)
  const reader = new Reader({ ...fs, readFileSync: (p) => (opened++, fs.readFileSync(p)) })
  assert.equal(reader.read(join(root, '.env')).status, 'unreadable')
  assert.equal(opened, 0)
  assert.equal(reader.exists(join(root, '.env')), true)
})

test('a settings file that links to a secret is not opened', () => {
  const root = makeTree({ '.env': 'TOKEN=hunter2', 'settings.json': '{}' })
  const fs = guardedFs(root)
  // Pretends settings.json is a link, because Windows often blocks making real ones.
  const reader = new Reader({ ...fs, realpathSync: () => join(root, '.env'), readFileSync: () => assert.fail('it was opened') })
  assert.equal(reader.read(join(root, 'settings.json')).status, 'unreadable')
})

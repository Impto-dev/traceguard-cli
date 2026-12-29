import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { sessionFolder } from '../src/adapters/claude-sessions.ts'
import { leaked, leakSamples } from './leaks.ts'
import { machine, samples, type Machine } from './samples.ts'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const marker = join(mkdtempSync(join(tmpdir(), 'traceguard-marker-')), 'started')
assert.ok(existsSync(join(repo, 'dist', 'main.js')), 'Run npm run build first')

const run = (m: Machine, ...args: string[]) =>
  spawnSync(process.execPath, ['--permission', `--allow-fs-read=${m.root}`, `--allow-fs-read=${repo}`, join(repo, 'test', 'built-run.mjs'), m.root, m.context.platform, ...args], { encoding: 'utf8', env: {}, cwd: repo })

/** Content and time of every file, to prove a scan changes nothing. */
function snapshot(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true }).map((e) => {
    const path = join(e.parentPath, e.name)
    const s = statSync(path)
    return `${path} ${s.mtimeMs} ${e.isFile() ? readFileSync(path).toString('hex') : 'folder'}`
  }).sort()
}

for (const platform of ['linux', 'win32'] as const) {
  for (const { name, sample, secrets } of leakSamples(marker)) {
    test(`${name} on ${platform}: no secret shown, no file changed, nothing started`, () => {
      const m = machine({ ...sample, platform })
      const past = join(m.context.home, '.claude', 'projects', sessionFolder(m.context.project))
      mkdirSync(past, { recursive: true })
      const at = { cwd: m.context.project, timestamp: new Date().toISOString() }
      const everything = Object.values(secrets).join(' ')
      writeFileSync(join(past, 'a.jsonl'), [
        { type: 'user', ...at, message: { content: everything } },
        { type: 'assistant', ...at, message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { command: `git push ${everything}` } }] } },
        { type: 'user', ...at, permissionDecision: { decision: 'accept', reason: everything }, message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: everything }] } },
      ].map((l) => JSON.stringify(l)).join('\n'))
      const saved = join(m.root, 'before.json')
      writeFileSync(saved, run(m, 'scan', '--json').stdout)
      const before = snapshot(m.root)
      let shown = ''
      for (const args of [['scan'], ['scan', '--no-open'], ['scan', '--json'], ['scan', '--used'], ['scan', '--used', '--json'], ['compare', saved]]) {
        const r = run(m, ...args)
        assert.equal(r.status, 0, r.stderr)
        assert.ok(r.stdout.length > (args[0] === 'compare' ? 200 : 500))
        shown += r.stdout + r.stderr
        // No control characters or disguised text either.
        assert.doesNotMatch(r.stdout, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e]/)
      }
      assert.deepEqual(leaked(shown, secrets), [])
      assert.deepEqual(snapshot(m.root), before)
      assert.equal(existsSync(marker), false)
    })
  }
}

test('the leak check itself notices raw and encoded secrets', () => {
  const secrets = { a: 'sup3r-s3cret-value' }
  for (const text of ['x sup3r-s3cret-value y', Buffer.from('id: sup3r-s3cret-value!').toString('base64'), Buffer.from('sup3r-s3cret-value').toString('hex'), '%73up3r-s3cret-value', '\\u0073up3r-s3cret-value']) {
    assert.deepEqual(leaked(text, secrets), ['a'], text)
  }
  assert.deepEqual(leaked('nothing here', secrets), [])
})

test('JSON output is only JSON, with a version', () => {
  const r = run(machine(samples.claudeRisky), 'scan', '--json')
  const report = JSON.parse(r.stdout)
  assert.equal(report.schemaVersion, 1)
  assert.equal(report.findings.length > 0, true)
})

test('compare works on what scan --json saved, and only for the same folder', () => {
  const m = machine({ ...samples.claudeSafe, files: { ...samples.claudeSafe.files, 'home/code/caf\u00e9/.keep': '' } })
  const other = join(m.context.home, 'code', 'caf\u00e9')
  const save = (name: string, ...args: string[]) => {
    const out = run(m, 'scan', '--json', ...args).stdout
    assert.match(out, /^[\n\x20-\x7e]*$/, 'plain ASCII survives any shell')
    writeFileSync(join(m.root, name), out)
    return join(m.root, name)
  }
  const before = save('before.json')
  assert.match(run(m, 'compare', before).stdout, /Nothing changed/)
  const cafe = save('cafe.json', '--project', other)
  assert.match(run(m, 'compare', cafe, '--project', other).stdout, /caf\u00e9[\s\S]*Nothing changed/)
  assert.match(run(m, 'compare', cafe).stderr, /another folder/)
  const settings = join(m.context.home, '.claude', 'settings.json')
  writeFileSync(settings, readFileSync(settings, 'utf8').replace('"Bash(git status)"', '"Bash(*)"'))
  const r = run(m, 'compare', before)
  assert.equal(r.status, 0)
  assert.match(r.stdout, /Claude Code can do more than before\./)
})

test('exit codes and messages', () => {
  const m = machine(samples.claudeRisky)
  assert.equal(run(m, 'scan').status, 0)
  for (const args of [['scan', '--project', 'missing-folder'], ['scan', '--what'], ['delete'], ['scan', 'extra'], ['compare'], ['compare', 'extra'], ['compare', 'extra', 'what'], ['compare', 'extra', '--json'], ['compare', 'extra', '--used']]) {
    const r = run(m, ...args)
    assert.equal(r.status, 1, args.join(' '))
    assert.equal(r.stdout, '')
    assert.ok(r.stderr.length > 10)
    // It never repeats what was typed, in case that was a secret.
    assert.doesNotMatch(r.stderr, /missing-folder|what|extra/)
  }
  assert.match(run(m, '--help').stdout, /scan/)
  assert.match(run(machine(samples.empty), 'scan').stdout, /No agents found/)
})

// Elsewhere the real command reads fixed folders under /etc or /Library, which could be
// real settings, so there it only runs on CI machines.
test('the real command works', { skip: process.platform !== 'win32' && !process.env.CI }, () => {
  const m = machine({ ...samples.claudeRisky, platform: process.platform })
  const env = { USERPROFILE: m.context.home, HOME: m.context.home, ProgramFiles: join(m.root, 'system'), ProgramData: join(m.root, 'system'), SystemRoot: process.env.SystemRoot ?? '' }
  const r = spawnSync(process.execPath, [join(repo, 'dist', 'cli.js'), 'scan', '--project', m.context.project], { encoding: 'utf8', env, cwd: m.root })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout.replace(/\s+/g, ' '), /Claude Code can read your AWS keys, open any website and run any command without asking you\./)
})

test('every hidden command keeps its own row', () => {
  const { sample } = leakSamples(marker)[0]!
  const report = JSON.parse(run(machine({ ...sample, platform: 'linux' }), 'scan', '--json').stdout)
  const hidden = report.grants.filter((g: { target: string }) => g.target.startsWith('(hidden command'))
  assert.equal(hidden.length, 7)
})

test('the real command serves its dashboard until it is stopped', { skip: process.platform !== 'win32' }, () => {
  const m = machine({ ...samples.claudeRisky, platform: 'win32' })
  const env = { USERPROFILE: m.context.home, ProgramFiles: join(m.root, 'system'), ProgramData: join(m.root, 'system'), SystemRoot: process.env.SystemRoot ?? '' }
  const r = spawnSync(process.execPath, [join(repo, 'test', 'built-dashboard.mjs'), 'scan', '--project', m.context.project], { encoding: 'utf8', env, cwd: m.root, timeout: 20000 })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout), { answers: [401, 200], stopped: true, said: true })
})

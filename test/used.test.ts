import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { sessionFolder } from '../src/adapters/claude-sessions.ts'
import { programsIn, splitCommand } from '../src/commands.ts'
import { main } from '../src/main.ts'
import type { UsedRow } from '../src/model.ts'
import { Reader } from '../src/reader.ts'
import { scan, scanUsed } from '../src/scan.ts'
import { guardedFs } from './helpers.ts'
import { HOME, PROJECT, machine, samples, type Machine } from './samples.ts'

const NOW = new Date('2030-03-31T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString()
const json = (v: unknown) => JSON.stringify(v, null, 2)

interface Call { name: string; input: object; days?: number; decision?: string | null; error?: boolean; answered?: boolean }
let next = 0
/** Lines as Claude Code saves them, with things around the calls that must be ignored. */
function lines(cwd: string, calls: Call[]): string {
  const out: unknown[] = [{ type: 'mode', mode: 'default' }, { type: 'user', cwd, timestamp: ago(1), message: { content: 'private question zebra' } }]
  for (const { name, input, days = 1, decision = 'accept', error, answered = true } of calls) {
    const id = `toolu_${next++}`
    const part = { type: 'tool_use', id, name, input }
    out.push({ type: 'api-request-blob', body: { content: [part] } })
    out.push({ type: 'assistant', cwd, timestamp: ago(days), message: { content: [{ type: 'text', text: 'private reply zebra' }, part] } })
    if (answered) out.push({ type: 'user', cwd, timestamp: ago(days), ...(decision ? { permissionDecision: { decision, reason: 'zebra' } } : {}), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'private output zebra', ...(error ? { is_error: true } : {}) }] } })
  }
  return `${out.map((o) => JSON.stringify(o)).join('\n')}\n`
}
const sessionPath = (m: Machine, name: string) => join(m.context.home, '.claude', 'projects', sessionFolder(m.context.project), name)
function save(m: Machine, name: string, text: string, days = 1): string {
  const file = sessionPath(m, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  utimesSync(file, new Date(ago(days)), new Date(ago(days)))
  return file
}
const withRules = (allow: string[], more: Record<string, string> = {}, defaultMode = 'default') =>
  machine({ files: { ...samples.claudeSafe.files, [`${HOME}/.claude/settings.json`]: json({ permissions: { defaultMode, allow } }), ...more } })
const usedOf = (m: Machine) => scanUsed(m.context, NOW).used![0]!
const row = (rows: UsedRow[], grant: string) => rows.find((r) => r.grant === `claude-code:${grant}`)
const bash = (command: string, more: Partial<Call> = {}): Call => ({ name: 'Bash', input: { command }, ...more })

test('used, not seen and can\'t tell', () => {
  const m = withRules(['Bash(*)', 'WebFetch', 'WebSearch', 'mcp__github', 'mcp__notes'], { [`${PROJECT}/.mcp.json`]: json({ mcpServers: { github: { url: 'https://a.example.com' }, notes: { url: 'https://b.example.com' } } }), [`${PROJECT}/.claude/settings.local.json`]: json({ enableAllProjectMcpServers: true }) })
  const p = m.context.project
  save(m, 'a.jsonl', lines(p, [bash('git status && npm test', { days: 3 }), bash('git log'), { name: 'Read', input: { file_path: join(p, 'a.ts') } }, { name: 'WebFetch', input: { url: 'https://docs.example.com/x' } }, { name: 'mcp__notes__add', input: {} }]))
  const used = usedOf(m)
  assert.deepEqual([used.sessions, used.commands, used.unknown, used.unreadable], [1, 2, 0, 0])
  assert.deepEqual(row(used.rows, 'command:run:Any shell command')!.times, 2)
  assert.equal(row(used.rows, 'command:run:Any shell command')!.last, ago(1))
  assert.equal(row(used.rows, 'file:read:Project files')!.answer, 'used')
  assert.equal(row(used.rows, 'network:send:Any website')!.answer, 'used')
  assert.equal(row(used.rows, 'mcp:use:notes')!.answer, 'used')
  assert.equal(row(used.rows, 'mcp:use:github')!.answer, 'not-seen')
  assert.equal(row(used.rows, 'network:read:Web search')!.answer, 'not-seen')
  // A command could have read these without the session saying so.
  assert.equal(row(used.rows, 'secret:read:~/.aws')!.answer, 'unknown')
  assert.equal(row(used.rows, 'file:write:Files outside the project')!.answer, 'unknown')
})

test('without any command, a secret nobody opened is not seen, and an opened one is used', () => {
  const m = withRules(['Bash(*)'])
  save(m, 'a.jsonl', lines(m.context.project, [{ name: 'Read', input: { file_path: join(m.context.home, '.aws', 'credentials') } }]))
  const { rows } = usedOf(m)
  assert.equal(row(rows, 'secret:read:~/.aws')!.answer, 'used')
  assert.equal(row(rows, 'secret:read:~/.ssh')!.answer, 'not-seen')
  assert.equal(row(rows, 'file:read:Files outside the project')!.answer, 'not-seen')
})

test('refused, unanswered and old calls do not count', () => {
  const m = withRules(['Bash(git status)', 'WebSearch'])
  const search = { name: 'WebSearch', input: { query: 'zebra' } }
  save(m, 'a.jsonl', lines(m.context.project, [{ ...search, decision: 'reject', error: true }, { ...search, answered: false }, { ...search, decision: null, error: true }, { ...search, days: 31 }, bash('ls')]))
  save(m, 'old.jsonl', lines(m.context.project, [search]), 40)
  const used = usedOf(m)
  assert.equal(row(used.rows, 'network:read:Web search')!.answer, 'not-seen')
  assert.equal(used.unknown, 2)
  assert.equal(used.sessions, 1)
  // A command that ran and failed was still used. So was one from a version that saved no decision.
  const n = withRules(['WebSearch'])
  save(n, 'a.jsonl', lines(n.context.project, [{ ...search, error: true }, { ...search, decision: null }]))
  assert.equal(row(usedOf(n).rows, 'network:read:Web search')!.times, 2)
})

test('helper agents count, and another project with the same folder name does not', () => {
  const m = withRules(['WebSearch', 'WebFetch'])
  save(m, 'a.jsonl', lines(m.context.project, []))
  save(m, 'a/subagents/agent-1.jsonl', lines(m.context.project, [{ name: 'WebSearch', input: { query: 'x' } }]))
  save(m, 'b.jsonl', lines(`${m.context.project.slice(0, -4)}.app`, [{ name: 'WebFetch', input: { url: 'https://x.example.com' } }]))
  const used = usedOf(m)
  assert.equal(used.sessions, 1)
  assert.equal(row(used.rows, 'network:read:Web search')!.times, 1)
  assert.equal(row(used.rows, 'network:send:Any website')!.answer, 'not-seen')
})

test('broken, unknown and unreadable sessions are counted, never guessed', () => {
  const m = withRules(['WebSearch'])
  const good = lines(m.context.project, [{ name: 'WebSearch', input: {} }, { name: 'Bash', input: { cmd: 'zebra' } }, { name: 'WebFetch', input: { url: 'zebra' } }])
  save(m, 'a.jsonl', `not json\n[1]\nnull\n${good}{"type":"assistant","message":`)
  const file = save(m, 'b.jsonl', 'x')
  const real = guardedFs(m.root)
  m.context.reader = new Reader({ ...real, readFileSync: (p) => { if (p === file) throw Object.assign(new Error(), { code: 'EACCES' }); return real.readFileSync(p) } })
  const used = usedOf(m)
  assert.deepEqual([used.sessions, used.unknown, used.unreadable], [1, 3, 1])
  assert.equal(row(used.rows, 'network:read:Web search')!.times, 1)
})

test('no sessions means it can\'t tell', () => {
  const used = usedOf(withRules(['WebSearch', 'Bash(*)']))
  assert.equal(used.sessions, 0)
  assert.ok(used.rows.length > 0 && used.rows.every((r) => r.answer === 'unknown' && r.fix === null))
})

test('no session file is opened unless asked', async () => {
  const m = withRules(['WebSearch'])
  save(m, 'a.jsonl', lines(m.context.project, []))
  const real = guardedFs(m.root)
  const opened: string[] = []
  const note = <T>(f: (p: string) => T) => (p: string) => (opened.push(p.replaceAll('\\', '/')), f(p))
  m.context.reader = new Reader({ readFileSync: note(real.readFileSync), statSync: note(real.statSync), realpathSync: note(real.realpathSync), readdirSync: note(real.readdirSync) })
  assert.equal(scan(m.context, NOW).used, undefined)
  assert.ok(opened.length > 0 && !opened.some((p) => p.includes('/.claude/projects')))
  scanUsed(m.context, NOW)
  assert.ok(opened.some((p) => p.endsWith('/a.jsonl')))
})

test('a fix for something not seen makes it ask, and is left out when it would change nothing', () => {
  const at = (allow: string[], grant: string, mode?: string) => {
    const m = withRules(allow, {}, mode)
    save(m, 'a.jsonl', lines(m.context.project, [bash('ls')]))
    return { m, row: row(usedOf(m).rows, grant)! }
  }
  const search = at(['WebSearch', 'Bash(git status)'], 'network:read:Web search')
  assert.deepEqual(search.row.fix!.changes.map((c) => [c.remove, c.add]), [['"WebSearch"', []]])
  const settings = join(search.m.context.home, '.claude', 'settings.json')
  writeFileSync(settings, readFileSync(settings, 'utf8').replace('"WebSearch",', ''))
  assert.equal(scan(search.m.context).grants.find((g) => g.target === 'Web search')!.decision, 'ask')

  assert.ok(at(['Bash(git status)'], 'command:run:git status').row.fix)
  // Any command is allowed anyway, a wider rule covers it, or the mode skips every question.
  assert.equal(at(['Bash(git status)', 'Bash(*)'], 'command:run:git status').row.fix, null)
  assert.equal(at(['Bash(git status)', 'Bash(git *)'], 'command:run:git status').row.fix, null)
  assert.equal(at(['WebSearch'], 'network:read:Web search', 'bypassPermissions').row.fix, null)
})

test('it suggests only the programs that ran, and only when it is sure', () => {
  const fixFor = (allow: string[], ...commands: string[]) => {
    const m = withRules(allow)
    save(m, 'a.jsonl', lines(m.context.project, commands.map((c) => bash(c))))
    return row(usedOf(m).rows, 'command:run:Any shell command')?.fix
  }
  assert.deepEqual(fixFor(['Bash(*)'], 'git status', 'npm test && git push')!.changes.map((c) => [c.remove, c.add]), [['"Bash(*)"', ['"Bash(git *)"', '"Bash(npm *)"']]])
  for (const unsure of ['bash -c "git status"', 'python x.py', 'git log $(cat x)', './run.sh', 'TOKEN=abc git push', 'for f in *; do rm $f; done', 'cat <<EOF\nhi\nEOF']) assert.equal(fixFor(['Bash(*)'], 'git status', unsure), null, unsure)
  assert.equal(fixFor(['Bash(*)'], ...'abcdefghi'.split('').map((c) => `${c}x`)), null)
})

test('command lines split only where a shell would', () => {
  assert.deepEqual(splitCommand('git commit -m "a && b; c" && npm test | tail -5 2>&1'), ['git commit -m "a && b; c"', 'npm test', 'tail -5 2>&1'])
  assert.deepEqual(splitCommand("echo 'a | b'; ls"), ["echo 'a | b'", 'ls'])
  for (const hard of ['echo `id`', 'echo "$(id)"', '(cd x; ls)', 'echo "open']) assert.equal(splitCommand(hard), null, hard)
  assert.deepEqual(programsIn('git add . && git push'), ['git', 'git'])
  assert.equal(programsIn('ghp_4f1k9v8i6g4y2w8h5e6y4a0d x'), null)
  assert.equal(programsIn(''), null)
})

test('nothing private from a session reaches the output', async () => {
  const m = withRules(['Bash(*)', 'WebFetch', 'mcp__x'])
  const secret = 'ghp_9k3l5m1n7p2q8r4s6t0u1v3w'
  save(m, 'a.jsonl', lines(m.context.project, [bash(`curl -H "Authorization: Bearer ${secret}" https://zebra.example.com`), bash(`${secret} zebra`), bash(`git clone https://me:${secret}@zebra.example.com`), { name: 'Read', input: { file_path: `/zebra/${secret}` } }, { name: 'WebFetch', input: { url: `https://zebra.example.com/?t=${secret}` } }, { name: `mcp__zebra__${secret}`, input: { zebra: secret } }, { name: secret, input: { zebra: 1 } }]).replaceAll(ago(1), new Date().toISOString()))
  for (const more of [[], ['--json']]) {
    let shown = ''
    const { home, project, platform, system, env } = m.context
    const code = await main({ args: ['scan', '--used', ...more], home, cwd: project, platform, env, system, terminal: true, width: 80, out: (t) => (shown += t), err: (t) => (shown += t), dashboard: () => assert.fail('the dashboard has no Used page yet') })
    assert.equal(code, 0)
    assert.match(shown, more.length ? /"answer": "used"/ : /Claude Code used \d of the \d+ things it can do without asking\./)
    assert.doesNotMatch(shown, new RegExp(`zebra|${secret}`, 'i'))
  }
})

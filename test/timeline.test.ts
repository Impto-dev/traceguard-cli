import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Session } from '../src/model.ts'
import { Reader } from '../src/reader.ts'
import { scan, scanTimeline } from '../src/scan.ts'
import { bash as codexBash, change, codexLines, mcp, saveCodex } from './codex-sessions.ts'
import { guardedFs } from './helpers.ts'
import { HOME, PROJECT, machine, samples, type Machine } from './samples.ts'
import { daysAgo, saveSession, sessionLines, type Call } from './sessions.ts'

const NOW = new Date('2030-03-31T12:00:00Z')
const DAY = 1 / 24 / 60
/** Minutes ago, in the days that the session helper takes. */
const at = (minutes: number) => minutes * DAY
const claude = () => machine({ files: { ...samples.claudeSafe.files, [`${PROJECT}/.env`]: 'KEY=1' } })
const save = (m: Machine, name: string, calls: Call[]) => saveSession(m.context, name, sessionLines(m.context.project, calls, NOW), new Date(daysAgo(0, NOW)))
const bash = (command: string, more: Partial<Call> = {}): Call => ({ name: 'Bash', input: { command }, ...more })
const only = (m: Machine): Session => {
  const { sessions } = scanTimeline(m.context, NOW)
  assert.equal(sessions.length, 1)
  return sessions[0]!
}
const short = (s: Session) => s.steps.map((x) => [x.kind, x.what, x.outcome, ...(['secret', 'outside', 'sends'] as const).filter((k) => x[k])].join(' '))

test('a session becomes steps in order, with what each one touched', () => {
  const m = claude()
  const p = m.context.project
  save(m, 'a.jsonl', [
    { name: 'Read', input: { file_path: join(p, 'src', 'a.ts') }, days: at(60) },
    { name: 'Read', input: { file_path: join(p, '.env') }, days: at(50) },
    { name: 'WebFetch', input: { url: 'https://docs.example.com/zebra?q=zebra' }, days: at(40) },
    bash('git push', { days: at(30), decision: 'reject', error: true }),
    bash('curl https://api.example.com', { days: at(25) }),
    bash('npm test', { days: at(20), error: true }),
    { name: 'Write', input: { file_path: join(m.context.home, 'notes.md'), content: 'zebra' }, days: at(10) },
    { name: 'WebSearch', input: { query: 'zebra' }, days: at(5) },
    { name: 'mcp__github__get_issue', input: { zebra: 1 }, days: at(1) },
  ])
  const s = only(m)
  assert.deepEqual(short(s), ['read src/a.ts done', 'read .env done secret', 'online docs.example.com done', 'command git push refused', 'command curl https://api.example.com done sends', 'command npm test unclear', 'write ~/notes.md done outside', 'online Web search done', 'mcp github: get_issue done'])
  assert.deepEqual(s.counts, { read: 2, write: 1, command: 2, online: 2, mcp: 1 })
  assert.deepEqual([s.agent, s.start, s.end, s.gaps, s.left], ['claude-code', daysAgo(at(60), NOW), daysAgo(at(1), NOW), false, 0])
  assert.doesNotMatch(JSON.stringify(s), /zebra/)
})

test('Codex sessions are there too, helpers belong to their session, and the newest comes first', () => {
  const m = machine({ files: { ...samples.claudeSafe.files, ...samples.codexSafe.files } })
  const p = m.context.project
  save(m, 'a.jsonl', [bash('ls', { days: at(90) })])
  saveSession(m.context, 'a/subagents/agent-1.jsonl', sessionLines(p, [bash('pwd', { days: at(80) })], NOW), NOW)
  const shape = { now: NOW, days: at(30) }
  saveCodex(m.context.home, 'main', codexLines(p, [codexBash('git status'), codexBash('git push', { status: 'declined', exit_code: undefined })], { ...shape, meta: { id: 'main', session_id: 'main' }, thread: 'main' }), NOW)
  saveCodex(m.context.home, 'help', codexLines(p, [mcp('notes', 'add'), change(join(p, 'a.ts'))], { ...shape, meta: { id: 'help', session_id: 'main' }, thread: 'help' }), NOW)
  const { sessions, older, blind } = scanTimeline(m.context, NOW)
  assert.deepEqual([older, blind], [0, false])
  assert.deepEqual(sessions.map((s) => s.agent), ['codex', 'claude-code'])
  assert.deepEqual(short(sessions[1]!), ['command ls done', 'command pwd done'])
  assert.deepEqual(new Set(short(sessions[0]!)), new Set(['command git status done', 'command git push refused', 'mcp notes: add done', 'write a.ts done']))
})

test('secrets in commands, names and addresses are hidden', () => {
  const m = claude()
  const secret = 'ghp_9k3l5m1n7p2q8r4s6t0u1v3w'
  const p = m.context.project
  save(m, 'a.jsonl', [
    bash(`curl -H "Authorization: Bearer ${secret}" https://a.example.com`), bash('DB_PASSWORD=hunter2 npm start'), bash('mysql -phunter2 db'), bash('curl -u me:hunter2 https://a.example.com'), bash('deploy --password hunter2'),
    bash(`echo hi\n\u001b[31m${secret}`), bash(`${'a '.repeat(2000)}${secret}`), { name: 'Read', input: { file_path: join(p, secret) } }, { name: 'WebFetch', input: { url: `https://${secret}.example.com/${secret}?t=${secret}` } }, { name: `mcp__x__${secret}`, input: {} },
  ])
  const shown = JSON.stringify(scanTimeline(m.context, NOW))
  assert.doesNotMatch(shown, new RegExp(`${secret}|hunter2`, 'i'))
  assert.doesNotMatch(shown, /\\u001b/)
  assert.equal(only(m).counts.command, 7)
  assert.match(shown, /\(curl: hidden, it may hold a secret\)/)
  assert.match(shown, /\(long command, not shown\)/)
  // Only names from TraceGuard's own list are shown for a hidden command.
  assert.match(shown, /"\(hidden, it may hold a secret\)"/)
})

test('a command that opens a secret file is marked, and only naming one is not', () => {
  const marked = (command: string) => {
    const m = claude()
    save(m, 'a.jsonl', [bash(command)])
    return only(m).steps[0]!.secret === true
  }
  for (const c of ['cat .env', 'cat ./.env.local', 'source .env && npm start', '. .env; npm start', 'cat ~/.ssh/id_rsa', 'Get-Content C:\\Users\\me\\.aws\\credentials', 'openssl x509 -in key.pem', 'ls && cat "./.env"', 'cp .env x']) assert.equal(marked(c), true, c)
  for (const c of ['cp .env.example x', 'cat .environment', 'cat id_rsa.pub', 'ls', 'echo env', 'git check-ignore .env', 'grep -v .env list', 'ls .env', 'cat a.txt; ls .env', 'echo KEY=1 > .env', 'npm run env']) assert.equal(marked(c), false, c)
})

test('searching is not the same as opening a secret file', () => {
  const m = claude()
  save(m, 'a.jsonl', [{ name: 'Grep', input: { pattern: 'x', path: m.context.project } }])
  assert.deepEqual(short(only(m)), ['read The project folder done'])
})

test('what a session does not name is said, not guessed', () => {
  const m = claude()
  save(m, 'a.jsonl', [bash('ls'), { name: 'Skill', input: { skill: 'zebra' } }])
  const s = only(m)
  assert.deepEqual([short(s), s.gaps, s.counts.command], [['command ls done'], true, 1])
  save(m, 'b.jsonl', [{ name: 'NewTool', input: { zebra: 1 } }])
  assert.equal(scanTimeline(m.context, NOW).blind, true)
})

test('only the newest sessions and a limited number of steps are kept, and the rest is counted', () => {
  const m = claude()
  for (let i = 0; i < 25; i++) save(m, `s${i}.jsonl`, [bash('ls', { days: at(i * 60 + 5) })])
  save(m, 'big.jsonl', [...Array.from({ length: 700 }, (_, i) => bash(`ls ${i}`, { days: at(3) })), { name: 'Write', input: { file_path: join(m.context.home, 'x') }, days: at(2) }])
  const { sessions, older } = scanTimeline(m.context, NOW)
  assert.deepEqual([sessions.length, older], [20, 6])
  const big = sessions[0]!
  assert.deepEqual([big.counts.command, big.steps.length, big.left], [700, 501, 200])
  // What stands out is kept even when the rest was already full.
  assert.equal(big.steps.at(-1)!.what, '~/x')
})

test('a normal scan opens no session for it', () => {
  const m = claude()
  save(m, 'a.jsonl', [bash('ls')])
  m.context.reader = new Reader({ ...guardedFs(m.root), pieces: () => assert.fail('it was opened') })
  assert.equal(JSON.stringify(scan(m.context, NOW)).includes('sessions'), false)
})

test('no agent, no sessions', () => {
  assert.deepEqual(scanTimeline(machine({ files: { [`${HOME}/x`]: '' } }).context, NOW).sessions, [])
})

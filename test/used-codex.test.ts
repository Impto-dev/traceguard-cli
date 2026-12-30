import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { constants, zstdCompressSync } from 'node:zlib'
import { readCodexSessions } from '../src/adapters/codex-sessions.ts'
import { main } from '../src/main.ts'
import { isWhole, Reader } from '../src/reader.ts'
import { scan, scanUsed } from '../src/scan.ts'
import { applyFix, looser } from './apply.ts'
import { bash, change, codexLines, command, mcp, packed, saveCodex, search, type Item, type Shape } from './codex-sessions.ts'
import { guardedFs } from './helpers.ts'
import { HOME, PROJECT, machine, samples, type Machine } from './samples.ts'
import { daysAgo } from './sessions.ts'

const NOW = new Date('2030-03-31T12:00:00Z')
const RECENT = new Date(daysAgo(1, NOW))
const lines = (cwd: string, items: Item[], shape: Shape = {}) => codexLines(cwd, items, { now: NOW, ...shape })
const save = (m: Machine, name: string, text: string | Buffer, folder?: string, changed = RECENT) => saveCodex(m.context.home, name, text, changed, folder)

const CONFIG = 'sandbox_mode = "workspace-write"\napproval_policy = "on-request"\nweb_search = "live"\n[mcp_servers.notes]\ncommand = "node"\ndefault_tools_approval_mode = "approve"\n[mcp_servers.other]\ncommand = "node"\ndefault_tools_approval_mode = "approve"\n'
const RULES = 'prefix_rule(pattern=["git", "push"], decision="allow")\nprefix_rule(pattern=["npm", "publish"], decision="allow")\n'
const codex = (config = CONFIG, rules = RULES) => machine({ files: { [`${PROJECT}/.git/HEAD`]: 'x', [`${PROJECT}/.env`]: 'KEY=1', [`${HOME}/.codex/config.toml`]: config, ...(rules ? { [`${HOME}/.codex/rules/default.rules`]: rules } : {}) } })
const usedOf = (m: Machine) => scanUsed(m.context, NOW).used!.find((u) => u.agent === 'codex')!
const answer = (m: Machine, grant: string) => {
  const r = usedOf(m).rows.find((x) => x.grant === `codex:${grant}`)
  assert.ok(r, `${grant} is not a row`)
  return r.answer
}
/** One session with these items, and the answers for some rows. */
const after = (items: Item[], shape: Shape = {}, m = codex()) => (save(m, 'a', lines(m.context.project, items, shape)), m)
const SEARCH = 'network:read:Web search'
const NOTES = 'mcp:use:notes'
const PUSH = 'command:run:git push *'
const PUBLISH = 'command:run:npm publish *'

test('used, not seen and can\'t tell for Codex', () => {
  const m = codex()
  save(m, 'a', lines(m.context.project, [command('git push origin main'), command('git status'), change(join(m.context.project, 'a.ts')), mcp('notes', 'add'), search]))
  const used = usedOf(m)
  assert.deepEqual([used.sessions, used.unreadable, used.unknown, used.commands], [1, 0, 0, 2])
  for (const g of ['command:run:Any shell command', PUSH, 'file:write:Project files', NOTES, SEARCH]) assert.equal(answer(m, g), 'used', g)
  assert.equal(answer(m, PUBLISH), 'not-seen')
  assert.equal(answer(m, 'mcp:use:other'), 'not-seen')
  // Codex reads files with commands, which don't name them for us.
  assert.equal(answer(m, 'file:read:Project files'), 'unknown')
  assert.equal(answer(m, 'secret:read:.env'), 'unknown')
})

test('sessions are found when archived or packed, and only this project\'s count', () => {
  const m = codex()
  const p = m.context.project
  save(m, 'a', lines(p, [search]), 'archived_sessions')
  save(m, 'b', packed(lines(p, [mcp('notes', 'add')]) + `${JSON.stringify({ timestamp: daysAgo(1, NOW), type: 'world_state', payload: { text: 'é漢'.repeat(900_000) } })}\n` + lines(p, [command('git push')]).split('\n').filter((l) => /CommandExecution/.test(l)).map((l) => l.replace(/"thread_id":"[^"]*",/, '')).join('\n')))
  save(m, 'c', lines(`${p.slice(0, -4)}.app`, [mcp('other', 'add')]))
  save(m, 'old', lines(p, [mcp('other', 'add')], { days: 40 }))
  save(m, 'older', 'broken', undefined, new Date(daysAgo(40, NOW)))
  const used = usedOf(m)
  assert.deepEqual([used.sessions, used.unreadable, used.unknown], [2, 0, 0])
  for (const g of [SEARCH, NOTES, PUSH]) assert.equal(answer(m, g), 'used', g)
  assert.equal(answer(m, 'mcp:use:other'), 'not-seen')
})

test('only the start of another project\'s session is read', () => {
  const m = codex()
  save(m, 'a', lines(`${m.context.project}-zebra`, [search]) + 'x'.repeat(5_000_000))
  let pieces = 0
  const real = guardedFs(m.root)
  m.context.reader = new Reader({ ...real, *pieces(p) { for (const piece of real.pieces(p)) { pieces++; yield piece } } })
  assert.deepEqual([usedOf(m).sessions, usedOf(m).unknown], [0, 0])
  assert.equal(pieces, 2)
})

test('CODEX_HOME moves the sessions too', () => {
  const m = codex()
  after([search], {}, m)
  m.context.env.CODEX_HOME = join(m.context.home, 'elsewhere')
  assert.equal(readCodexSessions(m.context, new Date(daysAgo(30, NOW)), NOW, () => {}).sessions, 0)
  m.context.env.CODEX_HOME = join(m.context.home, '.codex')
  assert.equal(readCodexSessions(m.context, new Date(daysAgo(30, NOW)), NOW, () => {}).sessions, 1)
})

test('a helper counts with the session that started it, and copied history counts once', () => {
  const m = codex()
  const p = m.context.project
  const main = lines(p, [search], { meta: { id: 'main', session_id: 'main' }, thread: 'main' })
  save(m, 'main', main)
  save(m, 'helper', lines(p, [mcp('notes', 'add')], { meta: { id: 'help', session_id: 'main', parent_thread_id: 'main' }, thread: 'help' }))
  // A fork starts with a copy of the lines before it.
  const [, ...copied] = main.trim().split('\n')
  const [first, ...own] = lines(p, [mcp('other', 'add')], { meta: { id: 'fork', session_id: 'fork', forked_from_id: 'main', forked_from_ordinal_exclusive: 50 }, thread: 'fork' }).trim().split('\n')
  save(m, 'fork', `${[first, ...copied, ...own.map((l) => l.replace(/"ordinal":(\d+)/, (_, n) => `"ordinal":${Number(n) + 50}`))].join('\n')}\n`)
  const used = usedOf(m)
  assert.deepEqual([used.sessions, used.unknown], [2, 0])
  assert.equal(used.rows.find((r) => r.grant === `codex:${SEARCH}`)!.times, 1)
  // The same item in a file that doesn't say it was copied.
  save(m, 'again', main)
  assert.equal(usedOf(m).rows.find((r) => r.grant === `codex:${SEARCH}`)!.times, 1)
})

test('refused, failed and cut off', () => {
  assert.equal(answer(after([command('git push', { status: 'declined', exit_code: undefined })]), PUSH), 'not-seen')
  for (const more of [{ status: 'failed', exit_code: 1 }, { status: 'failed', exit_code: undefined }, { status: 'in_progress' }, { source: 'unified_exec_interaction' }]) {
    const m = after([command('git push', more)])
    assert.deepEqual([answer(m, PUSH), answer(m, PUBLISH)], ['unknown', 'not-seen'], JSON.stringify(more))
  }
  // You typed this one yourself.
  assert.equal(answer(after([command('git push', { source: 'user_shell' })]), PUSH), 'not-seen')
  // Nothing says what a script that was stopped had started.
  for (const shape of [{ says: 'Script terminated' }, { says: 'aborted by user' }, { says: 'Script running with cell ID 7' }, { cut: true }]) assert.equal(answer(after([search], shape), PUSH), 'unknown', JSON.stringify(shape))
  const m = codex()
  const text = lines(m.context.project, [search])
  save(m, 'a', text.split('\n').filter((l) => !l.includes('custom_tool_call_output')).join('\n'))
  assert.equal(answer(m, PUSH), 'unknown')
})

test('a script that takes a while is fine once it ends', () => {
  const m = codex()
  const at = daysAgo(1, NOW)
  const line = (payload: object) => `${JSON.stringify({ timestamp: at, type: 'response_item', payload })}\n`
  const wait = (n: number, says: string) => line({ type: 'function_call', name: 'wait', call_id: `w${n}`, arguments: '{"cell_id":"7"}' }) + line({ type: 'function_call_output', call_id: `w${n}`, output: says })
  const start = lines(m.context.project, [search], { says: 'Script running with cell ID 7' })
  save(m, 'a', start + wait(1, 'Script running with cell ID 7\nWall time') + wait(2, 'Script completed\nWall time'))
  assert.equal(answer(m, PUSH), 'not-seen')
  save(m, 'a', start + wait(1, 'Script running with cell ID 7\nWall time') + wait(2, 'Script terminated\nWall time'))
  assert.equal(answer(m, PUSH), 'unknown')
})

test('anything it does not understand in Codex is never "not seen"', () => {
  const p = codex().context.project
  const good = lines(p, [search])
  const cases: Record<string, string> = {
    'old format': lines(p, [search], { meta: { history_mode: 'legacy' } }),
    'no format': lines(p, [search], { meta: { history_mode: undefined } }),
    'new item': lines(p, [{ type: 'NewThing' }]),
    'new extension': lines(p, [{ type: 'Extension', kind: 'constructor' }]),
    'edit without paths': lines(p, [{ type: 'FileChange', status: 'completed' }]),
    'edit of a strange path': lines(p, [change('zebra/relative')]),
    'broken line': `${good}{"a":\n`,
    'broken first line': `{\n${good}`,
    'other first line': good.split('\n').slice(1).join('\n'),
    'no folder': lines(p, [search], { meta: { cwd: undefined } }),
    'long folder': lines(p, [search], { meta: { cwd: `/${'/'.repeat(200_000)}x` } }),
    'time to come': lines(p, [search], { days: -5 }),
    'packed and cut short': good.repeat(50),
    'packed badly': good,
    'packed in two parts': good,
    'packed with more after it': good,
    'another shell': lines(p, [command('git push', { command: ['cmd.exe', '/c', 'git push'] })]),
  }
  const packs: Record<string, (file: Buffer) => Buffer> = {
    'packed and cut short': (file) => file.subarray(0, -20),
    'packed badly': () => Buffer.from('zebra'),
    'packed in two parts': (file) => Buffer.concat([file, file]),
    'packed with more after it': (file) => Buffer.concat([file, Buffer.from('zebra')]),
  }
  for (const [name, text] of Object.entries(cases)) {
    const m = codex()
    // Same made-up folder name, but each machine has its own root.
    const swap = (t: string) => t.replaceAll(JSON.stringify(p).slice(1, -1), JSON.stringify(m.context.project).slice(1, -1))
    const pack = packs[name]
    save(m, 'a', pack ? pack(packed(swap(text))) : swap(text))
    save(m, 'z', lines(m.context.project, [mcp('notes', 'add')]))
    assert.equal(answer(m, PUSH), 'unknown', name)
    assert.equal(answer(m, NOTES), 'used', name)
    assert.ok(usedOf(m).rows.every((r) => r.answer !== 'not-seen' || (name === 'another shell' && !r.grant.includes(':command:'))), name)
  }
})

test('commands are compared with Codex\'s rules', () => {
  const push = (item: Item) => answer(after([item]), PUSH)
  for (const item of [command('git push'), bash('git push -f "origin"'), bash('ls && git push'), command('ls; git push')]) assert.equal(push(item), 'used', JSON.stringify(item.command))
  for (const item of [command('git status'), bash('git pushy'), bash('echo hi'), bash('git -C x push')]) assert.equal(push(item), 'not-seen', JSON.stringify(item.command))
  for (const item of [bash('"git" push'), bash('$(git push)'), bash('false || git push'), bash('bash -c "git push"'), command('ls; if ($x) { git push }')]) assert.equal(push(item), 'unknown', JSON.stringify(item.command))
})

test('edits and pictures go to the right rows', () => {
  const m = codex()
  const out = join(m.context.home, 'notes.txt')
  save(m, 'a', lines(m.context.project, [change(join(m.context.project, 'a.ts'), { changes: { [join(m.context.project, 'a.ts')]: { type: 'update', move_path: out } } }), { type: 'ImageView', path: join(m.context.project, 'a.png') }]))
  const all: string[] = []
  readCodexSessions(m.context, new Date(daysAgo(30, NOW)), NOW, (use) => all.push(use.kind))
  assert.deepEqual(all, ['write', 'write', 'read'])
  assert.equal(answer(m, 'file:read:Project files'), 'used')
  assert.equal(answer(m, 'file:write:Project files'), 'used')
  assert.equal(answer(m, 'secret:read:.env'), 'not-seen')
})

test('a fix for something Codex did not use does what it says', () => {
  const fixFor = (m: Machine, grant: string) => usedOf(m).rows.find((r) => r.grant === `codex:${grant}`)!.fix
  for (const [grant, then] of [[PUBLISH, undefined], [SEARCH, 'deny'], ['mcp:use:other', 'ask']] as const) {
    const m = after([command('git push'), mcp('notes', 'add')])
    const before = scan(m.context)
    const fix = fixFor(m, grant)
    assert.ok(fix, grant)
    applyFix(m, fix)
    const now = scan(m.context)
    assert.equal(now.grants.find((g) => g.id === `codex:${grant}`)?.decision, then, grant)
    assert.deepEqual(looser(before, now), [], grant)
  }
  // With nothing set, web search is on by default.
  const plain = after([command('ls')], {}, codex('sandbox_mode = "workspace-write"\n'))
  applyFix(plain, fixFor(plain, SEARCH)!)
  assert.match(readFileSync(join(plain.context.home, '.codex', 'config.toml'), 'utf8'), /^web_search = "disabled"/)
  // Taking the line out would change nothing.
  assert.equal(fixFor(after([command('ls')], {}, codex('sandbox_mode = "danger-full-access"\n')), PUBLISH), null)
  assert.equal(fixFor(after([command('ls')], {}, codex(CONFIG, `${RULES}prefix_rule(pattern=["npm"], decision="allow")\n`)), PUBLISH), null)
  // It is set never to ask, so asking isn't on offer.
  assert.equal(fixFor(after([command('ls')], {}, codex(CONFIG.replace('on-request', 'never'))), 'mcp:use:other'), null)
})

test('links are not followed out of the sessions folder', () => {
  const m = codex()
  const away = join(m.root, 'away')
  saveCodex(away, 'x', lines(m.context.project, [search]), RECENT, 'sessions')
  mkdirSync(join(m.context.home, '.codex', 'sessions', '2030'), { recursive: true })
  symlinkSync(join(away, '.codex', 'sessions'), join(m.context.home, '.codex', 'sessions', '2030', '01'), 'junction')
  const used = usedOf(m)
  assert.deepEqual([used.sessions, used.unreadable], [0, 1])
})

test('no Codex session is opened by a normal scan, or through a settings file', () => {
  const m = codex()
  const file = after([search], {}, m) && save(m, 'b', packed(lines(m.context.project, [search])))
  const real = guardedFs(m.root)
  m.context.reader = new Reader({ ...real, pieces: () => assert.fail('it was opened'), readdirSync: (p) => (assert.doesNotMatch(p, /sessions/), real.readdirSync(p)) })
  assert.equal(scan(m.context, NOW).used, undefined)
  m.context.reader = new Reader({ ...real, realpathSync: (p) => (p.endsWith('config.toml') ? file : real.realpathSync(p)), readFileSync: (p) => (assert.doesNotMatch(p, /\.zst/), real.readFileSync(p)) })
  assert.match(JSON.stringify(scan(m.context, NOW).problems), /did not open it/)
})

test('nothing private from a Codex session reaches the output', async () => {
  const secret = 'ghp_9k3l5m1n7p2q8r4s6t0u1v3w'
  const m = codex()
  saveCodex(m.context.home, 'a', codexLines(m.context.project, [command(`curl -H "Bearer ${secret}" https://zebra.example.com`), command(`${secret} zebra`), mcp('zebra', secret), change(`/zebra/${secret}`), search, { type: secret }, { type: 'Extension', kind: secret }]))
  for (const more of [[], ['--json']]) {
    let shown = ''
    const { home, project, platform, system, env } = m.context
    assert.equal(await main({ args: ['scan', '--used', ...more], home, cwd: project, platform, env, system, terminal: true, width: 80, out: (t) => (shown += t), err: (t) => (shown += t), dashboard: () => assert.fail('--used only prints') }), 0)
    assert.match(shown, more.length ? /"answer": "used"/ : /Codex used \d of the \d+ things it can do without asking\./)
    assert.doesNotMatch(shown, new RegExp(`zebra|${secret}`, 'i'))
  }
})

test('both agents are shown when both are used', () => {
  const m = machine({ files: { ...samples.claudeSafe.files, ...samples.codexSafe.files } })
  after([search], {}, m)
  assert.deepEqual(scanUsed(m.context, NOW).used!.map((u) => [u.agent, u.sessions]), [['claude-code', 0], ['codex', 1]])
  rmSync(join(m.context.home, '.codex', 'sessions'), { recursive: true })
  assert.equal(usedOf(m).sessions, 0)
})

test('a packed file is whole only with every byte', () => {
  for (const text of ['', 'a', 'a'.repeat(3_000_000), Array.from({ length: 200_000 }, (_, i) => `${i * 7919}`).join('\n')]) {
    for (const checksum of [0, 1]) {
      const file = zstdCompressSync(text, { params: { [constants.ZSTD_c_checksumFlag]: checksum } })
      assert.equal(isWhole(file), true)
      for (const cut of [1, 2, 5, file.length - 5]) if (cut < file.length) assert.equal(isWhole(file.subarray(0, -cut)), false, `${text.length} ${cut}`)
      assert.equal(isWhole(Buffer.concat([file, Buffer.from('x')])), false)
    }
  }
})

test('hostile Codex sessions end quickly', () => {
  const read = (text: (p: string) => string | Buffer, time?: number, wait = 0) => {
    const m = codex()
    save(m, 'a', text(m.context.project))
    let uses = 0
    const start = performance.now()
    const { blind } = readCodexSessions(m.context, new Date(daysAgo(30, NOW)), NOW, () => {
      uses++
      for (const end = performance.now() + wait; performance.now() < end; );
    }, time)
    return { blind, uses, took: performance.now() - start }
  }
  const many = Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`/${i}`, { type: 'add' }]))
  const slow = read((p) => lines(p, [change('', { changes: Object.fromEntries(Object.keys(many).map((k) => [join(p, k), many[k]])) })]), 1000, 50)
  assert.ok(slow.blind && slow.uses > 0 && slow.uses < 50, `${slow.uses}`)
  assert.equal(read((p) => lines(p, [change('', { changes: { ...many, ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`/b${i}`, {}])) } })])).blind, true)
  // A small file that unpacks to more than it is worth.
  const bomb = read((p) => packed(lines(p, [search]) + '\n'.repeat(300 * 1024 * 1024)))
  assert.ok(bomb.blind && bomb.took < 10_000, `${bomb.took}`)
})

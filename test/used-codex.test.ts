import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { constants, zstdCompressSync } from 'node:zlib'
import { readCodexSessions } from '../src/adapters/codex-sessions.ts'
import { main } from '../src/main.ts'
import { isWhole, Reader } from '../src/reader.ts'
import { scan, scanUsed } from '../src/scan.ts'
import { applyFix, looser } from './apply.ts'
import { bash, change, codexLines, command, mcp, packed, renumber, saveCodex, search, type Item, type Shape } from './codex-sessions.ts'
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
  save(m, 'b', packed(renumber(lines(p, [mcp('notes', 'add')]) + `${JSON.stringify({ timestamp: daysAgo(1, NOW), type: 'world_state', payload: { text: 'é漢'.repeat(900_000) } })}\n` + lines(p, [command('git push')]).split('\n').filter((l) => /CommandExecution/.test(l)).map((l) => l.replace(/"thread_id":"[^"]*",/, '')).join('\n'))))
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
  const start = copied.length + 1
  const [first, ...own] = lines(p, [mcp('other', 'add')], { meta: { id: 'fork', session_id: 'fork', forked_from_id: 'main', forked_from_ordinal_exclusive: start }, thread: 'fork' }).trim().split('\n')
  save(m, 'fork', renumber([first, ...copied, ...own].join('\n')))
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
  save(m, 'a', renumber(text.split('\n').filter((l) => !l.includes('custom_tool_call_output')).join('\n')))
  assert.equal(answer(m, PUSH), 'unknown')
})

test('a script that takes a while is fine once it ends', () => {
  const m = codex()
  const at = daysAgo(1, NOW)
  const line = (payload: object) => `${JSON.stringify({ timestamp: at, type: 'response_item', payload })}\n`
  const wait = (n: number, says: string) => line({ type: 'function_call', name: 'wait', call_id: `w${n}`, arguments: '{"cell_id":"7"}' }) + line({ type: 'function_call_output', call_id: `w${n}`, output: says })
  const start = lines(m.context.project, [search], { says: 'Script running with cell ID 7' })
  save(m, 'a', renumber(start + wait(1, 'Script running with cell ID 7\nWall time') + wait(2, 'Script completed\nWall time')))
  assert.equal(answer(m, PUSH), 'not-seen')
  save(m, 'a', renumber(start + wait(1, 'Script running with cell ID 7\nWall time') + wait(2, 'Script terminated\nWall time')))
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
    'edit that names no file': lines(p, [change('', { changes: {}, status: 'declined' })]),
    'edit of a strange path': lines(p, [change('zebra/relative')]),
    'broken line': `${good}{"a":\n`,
    'empty file': '',
    'a line taken out': good.split('\n').filter((l) => !l.includes('web.search')).join('\n'),
    'lines without numbers': good.replaceAll(/"ordinal":\d+,/g, ''),
    'start in another file': lines(p, [search], { meta: { history_base: { thread_id: 'x', end_ordinal_exclusive: 3 } } }),
    'copy without its own part': lines(p, [search], { meta: { forked_from_ordinal_exclusive: 500 } }),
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
  for (const item of [command('git push'), bash('git push -f "origin"'), bash('git "push"'), bash('ls && git push'), command('ls; git push'), bash('git push > result.txt')]) assert.equal(push(item), 'used', JSON.stringify(item.command))
  for (const item of [command('git status'), bash('git pull'), bash('echo hi'), bash('push')]) assert.equal(push(item), 'not-seen', JSON.stringify(item.command))
  for (const item of [bash('git pushy'), bash('git -C x push'), bash('$(git push)'), bash('git $what'), bash('$what push'), bash('$what now'), command('GIT PUSH'), command('C:\\bin\\git.exe push'), bash('false || git push'), bash('bash -c "git push"'), command('ls; if ($x) { git push }')]) assert.equal(push(item), 'unknown', JSON.stringify(item.command))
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
  // Letters that are slow to put in order.
  const marks = codex(CONFIG, 'prefix_rule(pattern=["git", "push"], decision="allow", canonical_matching=True)\n')
  after([bash(`git ${'\u0315'.repeat(80_000)}${'\u0300'.repeat(80_000)}`)], {}, marks)
  const start = performance.now()
  assert.equal(answer(marks, PUSH), 'unknown')
  assert.ok(performance.now() - start < 3000)
  // One huge command, and many rules to compare it with.
  const rules = codex(CONFIG, Array.from({ length: 480 }, (_, i) => `prefix_rule(pattern=["git", "push${i}"], decision="allow")\n`).join(''))
  // Codex saves the line twice, so one copy goes, or the file's own limit would catch it first.
  after([bash('a^'.repeat(25_000_000), { parsed_cmd: [] })], {}, rules)
  assert.deepEqual([usedOf(rules).unknown, usedOf(rules).commands], [0, 1])
  const from = performance.now()
  assert.equal(answer(rules, 'command:run:git push7 *'), 'unknown')
  assert.ok(performance.now() - from < 3000, `${performance.now() - from}`)
  // A small file that unpacks to more than it is worth.
  const bomb = read((p) => packed(lines(p, [search]) + '\n'.repeat(300 * 1024 * 1024)))
  assert.ok(bomb.blind && bomb.took < 10_000, `${bomb.took}`)
})

test('a rule is matched the way Codex matches it', () => {
  const at = (rule: string, target: string, item: Item) => answer(after([item], {}, codex(CONFIG, `prefix_rule(${rule}, decision="allow")\n`)), `command:run:${target} *`)
  // A line that is too complicated is compared as the shell and its options.
  assert.equal(at('pattern=["/bin/bash", "-lc", "git push > result.txt"]', '/bin/bash -lc git push > result.txt', bash('git push > result.txt')), 'used')
  assert.equal(at('pattern=["powershell.exe", "-Command", "git push $remote"]', 'powershell.exe -Command git push $remote', command('git push $remote', { command: ['powershell.exe', '-Command', 'git push $remote'] })), 'used')
  assert.equal(at('pattern=["Git", "Push"], canonical_matching=True', 'Git Push', bash('git push')), 'used')
  assert.equal(at('pattern=["Git", "Push"]', 'Git Push', bash('git push')), 'unknown')
  assert.equal(at('pattern=["straße", "status"], canonical_matching=True', 'straße status', bash('STRASSE status')), 'unknown')
  assert.equal(at('pattern=["git", "commit", "-m", "two words"]', 'git commit -m two words', bash('git commit -m "two words"')), 'used')
  assert.equal(at('pattern=["git", ["push", "pull"]]', 'git (push|pull)', bash('git pull')), 'used')
})

test('a command that still runs, or left no record, is never "not seen"', () => {
  const line = (payload: object, type = 'response_item') => `${JSON.stringify({ timestamp: daysAgo(1, NOW), type, payload })}\n`
  const direct = (name: string, id = 'd1', more = {}) => line({ type: 'function_call', name, call_id: id, arguments: '{}', ...more }) + line({ type: 'function_call_output', call_id: id, output: 'Process running with session ID 42' })
  const script = (input: string) => line({ type: 'custom_tool_call', name: 'exec', call_id: 's1', input }) + line({ type: 'custom_tool_call_output', call_id: 's1', output: 'Script completed\nWall time' })
  const turn = (inside: string) => (p: string) => renumber(lines(p, [search]) + line({ type: 'task_started', turn_id: 't2' }, 'event_msg') + inside + line({ type: 'task_complete', turn_id: 't2' }, 'event_msg'))
  const item = (id: string) => line({ type: 'item_completed', turn_id: 't2', item: { id, ...command('ls') } }, 'event_msg')
  const push = (text: (p: string) => string) => {
    const m = codex()
    save(m, 'a', text(m.context.project))
    // Only commands are in doubt, so the rest keeps its answer.
    assert.equal(answer(m, NOTES), 'not-seen')
    return answer(m, PUSH)
  }
  for (const inside of [direct('exec_command'), direct('shell'), direct('exec_command') + item('d1') + script('await tools.exec_command({})'), script('const run = tools.exec_command; run(1); run(2)') + item('i1'), script('eval(load("run"))') + item('i1'), script('const { exec_command: x } = tools; x(1)') + item('i1'), script('const o = { run() { return tools.exec_command({}) } }; o.run(); o.run()') + item('i1'), script('for\n(const c of all) await tools.exec_command({ c })') + item('i1'), script('await tools.write_stdin({ chars: "" }); await tools.write_stdin({ chars: "git push" })'), script('await tools.exec_command({})'), script('await tools.exec_command({}); await tools.exec_command({})') + item('i1'), script('for (const c of all) await tools.exec_command({ c })') + item('i1'), script('const run = (c) => tools.exec_command({ c }); await run(1)') + item('i1'), script('await tools.write_stdin({ chars: "git push" })'), direct('write_stdin')]) assert.equal(push(turn(inside)), 'unknown', inside)
  for (const inside of [direct('exec_command') + item('d1'), direct('update_plan'), direct('spawn_agent', 'd1', { namespace: 'collaboration' }), script('await tools.exec_command({})') + item('i1'), script('await tools.write_stdin({ session_id: 1, chars: "" })'), script('text(1)')]) assert.equal(push(turn(inside)), 'not-seen', inside)
})

test('a direct call without a record could have been anything', () => {
  const m = codex()
  const call = { type: 'function_call', name: 'mcp__notes__read', call_id: 'c1', arguments: '{}' }
  const line = (payload: object) => `${JSON.stringify({ timestamp: daysAgo(1, NOW), type: 'response_item', payload })}\n`
  save(m, 'a', renumber(lines(m.context.project, [search]) + line(call) + line({ type: 'function_call_output', call_id: 'c1', output: 'zebra' })))
  assert.equal(answer(m, NOTES), 'unknown')
})

test('an older kind of call without its item could have been anything', () => {
  const line = (payload: object, type = 'response_item') => `${JSON.stringify({ timestamp: daysAgo(1, NOW), type, payload })}\n`
  const shell = line({ type: 'local_shell_call', call_id: 'c1', status: 'completed', action: { type: 'exec', command: ['git', 'push'] } }) + line({ type: 'function_call_output', call_id: 'c1', output: 'zebra' })
  const web = line({ type: 'web_search_call', id: 'w1', status: 'completed', action: { type: 'search', query: 'zebra' } })
  const check = (more: string, grant: string, items: Item[] = [mcp('notes', 'add')]) => {
    const m = codex()
    save(m, 'a', renumber(lines(m.context.project, items) + more))
    return answer(m, grant)
  }
  assert.equal(check(shell, PUSH), 'unknown')
  assert.equal(check(web, SEARCH), 'unknown')
  // Only its own item will do.
  assert.equal(check(web, PUSH, [search]), 'unknown')
  assert.equal(check(shell, PUBLISH, [command('ls')]), 'unknown')
  assert.equal(check(web, PUSH, [{ ...search, id: 'w1' }]), 'not-seen')
  assert.equal(check(shell, PUBLISH, [{ ...command('git push'), id: 'c1' }]), 'not-seen')
  assert.equal(check(web.replace('"id":"w1",', ''), PUSH, [search]), 'unknown')
})

test('two sessions can use the same id for different things', () => {
  const m = codex()
  save(m, 'a', lines(m.context.project, [{ ...command('git push'), id: 'same' }]))
  save(m, 'b', lines(m.context.project, [{ ...command('npm publish'), id: 'same' }]))
  assert.deepEqual([answer(m, PUSH), answer(m, PUBLISH)], ['used', 'used'])
})

test('pictures and refused edits can still touch files', () => {
  const m = codex()
  const p = m.context.project
  save(m, 'a', lines(p, [{ type: 'Extension', kind: 'image_gen.generation', status: 'completed', result: 'zebra', inputImages: [{ path: join(p, 'a.png'), sha256: 'zebra' }], savedPath: join(p, 'b.png') }]))
  assert.deepEqual([answer(m, 'file:read:Project files'), answer(m, 'file:write:Project files'), answer(m, PUSH)], ['unknown', 'unknown', 'not-seen'])
  const n = codex()
  save(n, 'a', lines(n.context.project, [change(join(n.context.project, 'a.ts'), { status: 'declined' })]))
  assert.equal(answer(n, 'file:write:Project files'), 'unknown')
})

test('reading in an extra folder counts as reading outside the project', () => {
  const m = codex()
  const extra = join(m.context.home, 'extra')
  const config = join(m.context.home, '.codex', 'config.toml')
  writeFileSync(config, readFileSync(config, 'utf8') + `\n[sandbox_workspace_write]\nwritable_roots = ['${extra}']\n`)
  save(m, 'a', lines(m.context.project, [{ type: 'ImageView', path: join(extra, 'a.png') }]))
  assert.equal(answer(m, 'file:read:Files outside the project'), 'used')
  save(m, 'a', lines(m.context.project, [change(join(extra, 'a.png'))]))
  assert.equal(answer(m, 'file:read:Files outside the project'), 'not-seen')
})

test('no fix when other settings would keep it allowed', () => {
  const fix = (m: Machine, grant: string) => usedOf(m).rows.find((r) => r.grant === `codex:${grant}`)!.fix
  const allow = (...patterns: string[]) => codex(CONFIG, patterns.map((p) => `prefix_rule(pattern=${p}, decision="allow")\n`).join(''))
  const both = 'command:run:git (push|pull) *'
  assert.equal(fix(after([command('ls')], {}, allow('["git", ["push", "pull"]]', '["git", "push"]', '["git", "pull"]')), both), null)
  assert.ok(fix(after([command('ls')], {}, allow('["git", ["push", "pull"]]', '["git", "push"]')), both))
  const forbidden = codex(CONFIG, 'prefix_rule(pattern=["git", ["push", "pull"]], decision="allow")\nprefix_rule(pattern=["git", "push"], decision="allow")\nprefix_rule(pattern=["git", "pull"], decision="forbidden")\n')
  assert.equal(fix(after([command('ls')], {}, forbidden), both), null)
  // Without the rule for the full path, the one for the name still allows it.
  const full = codex(CONFIG, 'prefix_rule(pattern=["/usr/bin/git", "push"], decision="allow")\nprefix_rule(pattern=["git", "push"], decision="allow")\n')
  assert.equal(fix(after([command('ls')], {}, full), 'command:run:/usr/bin/git push *'), null)
  for (const none of ['enabled_tools = []', 'enabled_tools = ["read"]\ndisabled_tools = ["read"]']) assert.equal(fix(after([command('ls')], {}, codex(CONFIG.replace('[mcp_servers.other]\n', `[mcp_servers.other]\n${none}\n`))), 'mcp:use:other'), null, none)
  assert.ok(fix(after([command('ls')], {}, codex(CONFIG.replace('[mcp_servers.other]\n', '[mcp_servers.other]\nenabled_tools = ["read"]\n'))), 'mcp:use:other'))
  const letters = codex(CONFIG, 'prefix_rule(pattern=["straße"], decision="allow")\nprefix_rule(pattern=["STRASSE"], decision="allow", canonical_matching=True)\n')
  assert.equal(fix(after([command('ls')], {}, letters), 'command:run:straße *'), null)
  // A tool that isn't switched on can't be used, whatever its own setting says.
  const off = codex(CONFIG.replace('[mcp_servers.other]\n', '[mcp_servers.other]\nenabled_tools = ["read"]\n') + '[mcp_servers.other.tools.update]\napproval_mode = "approve"\n')
  assert.equal(scan(off.context).grants.find((g) => g.id === 'codex:mcp:use:other: update')!.decision, 'deny')
  const own = after([command('ls')], {}, codex(`${CONFIG}[mcp_servers.other.tools.add]\napproval_mode = "writes"\n`))
  assert.equal(fix(own, 'mcp:use:other'), null)
})

test('a tool with a hidden name is never "not seen" once its server was used', () => {
  const secret = 'ghp_9k3l5m1n7p2q8r4s6t0u1v3w'
  const m = codex(`${CONFIG}[mcp_servers.other.tools.${secret}]\napproval_mode = "approve"\n`)
  save(m, 'a', lines(m.context.project, [mcp('other', secret)]))
  const { rows } = usedOf(m)
  assert.ok(rows.some((r) => /hidden/.test(r.grant)))
  assert.ok(rows.filter((r) => /other/.test(r.grant)).every((r) => r.answer !== 'not-seen' && r.fix === null))
})

test('a folder of sessions that leads elsewhere is not read', () => {
  const m = codex()
  const other = join(m.context.home, '.codex', 'other')
  saveCodex(m.context.home, 'a', lines(m.context.project, [command('git push')]), RECENT, 'other/2030')
  symlinkSync(other, join(m.context.home, '.codex', 'sessions'), 'junction')
  const used = usedOf(m)
  assert.deepEqual([used.sessions, used.unreadable], [0, 1])
})

test('a settings file cannot lead to a session under any of its names', () => {
  const m = codex()
  const real = guardedFs(m.root)
  for (const name of ['rollout-a.jsonl', '.rollout-a.jsonl.paginated.tmp', 'rollout-a.jsonl.zst', 'rollout-a.jsonl.zst.tmp', 'plain.toml', '../../elsewhere/sessions/2030/01/02/.rollout-materialize-abcdef', '../../elsewhere/archived_sessions/a']) {
    const file = join(m.context.home, '.codex', 'sessions', '2030', name)
    m.context.reader = new Reader({ ...real, realpathSync: (p) => (p.endsWith('config.toml') ? file : real.realpathSync(p)), readFileSync: (p) => (p === file ? assert.fail('it was opened') : real.readFileSync(p)) })
    assert.match(JSON.stringify(scan(m.context, NOW).problems), /past session/, name)
  }
})

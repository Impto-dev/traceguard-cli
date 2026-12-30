import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { readClaudeSessions, sessionFolder } from '../src/adapters/claude-sessions.ts'
import type { Use } from '../src/sessions.ts'
import { programsIn, splitCommand } from '../src/commands.ts'
import { main } from '../src/main.ts'
import type { UsedRow } from '../src/model.ts'
import { Reader } from '../src/reader.ts'
import { scan, scanUsed } from '../src/scan.ts'
import { guardedFs } from './helpers.ts'
import { HOME, PROJECT, machine, samples, type Machine } from './samples.ts'
import { daysAgo, saveSession, sessionLines, type Call } from './sessions.ts'

const NOW = new Date('2030-03-31T12:00:00Z')
const ago = (days: number) => daysAgo(days, NOW)
const lines = (cwd: string, calls: Call[]) => sessionLines(cwd, calls, NOW)
const save = (m: Machine, name: string, text: string, days = 1) => saveSession(m.context, name, text, new Date(ago(days)))
const json = (v: unknown) => JSON.stringify(v, null, 2)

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
  assert.equal(row(used.rows, 'network:read:Web search')!.answer, 'unknown')
  assert.equal(used.unknown, 2)
  assert.equal(used.sessions, 1)
  // A refusal is a clear answer. So is a call that is too old.
  const r = withRules(['WebSearch'])
  save(r, 'a.jsonl', lines(r.context.project, [{ ...search, decision: 'reject', error: true }, { ...search, days: 31 }]))
  assert.equal(row(usedOf(r).rows, 'network:read:Web search')!.answer, 'not-seen')
  // One that failed may never have started. One from a version that saved no decision counts if it worked.
  const n = withRules(['WebSearch'])
  save(n, 'a.jsonl', lines(n.context.project, [{ ...search, error: true }, { ...search, decision: null }]))
  assert.equal(row(usedOf(n).rows, 'network:read:Web search')!.times, 1)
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
  m.context.reader = new Reader({ ...real, pieces: (p) => { if (p === file) throw Object.assign(new Error(), { code: 'EACCES' }); return real.pieces(p) } })
  const used = usedOf(m)
  assert.deepEqual([used.sessions, used.unknown, used.unreadable], [1, 6, 1])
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
  m.context.reader = new Reader({ readFileSync: note(real.readFileSync), pieces: note(real.pieces), statSync: note(real.statSync), realpathSync: note(real.realpathSync), readdirSync: note(real.readdirSync) })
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
  assert.equal(fixFor(['Bash(*)'], ...'ls pwd cat git npm curl jq head tail'.split(' ')), null)
})

test('command lines split only where a shell would', () => {
  const split = (line: string) => splitCommand(line)?.map((p) => p.text) ?? null
  assert.deepEqual(split('git commit -m "a && b; c" && npm test | tail -5 2>&1'), ['git commit -m "a && b; c"', 'npm test', 'tail -5 2>&1'])
  assert.deepEqual(split("echo 'a | b'; ls"), ["echo 'a | b'", 'ls'])
  for (const hard of ['echo `id`', 'echo "$(id)"', '(cd x; ls)', 'echo "open', 'echo ok # ; ls', '# ls', 'echo hi\rls', 'echo x\\;ls', "echo $'a\\'; ls'", 'a'.repeat(20_000)]) assert.equal(split(hard), null, hard)
  assert.deepEqual(programsIn('git add . && git push'), { sure: ['git', 'git'], maybe: [] })
  // Only what must have run is certain.
  const sure = (line: string) => splitCommand(line)!.filter((p) => p.sure).map((p) => p.text)
  assert.deepEqual(sure('a && b | c'), ['a', 'b', 'c'])
  assert.deepEqual(sure('a &&\n b; c'), ['a', 'c'])
  assert.deepEqual(sure('a || b | c; d'), ['a', 'd'])
  for (const line of ['exit 0; ls', 'if a; then b; fi', 'set -e; a']) assert.deepEqual(sure(line), [], line)
  assert.deepEqual(splitCommand('"C:\\a\\"; ls', 'PowerShell')!.map((p) => p.text), ['"C:\\a\\"', 'ls'])
  assert.deepEqual(programsIn('get-content a.txt', 'PowerShell')!.sure, ['Get-Content'])
  // Only names on TraceGuard's own list are ever shown.
  for (const other of ['ZebraPass42', 'private.example.com', 'GIT status', 'constructor']) assert.equal(programsIn(other), null, other)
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
    const code = await main({ args: ['scan', '--used', ...more], home, cwd: project, platform, env, system, terminal: true, width: 80, out: (t) => (shown += t), err: (t) => (shown += t), dashboard: () => assert.fail('--used only prints') })
    assert.equal(code, 0)
    assert.match(shown, more.length ? /"answer": "used"/ : /Claude Code used \d of the \d+ things it can do without asking\./)
    assert.doesNotMatch(shown, new RegExp(`zebra|${secret}`, 'i'))
  }
})

test('words from a command never become a program name', () => {
  for (const command of ['echo ok # ; ZebraPass42', 'echo x\\;ZebraPass42', 'echo hi # ; zebra.example.com', 'echo ok; ZebraPass42', "echo $'a\\'; ZebraPass42'"]) {
    const m = withRules(['Bash(*)'])
    save(m, 'a.jsonl', lines(m.context.project, [bash(command)]))
    const report = scanUsed(m.context, NOW)
    assert.doesNotMatch(JSON.stringify(report), /zebra/i, command)
    assert.equal(row(report.used![0]!.rows, 'command:run:Any shell command')!.fix, null, command)
  }
})

test('narrowing never allows something new', () => {
  const fixFor = (allow: string[], calls: Call[], more = {}) => {
    const m = withRules(allow, more)
    save(m, 'a.jsonl', lines(m.context.project, calls))
    return row(usedOf(m).rows, 'command:run:Any shell command')!.fix
  }
  const ps: Call = { name: 'PowerShell', input: { command: 'Get-Content a.txt' } }
  assert.equal(fixFor(['Bash(*)'], [ps]), null)
  assert.equal(fixFor(['Bash(*)'], [bash('git status'), ps]), null)
  assert.equal(fixFor(['Bash(python *)'], [bash('git status')]), null)
  assert.deepEqual(fixFor(['Bash(*)', 'PowerShell(*)'], [ps])!.changes.map((c) => [c.remove, c.add]), [['"Bash(*)"', ['"PowerShell(Get-Content *)"']], ['"PowerShell(*)"', []]])
  // The project's file is shared with others, so rules never move between files.
  assert.equal(fixFor(['Bash(*)'], [bash('git status')], { [`${PROJECT}/.claude/settings.json`]: json({ permissions: { allow: ['PowerShell(*)'] } }) }), null)
  // A program that may not have run is never suggested, or quietly left out.
  assert.equal(fixFor(['Bash(*)'], [bash('git status || npm test')]), null)
  assert.equal(fixFor(['Bash(*)'], [bash('git status'), bash('npm test', { error: true })]), null)
  assert.ok(fixFor(['Bash(*)'], [bash('git status'), bash('git status', { error: true })]))
})

test('a command that could have run under a rule is never "not seen"', () => {
  const answer = (rule: string, call: Call) => {
    const m = withRules([rule])
    save(m, 'a.jsonl', lines(m.context.project, [call]))
    const r = row(usedOf(m).rows, `command:run:${rule.slice(5, -1)}`)!
    assert.equal(r.fix !== null, r.answer === 'not-seen')
    return r.answer
  }
  const git = 'Bash(git status)'
  assert.equal(answer(git, bash('git status')), 'used')
  assert.equal(answer(git, bash('ls && git status')), 'used')
  for (const line of ['echo "$(git status)"', 'X=1 git status', 'false || git status', 'bash -c "git status"', 'g"i"t status; (ls)', '/usr/bin/git status', 'if a; then git status; fi']) assert.equal(answer(git, bash(line)), 'unknown', line)
  assert.equal(answer(git, bash('git status', { answered: false })), 'unknown')
  assert.equal(answer(git, bash('git status', { error: true })), 'unknown')
  assert.equal(answer('Bash(npm *)', bash('true || npm test')), 'unknown')
  // The same thing written another way, or not certain to have run.
  for (const line of ['git  status', 'git "status"', 'git status >out.txt', 'git status 2>&1', 'git $WHAT', 'ls && git status &']) assert.equal(answer(git, bash(line)), 'unknown', line)
  assert.equal(answer('Bash(git commit *)', bash('git commit -m "one\ntwo"')), 'used')
  for (const line of ['git log', 'git log -n 5 > out.txt', 'ls', 'npm test && git diff']) assert.equal(answer(git, bash(line)), 'not-seen', line)
})

test('only sessions that are certainly from this project count', () => {
  const git = [bash('git status')]
  const noFolder = (text: string) => text.replaceAll(/"cwd":"[^"]*",/g, '')
  const check = (put: (m: Machine) => void) => {
    const m = withRules(['Bash(*)'])
    put(m)
    return usedOf(m)
  }
  const other = (m: Machine) => `${m.context.project.slice(0, -4)}.app`
  const nameless = check((m) => save(m, 'a.jsonl', noFolder(lines(m.context.project, git))))
  assert.deepEqual([nameless.sessions, nameless.commands, nameless.unknown], [0, 0, 1])
  const late = check((m) => save(m, 'a.jsonl', noFolder(lines(m.context.project, git)) + lines(other(m), [])))
  assert.deepEqual([late.sessions, late.commands], [0, 0])
  const linked = check((m) => {
    save(m, 'a.jsonl', lines(m.context.project, git))
    const away = join(m.root, 'away')
    mkdirSync(away)
    writeFileSync(join(away, 'other.jsonl'), lines(m.context.project, [bash('npm test')]))
    utimesSync(join(away, 'other.jsonl'), new Date(ago(1)), new Date(ago(1)))
    const folder = join(m.context.home, '.claude', 'projects', sessionFolder(m.context.project), 'a')
    mkdirSync(folder)
    symlinkSync(away, join(folder, 'subagents'), 'junction')
    const real = guardedFs(m.root)
    m.context.reader = new Reader({ ...real, readdirSync: (p) => (assert.doesNotMatch(p, /subagents$/), real.readdirSync(p)), pieces: (p) => (assert.doesNotMatch(p, /other\.jsonl$/), real.pieces(p)) })
  })
  assert.deepEqual([linked.commands, linked.unreadable], [1, 1])
})

test('anything it does not understand is counted, and nothing is called not seen', () => {
  const change = (edit: (text: string) => string, calls: Call[] = [bash('git status')]) => {
    const m = withRules(['Bash(*)', 'WebSearch'])
    save(m, 'a.jsonl', edit(lines(m.context.project, calls)))
    const used = usedOf(m)
    assert.ok(used.unknown > 0)
    assert.ok(used.rows.every((r) => r.answer !== 'not-seen' && r.fix === null))
  }
  change((t) => t.replaceAll('"tool_use"', '"tool_call"'))
  change((t) => t.replaceAll('"name":"Bash"', '"name":"Shell"'))
  change((t) => t.replaceAll('"content":[', '"parts":['))
  change((t) => `${t}not json\n`)
  change((t) => `${t}{`)
  change((t) => t.replaceAll(/toolu_\d+/g, 'toolu_same'), [bash('git status', { answered: false }), { name: 'Read', input: {} }])
  for (const days of [1, 31]) change((t) => t.replaceAll(/toolu_\d+/g, 'toolu_same'), [bash('git status', { answered: false, days }), { name: 'WebSearch', input: {} }])
  change((t) => t.replaceAll(ago(1), ago(-5)))
  change((t) => t.replaceAll('"type":"assistant"', '"type":"agent"'))
  change((t) => t.split('\n').map((l) => (l.includes('"type":"assistant"') ? '{' : l)).join('\n'))
  change((t) => t.replaceAll(/toolu_\d+/g, 'toolu_same'), [bash('git status', { answered: false }), { name: 'WebSearch', input: {}, answered: false }])
  // Here only the answer to one call is strange, so only that call is unclear.
  for (const [call, edit] of [[{ decision: 'newFormat' }, (t: string) => t], [{ error: true }, (t: string) => t.replace('"is_error":true', '"is_error":"true"')]] as const) {
    const m = withRules(['WebSearch'])
    save(m, 'a.jsonl', edit(lines(m.context.project, [{ name: 'WebSearch', input: {}, ...call }])))
    assert.deepEqual([usedOf(m).unknown, row(usedOf(m).rows, 'network:read:Web search')!.answer], [1, 'unknown'])
  }
  // A folder that can't be listed.
  const n = withRules(['WebSearch'])
  save(n, 'a.jsonl', lines(n.context.project, []))
  const real = guardedFs(n.root)
  n.context.reader = new Reader({ ...real, readdirSync: (p) => { if (p.endsWith('subagents')) throw Object.assign(new Error(), { code: 'EACCES' }); return real.readdirSync(p) } })
  assert.deepEqual([usedOf(n).unreadable, row(usedOf(n).rows, 'network:read:Web search')!.answer], [1, 'unknown'])
})

test('a hidden rule, PowerShell spelling and searches', () => {
  const answers = (allow: string[], calls: Call[], more = {}) => {
    const m = withRules(allow, more)
    save(m, 'a.jsonl', lines(m.context.project, calls))
    return usedOf(m).rows
  }
  // A rule whose text is hidden can't be compared.
  const hidden = answers(['Bash(TOKEN=abc git status)'], [bash('TOKEN=abc git status')]).filter((r) => r.grant.includes('hidden command'))
  assert.deepEqual(hidden.map((r) => r.answer), ['unknown'])
  for (const command of ['get-content a.txt', 'gc a.txt', 'gc a.txt # note']) assert.equal(row(answers(['PowerShell(Get-Content *)'], [{ name: 'PowerShell', input: { command } }]), 'command:run:PowerShell Get-Content *')!.answer, 'unknown', command)
  const env = { [`${PROJECT}/.env`]: 'KEY=1' }
  const grep = (input: object, name = 'Grep') => answers(['Read'], [{ name, input }], env)
  assert.equal(row(grep({ pattern: 'KEY', glob: '.env' }), 'secret:read:.env')!.answer, 'unknown')
  assert.equal(row(grep({ pattern: 'KEY' }), 'secret:read:~/.ssh')!.answer, 'not-seen')
  assert.equal(row(grep({ pattern: '../../**' }, 'Glob'), 'secret:read:~/.ssh')!.answer, 'unknown')
})

test('a normal scan does not open a session that a settings file links to', () => {
  const m = withRules(['WebSearch'], { [`${PROJECT}/.mcp.json`]: '{}' })
  const file = save(m, 'a.jsonl', lines(m.context.project, []))
  const real = guardedFs(m.root)
  // Making a real link needs admin rights on Windows, which also has other names for the same file.
  for (const name of [file, `${file}::$DATA`, `${file}.`, file.replace('a.jsonl', 'A~1.JSO')]) {
    m.context.reader = new Reader({ ...real, realpathSync: (p) => (p.endsWith('.mcp.json') ? name : real.realpathSync(p)), pieces: () => assert.fail('it was opened'), readFileSync: (p) => (assert.doesNotMatch(p, /\.jso/i), real.readFileSync(p)) })
    assert.match(JSON.stringify(scan(m.context, NOW).problems), /did not open it/, name)
  }
})

test('huge and broken session files finish quickly', () => {
  const m = withRules(['Bash(git status)', 'WebSearch', `Read(${'*a'.repeat(140)}Z)`])
  const long = (n: number) => ({ name: 'Read', input: { file_path: join(m.context.project, `${'a'.repeat(n)}.txt`) } })
  save(m, 'd.jsonl', lines(m.context.project, [long(3000), long(2_000_000)]))
  save(m, 'a.jsonl', lines(m.context.project, [bash('git status;'.repeat(500_000)), bash('a*b'.repeat(500_000))]) + '\n'.repeat(5_000_000))
  save(m, 'c.jsonl', lines(m.context.project, Array.from({ length: 60 }, () => bash('ls|'.repeat(3299) + 'ls'))))
  save(m, 'b.jsonl', lines(m.context.project, []) + 'x\n'.repeat(2_000_000))
  const start = performance.now()
  assert.equal(usedOf(m).sessions, 4)
  assert.ok(performance.now() - start < 5000)
})

test('reading stops when it takes too long, and says so', () => {
  const m = withRules(['WebSearch'])
  save(m, 'a.jsonl', lines(m.context.project, [bash('ls'), bash('ls')]))
  const read = (time?: number, wait = 0) => {
    let uses = 0
    const { unreadable, blind } = readClaudeSessions(m.context, new Date(ago(30)), NOW, () => {
      uses++
      for (const end = performance.now() + wait; performance.now() < end; );
    }, time)
    return [uses, unreadable, blind]
  }
  assert.deepEqual(read(), [2, 0, false])
  assert.deepEqual(read(0), [0, 1, true])
  // The first call used up the time, so the second is never reached.
  assert.deepEqual(read(1000, 1100), [1, 1, true])
})

test('a session bigger than the limit for settings is still read', () => {
  const m = withRules(['WebSearch', 'WebFetch'])
  const p = m.context.project
  // Longer than one piece, and written in letters that take more than one byte.
  const filler = JSON.stringify({ type: 'progress', note: '\u00e9\u6f22'.repeat(300_000) })
  save(m, 'a.jsonl', lines(p, [bash('ls')]) + `${filler}\n`.repeat(50) + lines(p, [{ name: 'WebSearch', input: {} }]))
  const { sessions, unreadable, unknown, rows } = usedOf(m)
  assert.deepEqual([sessions, unreadable, unknown], [1, 0, 0])
  assert.equal(row(rows, 'network:read:Web search')!.times, 1)
  assert.equal(row(rows, 'network:read:Web search')!.answer, 'used')
})

test('lines come out whole wherever the pieces end, and a line too long is not kept', () => {
  const m = withRules([])
  const all = Buffer.from('\ufeffone\n\u00e9\u6f22\r\n\nlast')
  const file = save(m, 'a.jsonl', 'x')
  const read = (size: number, longest?: number, fail = false) => {
    const reader = new Reader({ ...guardedFs(m.root), *pieces() {
      const shared = Buffer.alloc(size)
      for (let at = 0; at < all.length; at += size) yield shared.subarray(0, all.copy(shared, 0, at, at + size))
      if (fail) throw Object.assign(new Error(), { code: 'EIO' })
    } })
    const session = reader.readSession(file, longest)
    assert.ok(session.status === 'ok')
    return [...session.lines()].filter((l) => l !== '')
  }
  for (let size = 1; size <= all.length; size++) assert.deepEqual(read(size), ['one', '\u00e9\u6f22\r', 'last'], `${size}`)
  for (const size of [1, 4, all.length]) assert.deepEqual(read(size, 4), [{ bad: 'long' }, { bad: 'long' }, 'last'])
  assert.deepEqual(read(5, undefined, true), ['one', '\u00e9\u6f22\r', { bad: 'lost' }])
})

test('a session that stops being readable halfway keeps what it had, and nothing is called not seen', () => {
  const m = withRules(['WebSearch', 'WebFetch'])
  save(m, 'a.jsonl', lines(m.context.project, [{ name: 'WebSearch', input: {} }]))
  const real = guardedFs(m.root)
  m.context.reader = new Reader({ ...real, *pieces(p) { yield* real.pieces(p); throw Object.assign(new Error(), { code: 'EIO' }) } })
  const used = usedOf(m)
  assert.deepEqual([used.sessions, used.unreadable], [1, 1])
  assert.equal(row(used.rows, 'network:read:Web search')!.answer, 'used')
  assert.equal(row(used.rows, 'network:send:Any website')!.answer, 'unknown')
})

test('reading stops in the middle of an endless line', () => {
  const m = withRules(['WebSearch'])
  save(m, 'a.jsonl', 'x')
  m.context.reader = new Reader({ ...guardedFs(m.root), *pieces() { for (const piece = Buffer.alloc(1024 * 1024, 'x'); ; ) yield piece } })
  const start = performance.now()
  assert.equal(readClaudeSessions(m.context, new Date(ago(30)), NOW, () => {}, 300).unreadable, 1)
  assert.ok(performance.now() - start < 3000)
})

test('Claude Code\'s own tools are known, and a file it sent is unclear', () => {
  const answers = (allow: string[], ...calls: Call[]) => {
    const m = withRules(allow, { [`${PROJECT}/.env`]: 'KEY=1' })
    save(m, 'a.jsonl', lines(m.context.project, calls))
    return usedOf(m)
  }
  const plain = answers(['WebSearch'], { name: 'SubagentHandback', input: { message: 'zebra' } }, { name: 'ListPlugins', input: {} })
  assert.deepEqual([plain.unknown, row(plain.rows, 'network:read:Web search')!.answer], [0, 'not-seen'])
  const monitor = answers(['Bash(git status)', 'Bash(npm test)'], { name: 'Monitor', input: { command: 'git status', description: 'zebra' } })
  // It answers when the command starts, so nobody can say how far that got.
  assert.equal(row(monitor.rows, 'command:run:git status')!.answer, 'unknown')
  assert.equal(row(answers(['Bash(git status)'], bash('git status', { input: { command: 'git status', run_in_background: true } })).rows, 'command:run:git status')!.answer, 'unknown')
  assert.equal(row(monitor.rows, 'command:run:npm test')!.answer, 'not-seen')
  const sent = answers(['Read', 'WebSearch'], { name: 'SendUserFile', input: { files: ['a.txt', '.env'], status: 'normal' } })
  assert.equal(row(sent.rows, 'secret:read:.env')!.answer, 'unknown')
  assert.equal(row(sent.rows, 'secret:read:~/.ssh')!.answer, 'not-seen')
  assert.equal(row(sent.rows, 'network:read:Web search')!.answer, 'not-seen')
  // A shape it doesn't know is never guessed.
  for (const call of [{ name: 'Monitor', input: { ws: 'zebra' } }, { name: 'SendUserFile', input: { files: 'a.txt' } }, { name: 'SendUserFile', input: { files: [1] } }]) assert.equal(row(answers(['WebSearch'], call).rows, 'network:read:Web search')!.answer, 'unknown')
})

test('a skill could have run any command, or used the server it came from', () => {
  const more = { [`${PROJECT}/.mcp.json`]: json({ mcpServers: { docs: { url: 'https://a.example.com' }, notes: { url: 'https://b.example.com' } } }), [`${PROJECT}/.claude/settings.local.json`]: json({ enableAllProjectMcpServers: true }) }
  const answers = (call: Call) => {
    const m = withRules(['Bash(git status)', 'PowerShell(Get-Content *)', 'WebSearch', 'mcp__docs', 'mcp__notes'], more)
    save(m, 'a.jsonl', lines(m.context.project, [call]))
    const { rows } = usedOf(m)
    return ['command:run:git status', 'command:run:PowerShell Get-Content *', 'mcp:use:docs', 'mcp:use:notes', 'network:read:Web search'].map((g) => row(rows, g)!.answer)
  }
  assert.deepEqual(answers({ name: 'Skill', input: { skill: 'zebra' } }), ['unknown', 'unknown', 'not-seen', 'not-seen', 'not-seen'])
  for (const call of [{ name: 'Skill', input: { skill: 'docs:zebra' } }, { name: 'SlashCommand', input: { command: '/mcp__docs__zebra 1' } }]) assert.deepEqual(answers(call), ['unknown', 'unknown', 'unknown', 'not-seen', 'not-seen'])
  assert.equal(answers({ name: 'Skill', input: { name: 'zebra' } })[4], 'unknown')
})

test('a session is opened once, so nobody can swap it after the check', () => {
  const m = withRules(['WebSearch'])
  save(m, 'a.jsonl', lines(m.context.project, [bash('ls')]))
  let opened = 0
  const real = guardedFs(m.root)
  m.context.reader = new Reader({ ...real, pieces: (p) => (opened++, real.pieces(p)) })
  assert.equal(usedOf(m).sessions, 1)
  assert.equal(opened, 1)
})

test('a broken or oversized first line is never forgotten', () => {
  for (const first of ['{"type":', `"${'x'.repeat(65 * 1024 * 1024)}"`]) {
    const m = withRules(['WebSearch'])
    save(m, 'a.jsonl', lines(m.context.project, []))
    save(m, 'b.jsonl', `${first}\n${lines(`${m.context.project.slice(0, -4)}.app`, [])}`)
    const used = usedOf(m)
    assert.deepEqual([used.sessions, used.unknown, row(used.rows, 'network:read:Web search')!.answer], [1, 1, 'unknown'])
  }
})

test('a small file cannot use up the memory or the time', () => {
  const read = (text: (p: string) => string, time?: number, wait = 0) => {
    const m = withRules(['WebSearch'])
    save(m, 'a.jsonl', text(m.context.project))
    let uses = 0
    const start = performance.now()
    const { blind } = readClaudeSessions(m.context, new Date(ago(30)), NOW, () => {
      uses++
      for (const end = performance.now() + wait; performance.now() < end; );
    }, time)
    return { blind, uses, took: performance.now() - start }
  }
  const one = (cwd: string, content: object[]) => `${JSON.stringify({ type: 'assistant', cwd, timestamp: ago(1), message: { content } })}\n`
  const call = (i: number, name: string, input: object) => ({ type: 'tool_use', id: `t${i}`, name, input })
  // Short names that turn into long paths.
  const deep = 'd/'.repeat(2000)
  assert.equal(read((p) => one(p, []) + one(deep, [call(0, 'SendUserFile', { files: Array(17_000).fill('a') })])).blind, true)
  const many = read((p) => one(p, []) + one(deep, Array.from({ length: 50_000 }, (_, i) => call(i, 'Glob', {}))))
  assert.ok(many.blind && many.uses === 0)
  // Every kind of name counts, not only paths.
  assert.equal(read((p) => Array.from({ length: 70 }, (_, i) => one(p, [call(i, `mcp__${i}${'x'.repeat(1024 * 1024)}`, {})])).join('')).blind, true)
  // A folder that is mostly slashes was slow to compare.
  const slashes = read(() => one(`/${'/'.repeat(182_000)}x`, []))
  assert.ok(slashes.blind && slashes.took < 2000)
  // Calls without an answer are handled at the end, and the time limit holds there too.
  const left = read((p) => one(p, Array.from({ length: 250 }, (_, i) => call(i, 'WebSearch', {}))), 1000, 50)
  assert.ok(left.blind && left.uses > 0 && left.uses < 50, `${left.uses}`)
})

test('a line with too many parts is not parsed, and long text is', () => {
  const m = withRules(['WebSearch'])
  const line = (content: unknown) => `${JSON.stringify({ type: 'user', cwd: m.context.project, timestamp: ago(1), message: { content } })}\n`
  const unknown = (extra: string) => {
    save(m, 'a.jsonl', lines(m.context.project, []) + extra)
    return usedOf(m).unknown
  }
  assert.equal(unknown(line('[,{\\"'.repeat(1_000_000))), 0)
  assert.equal(unknown(line(Array(700_000).fill([]))), 1)
})

test('many repeated or long calls keep little in memory', () => {
  const m = withRules(['Bash(git status)'])
  const p = m.context.project
  save(m, 'a.jsonl', lines(p, Array.from({ length: 300 }, () => ({ name: 'Monitor', input: { command: 'ls;'.repeat(3300) } }))))
  save(m, 'b.jsonl', lines(p, Array.from({ length: 80 }, (_, i) => ({ name: 'SlashCommand', input: { command: `/mcp__notes__pdf${i} ${'x'.repeat(1024 * 1024)}` }, answered: false }))))
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc') as () => void
  const kept: Use[] = []
  gc()
  const before = process.memoryUsage().heapUsed
  readClaudeSessions(m.context, new Date(ago(30)), NOW, (use) => use.kind === 'mcp' && kept.push(use))
  gc()
  assert.equal(kept.length, 80)
  assert.ok(process.memoryUsage().heapUsed - before < 20 * 1024 * 1024)
  assert.equal(usedOf(m).sessions, 2)
})

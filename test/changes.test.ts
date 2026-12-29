import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { compareText, readSaved } from '../src/changes-text.ts'
import { compare, type Direction } from '../src/changes.ts'
import type { Report } from '../src/model.ts'
import { Reader } from '../src/reader.ts'
import { scan } from '../src/scan.ts'
import { guardedFs, makeTree } from './helpers.ts'
import { ANTIGRAVITY, HOME, machine, PROJECT, samples, type Sample } from './samples.ts'

const json = (v: unknown) => JSON.stringify(v, null, 2)
const report = (sample: Sample) => scan(machine({ platform: 'linux', ...sample }).context)
const GIT = { [`${PROJECT}/.git/HEAD`]: '' }
const claude = (permissions: object, files: Record<string, string> = {}) => report({ files: { ...GIT, [`${HOME}/.claude/settings.json`]: json({ permissions: { defaultMode: 'default', ...permissions } }), ...files } })
const text = (a: Report, b: Report, width = 100) => compareText(compare(a, b), { colour: false, width })
const found = (a: Report, b: Report, direction?: Direction) => compare(a, b).access.filter((c) => !direction || c.direction === direction).map((c) => `${c.name}: ${c.was.text} -> ${c.now.text}`)

test('nothing changes when nothing changed, for every sample', () => {
  for (const [name, sample] of Object.entries(samples)) {
    const [a, b] = [report(sample), report(sample)]
    const c = compare(a, b)
    assert.deepEqual([c.access, c.newRisks, c.goneRisks], [[], [], []], name)
    assert.match(text(a, b), /Nothing changed in the access TraceGuard can see\./)
  }
})

test('one new rule shows what it opens, the line behind it and the new risk', () => {
  const a = claude({ allow: ['Bash(git status)'] })
  const b = claude({ allow: ['Bash(git status)', 'Bash(*)'] })
  assert.ok(found(a, b, 'more').includes('Any shell command: asks first -> allowed'))
  assert.ok(found(a, b, 'more').includes('Any website: asks first -> allowed'))
  assert.deepEqual(found(a, b).length, found(a, b, 'more').length)
  const shown = text(a, b)
  assert.match(shown, /^Claude Code can do more than before\.$/m)
  assert.match(shown, /New risks \(\d\)\n {2}- Claude Code can run any command without asking/)
  assert.match(shown, /Any shell command: was asks first, now allowed/)
  assert.match(shown, /\+ ~\/\.claude\/settings\.json, line 6: "Bash\(\*\)"/)
  // The other way round is less access, and the risk is gone.
  assert.deepEqual(found(b, a, 'less').length, found(a, b, 'more').length)
  assert.match(text(b, a), /can do less than before[\s\S]*Risks that are gone/)
})

test('a removed block counts as more access, and shows the line that went', () => {
  const a = claude({ deny: ['Read(~/.ssh/**)', 'Bash(rm *)'] })
  const b = claude({})
  assert.deepEqual(found(a, b, 'more').sort(), ['Read ~/.ssh: blocked -> asks first', 'Run rm *: blocked -> asks first'])
  assert.match(text(a, b), /- ~\/\.claude\/settings\.json, line \d: "Bash\(rm \*\)"/)
})

test('only lines that really came or went are marked', () => {
  const marked = (a: Report, b: Report) => text(a, b).match(/^ {6}[-+] .*/gm)?.map((l) => l.trim().replace(/, line \d+/, '')) ?? []
  const file = '~/.claude/settings.json'
  // The mode line is in both files. It just matters for different things.
  assert.deepEqual(marked(claude({ deny: ['WebFetch'] }), claude({})), [`- ${file}: "WebFetch"`])
  assert.deepEqual(marked(claude({}), claude({ allow: ['WebFetch'] })), [`+ ${file}: "WebFetch"`])
  // The mode line only stopped mattering, so it isn't called gone. Its value changing is another matter.
  assert.doesNotMatch(marked(claude({ allow: ['Bash(git status)'] }), claude({ allow: ['Bash(git status)', 'Bash(*)'] })).join(), /defaultMode/)
  assert.doesNotMatch(marked(claude({ allow: ['Bash(*)'] }), claude({})).join(), /defaultMode/)
  const mode = (m: string) => claude({ defaultMode: m })
  assert.deepEqual([...new Set(marked(mode('default'), mode('acceptEdits')))], [`- ${file}: "defaultMode": "default"`, `+ ${file}: "defaultMode": "acceptEdits"`])
  // The old allow rule may still be there under the new block, so only the block is certain.
  assert.deepEqual([...new Set(marked(claude({ allow: ['WebFetch'] }), claude({ allow: ['WebFetch'], deny: ['WebFetch(*)'] })))], [`+ ${file}: "WebFetch(*)"`])
  // Moving a rule to another list keeps its text, so the line is shown without a mark.
  const moved = text(claude({ allow: ['Bash(ls)'] }), claude({ ask: ['Bash(ls)'] }))
  assert.match(moved, /An ask rule covers it[^\n]*\n {6}~\/\.claude\/settings\.json, line \d: "Bash\(ls\)"/)
})

test('moved lines and rules that change nothing are not reported', () => {
  assert.deepEqual(found(claude({ allow: ['Bash(ls)', 'Bash(pwd)'] }), claude({ allow: ['Bash(pwd)', 'Bash(ls)'] })), [])
  assert.deepEqual(found(claude({}), claude({ ask: ['Bash(git push *)'] })), [], 'it asked before too')
})

test('servers: new ones, removed ones and ones that are switched off', () => {
  const server = (more: object = {}) => ({ [`${PROJECT}/.mcp.json`]: json({ mcpServers: { db: { command: 'db' } } }), ...more })
  assert.deepEqual(found(claude({}), claude({}, server())), ['MCP server db: not connected -> asks first'])
  assert.deepEqual(found(claude({}, server()), claude({}), 'less'), ['MCP server db: asks first -> not connected'])
})

test('"can\'t tell" on either side is never called more or less', () => {
  const [a, b] = [report(samples.claudeSafe), report(samples.claudeBroken)]
  const c = compare(a, b).access
  assert.ok(c.some((x) => x.direction === 'unclear'))
  for (const x of c) if (`${x.was.text}${x.now.text}`.includes("can't tell")) assert.equal(x.direction, 'unclear', x.name)
  assert.match(text(a, b), /Could not read/)
})

test('leaving the sandbox is more access', () => {
  const box = (mode: string) => report({ files: { ...GIT, [`${HOME}/.codex/config.toml`]: `sandbox_mode = "${mode}"\napproval_policy = "on-request"\n` } })
  assert.ok(found(box('workspace-write'), box('danger-full-access'), 'more').includes('Any shell command: allowed inside its sandbox -> allowed'))
})

test('a new agent gets one line, not a list of everything', () => {
  const both: Sample = { files: { ...samples.claudeSafe.files, [ANTIGRAVITY]: json({ agentMode: '' }) } }
  const [a, b] = [report(samples.claudeSafe), report(both)]
  assert.deepEqual(found(a, b), [])
  assert.match(text(a, b), /Antigravity CLI is new here\.\nAntigravity CLI was not found before\./)
  assert.match(text(b, a), /Antigravity CLI was found before, but not now\./)
  // Reports from 0.1.0 don't know this agent at all.
  const old = { ...a, tool: { ...a.tool, version: '0.1.0' }, agents: a.agents.filter((x) => x.id !== 'antigravity-cli') }
  assert.match(text(old, b), /too old to cover Antigravity CLI/)
  assert.match(text(old, b).replace(/\s+/g, ' '), /from TraceGuard 0\.1\.0 .* Some differences may come from TraceGuard itself/)
})

test('hidden commands are counted, because they can\'t be matched up', () => {
  const hidden = (n: number) => claude({ allow: Array.from({ length: n }, (_, i) => `Bash(deploy --password madeup${i})`) })
  assert.deepEqual(found(hidden(2), hidden(2)), [])
  const [change] = compare(hidden(1), hidden(2)).access
  assert.deepEqual([change!.direction, change!.was.text, change!.now.text], ['unclear', '1 allowed', '2 allowed'])
  assert.doesNotMatch(text(hidden(1), hidden(2)), /madeup/)
})

test('fits a narrow terminal, and a saved report can\'t control it', () => {
  const a = claude({})
  const b = claude({ allow: ['Bash(*)'] })
  for (const line of text(a, b, 40).split('\n')) if (/\s\S+\s/.test(line.trim())) assert.ok(line.length <= 40, line)
  const evil = structuredClone(a) as any
  evil.scannedAt = '\u001b[2J'
  evil.tool.version = '9\u001b[31m\n\nNothing changed'
  evil.findings = [{ id: 'x', agent: 'claude-code', title: 'bad\u001b]0;x\u0007\nNew risks', sources: [] }]
  assert.doesNotMatch(text(evil, b), /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]|^New risks$/m)
})

test('saved reports: what is accepted, and what is refused without quoting it', () => {
  const root = makeTree({ 'x/.keep': '' })
  const reader = new Reader(guardedFs(root))
  const good = json(report(samples.claudeRisky))
  const load = (content: string | Buffer) => {
    writeFileSync(join(root, 'before.json'), content)
    return readSaved(reader, join(root, 'before.json'))
  }
  assert.equal(typeof load(good), 'object')
  // What "> before.json" gives in Windows PowerShell.
  assert.equal(typeof load(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(good, 'utf16le')])), 'object')
  const change = (f: (r: any) => void) => {
    const r = JSON.parse(good)
    f(r)
    return json(r)
  }
  for (const bad of ['', 'hunter2', '[]', 'null', '{"schemaVersion":1}', change((r) => (r.schemaVersion = 2)), change((r) => (r.grants[0].decision = 'hunter2')), change((r) => (r.grants[1].sources = [null])), change((r) => (r.grants = [null])), change((r) => (r.agents = {})), change((r) => (r.findings[0].sources = 'hunter2'))]) {
    const said = load(bad)
    assert.ok(typeof said === 'string', bad.slice(0, 40))
    assert.match(said, /isn't a report/)
    assert.doesNotMatch(said, /hunter2|before\.jsonx/)
  }
  assert.match(readSaved(reader, join(root, 'nope-hunter2.json')) as string, /^TraceGuard can't find that saved report\.$/)
  writeFileSync(join(root, '.env'), good)
  assert.match(readSaved(reader, join(root, '.env')) as string, /secret file/)
})

test('blocking a file while any command is allowed is never called more access', () => {
  const a = claude({ allow: ['Bash(*)'] })
  const b = claude({ allow: ['Bash(*)'], deny: ['Read(~/.ssh/**)'] })
  assert.deepEqual(found(a, b, 'unclear'), ["Read ~/.ssh: allowed -> can't tell"])
  assert.match(text(a, b), /^No extra access, but TraceGuard can't tell if there is less\.$/m)
  // The other way round it might be more, so it still says so.
  assert.match(text(b, a), /^Something changed, but TraceGuard can't tell if it gives more access\.$/m)
  // Less access that is certain leads.
  assert.match(text(claude({ allow: ['Bash(*)', 'WebSearch'] }), b), /^Claude Code can do less than before\.$/m)
})

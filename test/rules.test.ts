import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Finding } from '../src/model.ts'
import { scan } from '../src/scan.ts'
import { HOME, machine, PROJECT, samples, type Sample } from './samples.ts'

const json = (v: unknown) => JSON.stringify(v, null, 2)
const GIT = { [`${PROJECT}/.git/HEAD`]: '' }
const AWS = { [`${HOME}/.aws/credentials`]: 'x' }
const run = (files: Record<string, string>, more: Partial<Sample> = {}) => scan(machine({ platform: 'linux', ...more, files: { ...GIT, ...files } }).context)
const claude = (settings: object, files: Record<string, string> = {}, more: Partial<Sample> = {}) => run({ [`${HOME}/.claude/settings.json`]: json(settings), ...files }, more)
const codex = (toml: string, files: Record<string, string> = {}, more: Partial<Sample> = {}) => run({ [`${HOME}/.codex/config.toml`]: toml, ...files }, more)
const rules = (r: { findings: Finding[] }) => [...new Set(r.findings.map((f) => f.rule))]
const has = (r: { findings: Finding[] }, rule: number) => rules(r).includes(rule as Finding['rule'])
const ask = { defaultMode: 'default' }
const mcp = (server: object) => ({ [`${PROJECT}/.mcp.json`]: json({ mcpServers: { db: server } }) })

/** For each rule: a setup that triggers it, and one that only just doesn't. */
const cases: [Finding['rule'], string, () => ReturnType<typeof scan>, string, () => ReturnType<typeof scan>][] = [
  [1, 'secrets and any website', () => claude({ permissions: { ...ask, allow: ['WebFetch', 'Read(~/.aws/**)'] } }, AWS),
    'secrets and one website', () => claude({ permissions: { ...ask, allow: ['WebFetch(domain:docs.example.com)', 'Read(~/.aws/**)'] } }, AWS)],
  [2, 'any command', () => claude({ permissions: { ...ask, allow: ['Bash(*)'] } }),
    'any command, but only in a sandbox', () => codex('sandbox_mode = "workspace-write"\n')],
  [3, 'no approvals and no sandbox', () => codex('sandbox_mode = "danger-full-access"\napproval_policy = "never"\n'),
    'no approvals, with a sandbox', () => codex('sandbox_mode = "workspace-write"\napproval_policy = "never"\n')],
  [4, 'a token written out', () => claude({ permissions: ask }, mcp({ url: 'https://x.example.com', headers: { Authorization: 'Bearer abc123def456' } })),
    'a token from the environment', () => claude({ permissions: ask }, mcp({ url: 'https://x.example.com', headers: { Authorization: 'Bearer ${DB_TOKEN}' } }))],
  [5, 'a project file with a hook', () => claude({ permissions: ask }, { [`${PROJECT}/.claude/settings.json`]: json({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } }) }),
    'a project file that only blocks', () => claude({ permissions: ask }, { [`${PROJECT}/.claude/settings.json`]: json({ permissions: { deny: ['Read(.env)'] } }) })],
  [6, 'an unpinned package', () => claude({ permissions: ask }, mcp({ command: 'npx', args: ['-y', 'db-mcp@latest'] })),
    'a pinned package', () => claude({ permissions: ask }, mcp({ command: 'npx', args: ['-y', 'db-mcp@2.0.1'] }))],
  [7, 'a readable .env', () => claude({ permissions: ask }, { [`${PROJECT}/.env`]: 'x' }),
    'a readable place with no .env in it', () => claude({ permissions: ask })],
  [8, 'edits anywhere', () => claude({ permissions: { ...ask, allow: ['Edit'] } }),
    'edits in the project', () => claude({ permissions: { ...ask, allow: ['Edit(*)'] } })],
]
for (const [rule, yes, trigger, no, miss] of cases) {
  test(`rule ${rule}: ${yes}, but not ${no}`, () => {
    const report = trigger()
    const finding = report.findings.find((f) => f.rule === rule)
    assert.ok(finding, 'it should trigger')
    assert.equal(finding.level, rule <= 4 ? 'high' : 'medium')
    assert.ok(finding.fix.changes.length > 0, 'it should say what to change')
    assert.ok(finding.sources.every((s) => s.file && s.line))
    for (const id of finding.grants) assert.ok(report.grants.some((g) => g.id === id), id)
    assert.equal(has(miss(), rule), false, 'the near miss should not trigger')
  })
}

test('the same rules work for Codex', () => {
  const secret = '[mcp_servers.db]\ncommand = "npx"\nargs = ["-y", "db-mcp"]\nenv = { DB_PASSWORD = "hunter2hunter2" }\n'
  const r = codex(`sandbox_mode = "workspace-write"\n${secret}[sandbox_workspace_write]\nnetwork_access = true\nwritable_roots = ["/srv/shared"]\n`, AWS)
  assert.deepEqual(rules(r), [1, 4, 6, 7, 8])
  const f = r.findings.find((x) => x.rule === 4)!
  assert.deepEqual([f.sources[0]!.file, f.sources[0]!.line], ['~/.codex/config.toml', 5])
  assert.doesNotMatch(json(r), /hunter2/)
})

test('when two files grant the same thing, the fix names both', () => {
  const r = scan(machine(samples.claudeRisky).context)
  const website = r.findings.find((f) => f.rule === 1)!
  assert.deepEqual(website.fix.changes.filter((c) => c.remove === '"WebFetch"').map((c) => [c.file, c.line]), [['.claude/settings.json', 4], ['~/.claude/settings.json', 6]])
  assert.match(website.fix.text, /change them all/)
})

// Every fix is applied and scanned again in the fixes-*.test.ts files. This is the case
// that was seen: no sandbox setting, in a folder where Codex is read-only.
test('blocking a secret keeps Codex read-only where it was read-only', () => {
  const lines = (r: ReturnType<typeof scan>) => r.findings.find((f) => f.id === 'codex:7:~/.aws')!.fix.changes.flatMap((c) => c.add.map((a) => `${c.file} ${a}`))
  const loose = codex('model = "x"\n', AWS, { trusted: false })
  assert.equal(loose.findings.length, 0, 'an untrusted project asks first')
  const asks = codex('approval_policy = "on-request"\n', AWS, { trusted: false })
  assert.ok(lines(asks).includes('~/.codex/config.toml extends = ":read-only"'))
  // A trusted project may already be edited. Its own file keeps that from reaching other folders.
  assert.ok(lines(codex('model = "x"\n', AWS)).includes('.codex/config.toml extends = ":workspace"'))
})

test('the headline claims only what was found', () => {
  const text = (r: ReturnType<typeof scan>) => r.headline && r.headline.before + r.headline.phrases.map((p) => p.text).join(' | ') + r.headline.after
  assert.equal(text(scan(machine(samples.claudeRisky).context)), 'Claude Code can read your AWS keys | open any website | run any command without asking you.')
  assert.equal(text(scan(machine(samples.claudeSafe).context)), null)
  assert.equal(text(scan(machine(samples.empty).context)), null)
  assert.equal(text(claude({ permissions: ask }, mcp({ url: 'https://x.example.com', headers: { 'X-Api-Key': 'abc123def456' } }))), 'Claude Code has a secret written in its settings.')
  for (const sample of Object.values(samples)) {
    const r = scan(machine(sample).context)
    for (const p of r.headline?.phrases ?? []) assert.ok(r.findings.some((f) => f.id === p.finding))
  }
})

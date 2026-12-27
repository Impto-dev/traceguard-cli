import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Finding } from '../src/model.ts'
import { makeHeadline } from '../src/headline.ts'
import { scan } from '../src/scan.ts'
import { textReport } from '../src/terminal.ts'
import { ANTIGRAVITY, HOME, machine, PROJECT, samples, type Sample } from './samples.ts'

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

test('the same rules work for Antigravity CLI', () => {
  const agy = (settings: object, files: Record<string, string> = {}) => run({ [ANTIGRAVITY]: json(settings), ...files }, {})
  const all = agy({ toolPermission: 'always-proceed' }, {
    ...AWS,
    [`${HOME}/.gemini/config/mcp_config.json`]: json({ mcpServers: { db: { command: 'npx', args: ['-y', 'db-mcp'], env: { DB_PASSWORD: 'hunter2hunter2' } } } }),
    [`${PROJECT}/.agents/hooks.json`]: json({ check: { Stop: [{ command: 'x' }] } }),
  })
  assert.deepEqual(rules(all), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.doesNotMatch(json(all), /hunter2/)
  // Its docs give no way to name a variable, so the fix must not promise one.
  const fix = all.findings.find((f) => f.rule === 4)!.fix
  assert.match(fix.title, /out of this file/)
  assert.ok(fix.changes.every((c) => c.add.every((a) => !a.includes('${'))))
  assert.deepEqual(rules(agy({ agentMode: '' }, AWS)), [])
  assert.equal(all.headline!.before, 'Antigravity CLI can ')
})

test('when two files grant the same thing, the fix names both', () => {
  const r = scan(machine(samples.claudeRisky).context)
  const website = r.findings.find((f) => f.rule === 1)!
  assert.deepEqual(website.fix.changes.filter((c) => c.remove === '"WebFetch"').map((c) => [c.file, c.line]), [['.claude/settings.json', 4], ['~/.claude/settings.json', 6]])
  assert.match(website.fix.text, /change them all/)
})

test('a long ID in a server\'s env raises nothing and stays hidden', () => {
  const id = '1f0c2f5e-7a2b-4c57-9d0e-3b1a7c5d9e42'
  const toml = (name: string) => codex(`sandbox_mode = "read-only"\n[mcp_servers.a]\ncommand = "a"\nenv = { ${name} = '\\\\.\\pipe\\${id}' }\n`)
  const server = (name: string) => claude({ permissions: ask }, mcp({ command: 'a', env: { [name]: `/tmp/${id}` } }))
  for (const make of [toml, server]) {
    assert.equal(has(make('NATIVE_PIPE_DIRECTORY'), 4), false)
    assert.equal(has(make('PIPE_TOKEN'), 4), true)
    for (const name of ['NATIVE_PIPE_DIRECTORY', 'PIPE_TOKEN']) assert.doesNotMatch(json(make(name)), /1f0c2f5e|3b1a7c5d9e42/)
  }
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

test('the headline always includes a high risk when there is one', () => {
  const said = (r: ReturnType<typeof scan>) => r.headline!.phrases.map((p) => r.findings.find((f) => f.id === p.finding)!)
  const secret = '[mcp_servers.db]\ncommand = "db"\nenv = { DB_PASSWORD = "hunter2hunter2" }\n'
  const pkg = '[mcp_servers.p]\ncommand = "npx"\nargs = ["p-mcp"]\n'
  const net = '[sandbox_workspace_write]\nnetwork_access = true\n'
  const outside = '[sandbox_workspace_write]\nwritable_roots = ["/srv/a"]\n'
  const box = 'sandbox_mode = "workspace-write"\n'
  const danger = 'sandbox_mode = "danger-full-access"\n'
  // The rules each one has to trigger, so that the mixes stay what they claim to be.
  const cases: [string, number[], ReturnType<typeof scan>][] = [
    ['4 alone', [4], codex(box + secret)],
    ['4 with 7', [4, 7], codex(box + secret, AWS)],
    ['4 with 8', [4, 8], codex(box + secret + outside)],
    ['4 with 6, 7 and 8', [4, 6, 7, 8], codex(box + secret + pkg + outside, AWS)],
    ['1 with 7', [1, 7], codex(box + net, AWS)],
    ['1 with 4 and 7', [1, 4, 7], codex(box + secret + net, AWS)],
    ['2 with 8', [2, 8], codex(danger)],
    ['2 with 1, 7 and 8', [1, 2, 7, 8], codex(danger, AWS)],
    ['3 with 2 and 8', [2, 3, 8], codex(`${danger}approval_policy = "never"\n`)],
    ['every one', [1, 2, 3, 4, 6, 7, 8], codex(`${danger}approval_policy = "never"\n${secret}${pkg}`, AWS)],
    ['Claude: 2 alone', [2, 8], claude({ permissions: { ...ask, allow: ['Bash(*)'] } })],
    ['Claude: 3 with 7 and 8', [3, 7, 8], claude({ permissions: { defaultMode: 'bypassPermissions', deny: ['Bash', 'WebFetch'] } }, AWS)],
    ['Claude: 4 with 5', [4, 5], claude({ permissions: ask }, { ...mcp({ url: 'https://x.example.com', headers: { 'X-Api-Key': 'abc123def456' } }), [`${PROJECT}/.claude/settings.json`]: json({ permissions: { allow: ['Bash(make *)'] } }) })],
    ['Claude: 4 with 7', [4, 7], claude({ permissions: ask }, { [`${PROJECT}/.env`]: 'x', ...mcp({ url: 'https://x.example.com', headers: { 'X-Api-Key': 'abc123def456' } }) })],
  ]
  for (const [name, wanted, r] of cases) {
    assert.deepEqual(rules(r), wanted, name)
    assert.ok(said(r).some((f) => f.level === 'high'), `${name}: ${r.headline!.phrases.map((p) => p.text).join(' | ')}`)
    assert.ok(said(r).length <= 3, name)
  }
  // Each high rule by itself, whatever else is going on.
  const one = (rule: number, r: ReturnType<typeof scan>) => makeHeadline(r.agents.filter((a) => a.found), r.findings.filter((f) => f.rule === rule), new Map())!
  const all = cases.find(([n]) => n === 'every one')![2]
  assert.deepEqual([1, 2, 3, 4].map((n) => { const h = one(n, all); return h.before + h.phrases.map((p) => p.text).join(' | ') + h.after }), [
    'Codex can open any website without asking you.',
    'Codex can run any command without asking you.',
    'Codex never asks and has no sandbox.',
    'Codex has a secret written in its settings.',
  ])
})

test('a guess is called a guess, and a setting is not', () => {
  const text = (r: ReturnType<typeof scan>) => textReport(r, { colour: false, width: 100 })
  const part = (r: ReturnType<typeof scan>, title: string) => text(r).split('\n\n').find((p) => p.startsWith(`  ${title}`))!.replace(/\s+/g, ' ')
  // Nothing sets a sandbox, so all of this comes from how Codex usually starts.
  const loose = codex('approval_policy = "on-request"\n', AWS, { trusted: false })
  const usual = codex('model = "x"\n', AWS)
  for (const r of [loose, usual]) {
    assert.match(part(r, 'Codex can read ~/.aws'), /This access is a best guess\. No setting says it for certain\./)
    assert.doesNotMatch(part(r, 'Codex can read ~/.aws'), /how it works by default/)
    // What the guessed sandbox refuses is a guess as well.
    for (const target of ['Any website', 'Files outside the project', '~/.aws', 'Any shell command']) for (const g of r.grants.filter((x) => x.target === target)) assert.equal(g.confidence, 'guessed', `${g.action} ${target}`)
  }
  assert.match(text(loose).split('\n\n')[1]!, /Codex can read your AWS keys[\s\S]*Part of this is a best guess\./)
  assert.doesNotMatch(text(codex('sandbox_mode = "read-only"\n', AWS)), /best guess/)
  // Claude Code reads its own folder whatever the settings say. That one is certain.
  const env = claude({ permissions: ask }, { [`${PROJECT}/.env`]: 'x' })
  assert.match(part(env, 'Claude Code can read .env'), /No setting says so\. This is how it works by default\./i)
  assert.match(part(claude({ permissions: { allow: ['Bash(*)'] } }), 'Claude Code can run any command'), /best guess/)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { codex } from '../src/adapters/codex.ts'
import { parseRules } from '../src/adapters/codex-rules.ts'
import { grantProblems } from '../src/model.ts'
import { own } from '../src/safe.ts'
import { lines } from './compare.ts'
import { expected } from './expected.ts'
import { CODEX_SYSTEM, HOME, machine, PROJECT, samples, type Sample } from './samples.ts'

const scan = (sample: Sample) => codex.scan(machine({ platform: 'linux', ...sample }).context)
const config = (toml: string, more: Partial<Sample> = {}): Sample => ({ ...more, files: { [`${PROJECT}/.git/HEAD`]: '', [`${HOME}/.codex/config.toml`]: toml, ...more.files } })
const grant = (sample: Sample, target: string, action?: string) => scan(sample).grants.find((g) => g.target === target && (!action || g.action === action))
const decision = (sample: Sample, target: string, action?: string) => grant(sample, target, action)?.decision ?? null

for (const name of ['codexSafe', 'codexRisky', 'codexMerged', 'codexUntrusted', 'codexProfile', 'codexBroken', 'empty'] as const) {
  test(`${name}: exact grants, files and lines`, () => {
    for (const platform of ['linux', 'win32'] as const) {
      const { grants } = codex.scan(machine({ ...samples[name], platform }).context)
      assert.deepEqual(lines(grants), lines(expected[name]), platform)
      for (const g of grants) assert.deepEqual(grantProblems(g), [], g.id)
    }
  })
}

test('an untrusted project gives nothing, but what it asks for is still reported', () => {
  const { facts } = scan(samples.codexUntrusted)
  assert.equal(facts.unattended, null)
  assert.equal(facts.project!.active, false)
  assert.deepEqual(facts.project!.sources.map((s) => [s.file, s.line]), [['.codex/config.toml', 1], ['.codex/config.toml', 2]])
})

test('the old sandbox setting beats a permission profile, from any file', () => {
  const s = config('default_permissions = ":read-only"\n', { files: { [`${PROJECT}/.codex/config.toml`]: 'sandbox_mode = "workspace-write"\n' } })
  assert.equal(decision(s, 'Project files', 'write'), 'allow')
  // Unless an organisation limits profiles, which makes Codex use them.
  const limited = config('default_permissions = ":read-only"\nsandbox_mode = "danger-full-access"\n', { files: { [`${CODEX_SYSTEM}/requirements.toml`]: '[allowed_permission_profiles]\n":read-only" = true\n' } })
  assert.equal(decision(limited, 'Project files', 'write'), 'ask')
})

test('built-in profiles', () => {
  assert.equal(scan(config('default_permissions = ":danger-full-access"\napproval_policy = "never"\n')).facts.unattended!.length, 2)
  assert.equal(decision(config('default_permissions = ":workspace"\n'), 'Project files', 'write'), 'allow')
  assert.equal(decision(config('default_permissions = ":read-only"\n'), 'Project files', 'write'), 'ask')
  assert.equal(decision(config('default_permissions = "gone"\n'), 'Project files', 'write'), 'unknown')
})

test('in a profile, the most specific path wins and ties go to deny', () => {
  const profile = (files: string) => config(`default_permissions = "p"\n[permissions.p]\nextends = ":workspace"\n[permissions.p.filesystem]\n${files}\n`)
  assert.equal(decision(profile('"~/.ssh" = "deny"\n"~/.ssh/id_ed25519" = "read"'), '~/.ssh'), 'allow')
  assert.equal(decision(profile('"~" = "deny"'), '~/.ssh'), 'deny')
  assert.equal(decision(profile('":root" = "deny"'), '~/.ssh'), 'deny')
  // No parent and no entries means nothing is open.
  assert.equal(decision(config('default_permissions = "p"\n[permissions.p]\n'), '~/.ssh'), 'ask')
})

test('domain rules only count while the network proxy is on', () => {
  const s = (proxy: string) => config(`default_permissions = "p"\n${proxy}\n[permissions.p]\nextends = ":workspace"\n[permissions.p.network]\nenabled = true\n[permissions.p.network.domains]\n"api.example.com" = "allow"\n`)
  assert.equal(decision(s(''), 'Any website'), 'allow')
  assert.equal(decision(s('features.network_proxy = true'), 'Any website'), 'ask')
  assert.equal(decision(s('features.network_proxy = true'), 'api.example.com'), 'allow')
})

test('approval settings', () => {
  const s = (approval: string) => config(`sandbox_mode = "read-only"\n${approval}\n`)
  assert.equal(decision(s('approval_policy = "never"'), 'Project files', 'write'), 'deny')
  assert.equal(decision(s('approval_policy = { granular = { sandbox_approval = false } }'), 'Project files', 'write'), 'deny')
  assert.equal(decision(s('approvals_reviewer = "auto_review"'), 'Project files', 'write'), 'unknown')
  const retired = scan(s('approval_policy = "untrusted"'))
  assert.match(retired.problems[0]!.why, /no longer supports/)
  assert.ok(retired.grants.every((g) => g.decision === 'unknown'))
})

test('defaults depend on trust', () => {
  assert.equal(decision(config('model = "x"\n'), 'Project files', 'write'), 'allow')
  assert.equal(decision(config('model = "x"\n', { trusted: false }), 'Project files', 'write'), 'ask')
})

test('command rules run outside the sandbox, and the strictest wins', () => {
  const s = (rules: string, more = '') => config(`sandbox_mode = "read-only"\n${more}`, { files: { [`${HOME}/.codex/rules/default.rules`]: rules } })
  const push = grant(s('prefix_rule(pattern=["git", "push"])'), 'git push *')!
  assert.deepEqual([push.decision, push.sandboxed, push.sources[0]!.file, push.sources[0]!.line], ['allow', false, '~/.codex/rules/default.rules', 1])
  assert.equal(decision(s('prefix_rule(pattern=["git", "push"])\nprefix_rule(pattern=["git"], decision="forbidden")'), 'git push *'), 'deny')
  assert.equal(decision(s('prefix_rule(pattern=["git", "push"])\nprefix_rule(pattern=["git", ["push", "pull"]], decision="prompt")'), 'git push *'), 'ask')
  assert.equal(decision(s('prefix_rule(pattern=["git", "push"])\nprefix_rule(pattern=["npm"], decision="forbidden")'), 'git push *'), 'allow')
  // A shell or interpreter means any command.
  assert.deepEqual([grant(s('prefix_rule(pattern=["bash", "-lc"])'), 'Any shell command')!.sandboxed, decision(s('prefix_rule(pattern=["python3"])'), 'Any website')], [false, 'allow'])
  assert.equal(decision(s('prefix_rule(pattern=["curl"])'), 'Any website'), 'allow')
  assert.equal(decision(s('prefix_rule(pattern=["python3", "build.py"])'), 'Any website'), 'ask')
})

test('project command rules need trust', () => {
  const s = (trusted: boolean) => config('sandbox_mode = "read-only"\n', { trusted, files: { [`${PROJECT}/.codex/rules/a.rules`]: 'prefix_rule(pattern=["make"])\n' } })
  assert.equal(decision(s(true), 'make *'), 'allow')
  assert.equal(decision(s(false), 'make *'), null)
})

test('rules files are read without running them', () => {
  const source = (line: number, says: ReturnType<typeof own>) => ({ file: own('x.rules'), line, scope: 'user' as const, says })
  const { rules, unclear } = parseRules(`# comment
prefix_rule(
    pattern = ["gh", "pr", ["view", 'list']],  # trailing
    decision = "prompt",
    match = ["gh pr view 1"],
)
NAME = ["rm"]
prefix_rule(pattern = NAME)
prefix_rule(pattern = ["ls",], justification = """two
lines""")
`, source)
  assert.deepEqual(rules.map((r) => [r.text, r.decision, r.source.line]), [['gh pr (view|list)', 'prompt', 2], ['ls', 'allow', 9]])
  assert.deepEqual(unclear, [7, 8])
})

test('MCP server settings', () => {
  const s = (body: string, more: Partial<Sample> = {}) => config(`sandbox_mode = "read-only"\n[mcp_servers.a]\nurl = "https://a.example.com"\n${body}\n`, more)
  assert.equal(decision(s(''), 'a'), 'unknown')
  assert.equal(decision(s('default_tools_approval_mode = "approve"'), 'a'), 'allow')
  assert.equal(decision(s('default_tools_approval_mode = "prompt"'), 'a'), 'ask')
  assert.equal(decision(s('enabled = false'), 'a'), 'deny')
  assert.equal(decision(s('disabled_tools = ["drop"]'), 'a: drop'), 'deny')
  assert.equal(decision(s('[mcp_servers.a.tools.get]\napproval_mode = "approve"'), 'a: get'), 'allow')
  assert.equal(decision(s('', { files: { [`${CODEX_SYSTEM}/requirements.toml`]: '[mcp_servers.b]\nidentity = { command = "b" }\n' } }), 'a'), 'deny')
})

test('limits set by an organisation', () => {
  const s = (requirements: string, platform: NodeJS.Platform = 'linux') => config('sandbox_mode = "danger-full-access"\napproval_policy = "never"\n', { platform, files: { [`${CODEX_SYSTEM}/requirements.toml`]: requirements } })
  assert.equal(decision(s('allowed_sandbox_modes = ["read-only"]\n'), 'Any shell command'), 'unknown')
  assert.equal(scan(s('allowed_sandbox_modes = ["read-only"]\n')).facts.unattended, null)
  assert.equal(decision(s('allowed_web_search_modes = []\n'), 'Web search'), 'deny')
  const deny = (platform: NodeJS.Platform) => config('sandbox_mode = "read-only"\n', { platform, files: { [`${CODEX_SYSTEM}/requirements.toml`]: '[permissions.filesystem]\ndeny_read = ["~/.ssh"]\n' } })
  assert.equal(decision(deny('linux'), '~/.ssh'), 'deny')
  assert.equal(decision(deny('win32'), '~/.ssh'), 'unknown')
})

test('the project file closest to the scanned folder wins', () => {
  const m = machine({ platform: 'linux', files: { [`${HOME}/code/.git/HEAD`]: '', [`${HOME}/.codex/config.toml`]: 'sandbox_mode = "danger-full-access"\n', [`${HOME}/code/.codex/config.toml`]: 'sandbox_mode = "workspace-write"\n', [`${PROJECT}/.codex/config.toml`]: 'sandbox_mode = "read-only"\n' } })
  const g = codex.scan(m.context).grants.find((x) => x.target === 'Project files' && x.action === 'write')!
  assert.deepEqual([g.decision, g.sources[0]!.file], ['ask', '.codex/config.toml'])
})

test('CODEX_HOME moves the folder', () => {
  const m = machine({ platform: 'linux', files: { [`${HOME}/.codex/config.toml`]: 'sandbox_mode = "danger-full-access"\n', [`${HOME}/work/config.toml`]: 'sandbox_mode = "read-only"\n' } })
  m.context.env.CODEX_HOME = `${m.root}/${HOME}/work`
  assert.equal(codex.scan(m.context).grants.find((g) => g.target === 'Project files' && g.action === 'write')!.decision, 'ask')
})

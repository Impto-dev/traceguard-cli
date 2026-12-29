import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import { test } from 'node:test'
import { antigravity } from '../src/adapters/antigravity.ts'
import { grantProblems } from '../src/model.ts'
import { lines } from './compare.ts'
import { expected, expectedTemp } from './expected.ts'
import { ANTIGRAVITY, HOME, machine, PROJECT, samples, type Sample } from './samples.ts'

const json = (v: unknown) => JSON.stringify(v, null, 2)
const scan = (sample: Sample) => antigravity.scan(machine({ platform: 'linux', ...sample }).context)
const SECRETS = { [`${PROJECT}/.env`]: 'x', [`${HOME}/.aws/credentials`]: 'x' }
const user = (settings: object, more: Partial<Sample> = {}): Sample => ({ ...more, files: { [`${PROJECT}/.git/HEAD`]: '', ...SECRETS, [ANTIGRAVITY]: json(settings), ...more.files } })
const rules = (permissions: object, more: object = {}, rest: Partial<Sample> = {}) => user({ agentMode: '', ...more, permissions }, rest)
const row = (sample: Sample, target: string, action?: string) => scan(sample).grants.find((x) => x.target === target && (!action || x.action === action))
const decision = (sample: Sample, target: string, action?: string) => row(sample, target, action)?.decision ?? null
const MAIN = ['Any shell command', 'Any website', 'Files outside the project'] as const
const main = (s: Sample) => [decision(s, 'Project files', 'write'), decision(s, 'Files outside the project', 'read'), decision(s, 'Files outside the project', 'write'), decision(s, 'Any shell command'), decision(s, 'Any website')]

for (const name of ['antigravitySafe', 'antigravityRisky', 'antigravityAuto', 'antigravityUnset', 'antigravityBroken', 'empty'] as const) {
  test(`${name}: exact grants, files and lines`, () => {
    for (const platform of ['linux', 'win32'] as const) {
      const { grants } = antigravity.scan(machine({ ...samples[name], platform }).context)
      assert.deepEqual(lines(grants), lines([...expected[name], ...(platform === 'win32' ? expectedTemp(name) : [])]), platform)
      for (const g of grants) assert.deepEqual(grantProblems(g), [], g.id)
    }
  })
}

test('it counts as found only when its own files are there', () => {
  const found = (files: Record<string, string>) => scan({ files: { [`${PROJECT}/.git/HEAD`]: '', ...files } }).summary.found
  assert.equal(found({ [ANTIGRAVITY]: '{}' }), true)
  assert.equal(found({ [`${PROJECT}/.agents/mcp_config.json`]: '{}' }), true)
  assert.equal(found({ [`${PROJECT}/_agents/hooks.json`]: '{}' }), true)
  // The app and other tools use these too.
  assert.equal(found({ [`${HOME}/.gemini/config/mcp_config.json`]: '{}', [`${PROJECT}/.agents/skills/x/SKILL.md`]: 'x' }), false)
})

test('modes and presets', () => {
  assert.deepEqual(main(user({ agentMode: '' })), ['ask', 'ask', 'ask', 'ask', 'ask'])
  assert.deepEqual(main(user({ agentMode: 'plan' })), ['ask', 'ask', 'ask', 'ask', 'ask'])
  assert.deepEqual(main(user({ agentMode: 'accept-edits' })), ['allow', 'ask', 'ask', 'ask', 'ask'])
  assert.deepEqual(main(user({ agentMode: 'accept-edits', allowNonWorkspaceAccess: true })), ['allow', 'allow', 'allow', 'ask', 'ask'])
  assert.deepEqual(main(user({ agentMode: '', allowNonWorkspaceAccess: true })), ['ask', 'allow', 'ask', 'ask', 'ask'])
  assert.deepEqual(main(user({ agentMode: 'auto' })), ['allow', 'allow', 'unknown', 'unknown', 'ask'])
  assert.deepEqual(main(user({ toolPermission: 'always-proceed' })), ['allow', 'allow', 'allow', 'allow', 'allow'])
  // Always-proceed inside the sandbox: commands are boxed in, but its file tools are not.
  const boxed = user({ agentMode: '', toolPermission: 'always-proceed', enableTerminalSandbox: true })
  assert.deepEqual(main(boxed), ['allow', 'allow', 'allow', 'allow', 'allow'])
  assert.equal(row(boxed, 'Any shell command')!.sandboxed, true)
  assert.equal(scan(boxed).facts.unattended, null)
  assert.ok(scan(user({ toolPermission: 'always-proceed' })).facts.unattended)
  // This preset only means something with the sandbox on.
  assert.equal(decision(user({ agentMode: '', toolPermission: 'proceed-in-sandbox' }), MAIN[0]), 'ask')
  assert.equal(decision(user({ agentMode: '', toolPermission: 'proceed-in-sandbox', enableTerminalSandbox: true }), MAIN[0]), 'allow')
})

test('strict asks even when a rule allows it, but deny still blocks', () => {
  const s = user({ agentMode: 'auto', toolPermission: 'strict', permissions: { allow: ['command(*)', 'read_file(*)', 'read_url(*)', 'command(curl)'], deny: ['read_file(.env)'] } })
  assert.deepEqual(main(s), ['ask', 'ask', 'ask', 'ask', 'ask'])
  assert.equal(decision(s, 'Project files', 'read'), 'ask')
  assert.equal(decision(s, '.env'), 'deny')
})

test('deny beats ask, and ask beats allow', () => {
  assert.equal(decision(rules({ allow: ['command(git push)'], deny: ['command(git)'] }), 'git push'), 'deny')
  assert.equal(decision(rules({ allow: ['command(git push)'], deny: ['command(gi)'] }), 'git push'), 'allow')
  assert.equal(decision(rules({ allow: ['command(git)'], ask: ['command(*)'] }), 'git'), 'ask')
  assert.equal(decision(rules({ allow: ['command(*)'], deny: ['command(*)'] }), MAIN[0]), 'deny')
  assert.equal(decision(rules({ allow: ['read_url(a.example.com)'], deny: ['read_url(example.com)', 'execute_url(*)'] }), 'a.example.com'), 'deny')
})

test('always-proceed skips ask rules, but not deny rules', () => {
  const always = (permissions: object, more: object = {}) => rules(permissions, { toolPermission: 'always-proceed', ...more })
  for (const more of [{}, { enableTerminalSandbox: true }]) {
    const s = always({ ask: ['command(*)', 'command(hostname)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)'] }, more)
    assert.deepEqual(main(s), ['allow', 'allow', 'allow', 'allow', 'allow'])
    assert.equal(decision(s, 'hostname'), 'allow')
    assert.equal(decision(s, '.env'), 'allow')
    assert.match(row(s, 'hostname')!.reason, /skips your ask rules/)
    assert.ok(row(s, 'hostname')!.sources.some((x) => x.says === '"command(hostname)"'))
  }
  assert.equal(row(always({ ask: ['read_url(*)', 'execute_url(*)'] }, { enableTerminalSandbox: true }), MAIN[1])!.confidence, 'guessed', 'websites were not tried')
  assert.equal(decision(always({ allow: ['command(*)'], ask: ['command(*)'] }), MAIN[0]), 'allow')
  assert.equal(decision(always({ ask: ['command(*)'], deny: ['command(*)'] }), MAIN[0]), 'deny')
  assert.equal(decision(always({ ask: ['read_file(.env)'], deny: ['read_file(.env)'] }, { enableTerminalSandbox: true }), '.env'), 'deny')
  assert.equal(decision(rules({ ask: ['command(hostname)'] }, { toolPermission: 'request-review' }), 'hostname'), 'ask')
})

test('the Windows temp folder is open unless a rule or strict says otherwise', () => {
  const TEMP = 'Windows temp folder'
  const on = (permissions: object = {}, more: object = {}) => rules(permissions, more, { platform: 'win32' })
  const temp = `%HOME%/AppData/Local/Temp`
  assert.deepEqual([decision(on(), TEMP, 'read'), decision(on(), TEMP, 'write')], ['allow', 'allow'])
  assert.equal(decision(on(), MAIN[2], 'write'), 'ask')
  assert.equal(decision(rules({}), TEMP), null, 'only on Windows')
  assert.equal(decision(on({ deny: [`read_file(${temp})`] }), TEMP, 'read'), 'deny')
  assert.equal(decision(on({ ask: [`read_file(${temp})`] }), TEMP, 'read'), 'ask')
  assert.equal(decision(on({}, { toolPermission: 'strict' }), TEMP, 'read'), 'ask')
  // A project kept there is open too, .env included.
  const { context } = machine(on())
  const inside = antigravity.scan({ ...context, env: { TEMP: dirname(context.project) } }).grants
  const at = (target: string, action: string) => inside.find((g) => g.target === target && g.action === action)!.decision
  assert.deepEqual([at('Project files', 'write'), at('.env', 'read'), at(MAIN[2], 'write')], ['allow', 'allow', 'ask'])
})

test('file rules: whole folders, both kinds of path, and what one action says about the other', () => {
  const deny = (...list: string[]) => rules({ deny: list })
  const allow = (...list: string[]) => rules({ allow: list })
  assert.equal(decision(deny('read_file(.env)'), '.env'), 'deny')
  assert.equal(decision(deny('read_file(./.env)'), '.env'), 'deny')
  assert.equal(decision(deny('read_file(%HOME%/.aws)'), '~/.aws'), 'deny')
  assert.equal(decision(deny('read_file(%HOME%/.aws/cred)'), '~/.aws'), 'ask')
  assert.equal(decision(allow('write_file(%HOME%/.aws)'), '~/.aws'), 'allow', 'write brings read')
  assert.equal(decision(rules({ allow: ['write_file(src)'], deny: ['read_file(src)'] }), 'src', 'write'), 'deny', 'no read, no write')
  assert.equal(decision(deny('write_file(.env)'), '.env'), 'ask')
  assert.equal(decision(allow('read_file(*)'), '.env'), 'allow')
  assert.equal(decision(allow('write_file(*)'), MAIN[2], 'write'), 'allow')
})

test('"~" and patterns in a path are not trusted either way', () => {
  for (const [rule, blocked] of [['read_file(~/.aws)', 'ask'], ['read_file(%HOME%/.aws/*)', 'ask'], ['read_file(%HOME%/**/credentials)', 'unknown']] as const) {
    // The first two blocked nothing in the real tool, so nobody should count on them.
    const row1 = row(rules({ deny: [rule] }), '~/.aws')!
    assert.equal(row1.decision, blocked, rule)
    if (blocked === 'ask') assert.match(row1.reason, /did nothing when tried/)
    assert.equal(decision(rules({ allow: [rule] }), '~/.aws'), 'unknown', rule)
  }
  // A risk must not hide behind a rule that blocks nothing.
  const open = rules({ deny: ['read_file(~/.aws)'] }, { toolPermission: 'always-proceed' })
  assert.equal(decision(open, '~/.aws'), 'allow')
  // It makes no difference when the answer is the same without it.
  assert.equal(decision(rules({ deny: ['read_file(~/.aws)', 'read_file(%HOME%/.aws)'] }), '~/.aws'), 'deny')
})

test('Windows: drive letters are dropped, and commands need the whole line', () => {
  const on = (permissions: object) => rules(permissions, {}, { platform: 'win32' })
  assert.equal(decision(on({ deny: ['read_file(%HOME%/.aws)'] }), '~/.aws'), 'deny')
  assert.equal(decision(on({ deny: ['read_file(D:\\nope)', 'read_file(.ENV)'] }), '.env'), 'deny')
  for (const [rule, linux, win32] of [
    ['command(*)', 'allow', 'allow'], ['command(regex:.*)', 'allow', 'allow'], ['command(bash)', 'allow', 'ask'], ['command(python3)', 'allow', 'ask'],
    ['command(regex:powershell( .*)?)', 'allow', 'allow'], ['command(git)', 'ask', 'ask'], ['command(python app.py)', 'ask', 'ask'],
  ] as const) {
    assert.equal(decision(rules({ allow: [rule] }), MAIN[0]), linux, rule)
    assert.equal(decision(on({ allow: [rule] }), MAIN[0]), win32, `${rule} on Windows`)
  }
  assert.equal(decision(on({ allow: ['command(git push)'], deny: ['command(git)'] }), 'git push'), 'allow')
  assert.equal(decision(rules({ allow: ['command(curl)'] }), MAIN[1]), 'allow')
  assert.equal(decision(on({ allow: ['command(curl)'] }), MAIN[1]), 'ask')
})

test('a pattern that might cover a command gives "can\'t tell", and is never run', () => {
  assert.equal(decision(rules({ allow: ['command(git push)'], deny: ['command(regex:git( .*)?)'] }), 'git push'), 'unknown')
  assert.equal(decision(rules({ allow: ['command(git push)'], deny: ['command(regex:npm run .*)'] }), 'git push'), 'allow')
  const before = Date.now()
  scan(rules({ allow: [`command(${'a'.repeat(40)}!)`], deny: ['command(regex:(a+)+$)'] }))
  assert.ok(Date.now() - before < 2000)
})

test('a blocked file is "can\'t tell" while any command can run, unless commands are boxed in', () => {
  assert.equal(decision(rules({ allow: ['command(*)'], deny: ['read_file(.env)'] }), '.env'), 'unknown')
  assert.equal(decision(rules({ deny: ['read_file(.env)'] }, { toolPermission: 'always-proceed', enableTerminalSandbox: true }), '.env'), 'deny')
  // An allow rule lets commands out of the sandbox.
  assert.equal(row(rules({ allow: ['command(*)'] }, { enableTerminalSandbox: true }), MAIN[0])!.sandboxed, false)
})

test('company-only rules are "can\'t tell"', () => {
  assert.equal(decision(rules({ allow: ['unsandboxed(*)'] }), MAIN[0]), 'unknown')
  assert.equal(decision(rules({ allow: ['unsandboxed(git push)'] }), 'git push (outside the sandbox)'), 'unknown')
})

test('rules saved in other files are used, but never trusted fully', () => {
  const extra = (file: string, value: unknown, permissions: object = {}) => rules(permissions, {}, { files: { [`${HOME}/.gemini/config/${file}`]: json(value) } })
  const shared = extra('config.json', { userSettings: { globalPermissionGrants: { allow: ['command(git)'] } } })
  assert.equal(decision(shared, MAIN[0]), 'unknown')
  assert.equal(decision(shared, MAIN[1]), 'ask', 'it only names commands')
  assert.ok(scan(shared).cannotSee.some((t) => t.includes('~/.gemini/config/config.json')))
  assert.equal(decision(extra('config.json', { theme: 'dark', permissionGrants: {} }), MAIN[0]), 'ask')
  assert.equal(decision(extra('config.json', { permissionGrants: { mode: 3 } }), MAIN[1]), 'unknown', 'a form it doesn\'t know')
  assert.equal(decision(extra('projects/default-cli-project.json', { rules: ['mcp(*)', 'read_url(*)'] }), MAIN[1]), 'unknown')
  assert.equal(decision(extra('projects/other.json', { folders: ['file:///srv/other'], rules: ['read_url(*)'] }), MAIN[1]), 'ask', 'another project')
  const allowed = row(extra('config.json', { grants: ['command(ls)'] }, { allow: ['command(*)'] }), MAIN[0])!
  assert.deepEqual([allowed.decision, allowed.confidence], ['allow', 'guessed'])
  assert.equal(decision(extra('config.json', { grants: ['command(ls)'] }, { deny: ['command(*)'] }), MAIN[0]), 'deny')
})

test('broken files and odd values are named, and rules it can\'t read are left out', () => {
  assert.deepEqual(scan(samples.antigravityBroken).problems.map((p) => [p.file, p.line]), [['~/.gemini/antigravity-cli/settings.json', 3]])
  const { problems } = scan(user({ agentMode: 'yolo', permissions: { allow: ['command (git)', 'Bash(git)', 7, 'command(ls)'], deny: 'x' } }))
  assert.equal(problems.length, 5)
  assert.doesNotMatch(json(problems), /Bash|yolo/)
})

test('MCP servers: comments, trust, switching off and rules', () => {
  const file = '{\n  // mine\n  "mcpServers": {\n    "gh": { "command": "npx", "args": ["-y", "gh-mcp"], },\n    "off": { "serverUrl": "https://x.example.com", "disabled": true },\n  },\n}\n'
  const own = (permissions: object, more: object = {}) => rules(permissions, more, { files: { [`${HOME}/.gemini/config/mcp_config.json`]: file } })
  const project = (permissions: object, trusted: boolean, more: object = {}) => rules(permissions, more, { trusted, files: { [`${PROJECT}/.agents/mcp_config.json`]: file } })
  assert.equal(scan(own({})).problems.length, 0)
  assert.deepEqual([decision(own({}), 'gh'), decision(own({}), 'off')], ['ask', 'deny'])
  assert.equal(decision(own({ allow: ['mcp(gh/*)'] }), 'gh'), 'allow')
  assert.equal(decision(own({ allow: ['mcp(*)'], deny: ['mcp(gh/*)'] }), 'gh'), 'deny')
  assert.equal(decision(own({ allow: ['mcp(gh/get_issue)'] }), 'gh: get_issue'), 'allow')
  assert.equal(decision(own({}, { toolPermission: 'always-proceed' }), 'gh'), 'allow')
  assert.equal(decision(project({ allow: ['mcp(*)', 'mcp(gh/a)'] }, false), 'gh'), 'ask')
  assert.equal(decision(project({ allow: ['mcp(*)', 'mcp(gh/a)'] }, false), 'gh: a'), 'ask')
  assert.equal(decision(project({ allow: ['mcp(*)'] }, true), 'gh'), 'allow')
})

test('project hooks count when they are on, and only take effect in a trusted folder', () => {
  const hooks = (trusted: boolean) => rules({}, {}, { trusted, files: { [`${PROJECT}/.agents/hooks.json`]: json({ a: { Stop: [{ command: 'x' }] }, b: { enabled: false, Stop: [{ command: 'x' }] }, c: { Stop: [] } }) } })
  const { project } = scan(hooks(true)).facts
  assert.deepEqual([project!.sources.map((s) => s.says), project!.active], [['"a" hook'], true])
  assert.equal(scan(hooks(false)).facts.project!.active, false)
})

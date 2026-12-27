import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claude } from '../src/adapters/claude.ts'
import { grantProblems } from '../src/model.ts'
import { lines } from './compare.ts'
import { expected } from './expected.ts'
import { machine, samples, HOME, PROJECT, CLAUDE_SYSTEM, type Sample } from './samples.ts'

const json = (v: unknown) => JSON.stringify(v, null, 2)
const scan = (sample: Sample) => claude.scan(machine({ platform: 'linux', ...sample }).context)
const user = (settings: unknown, more: Partial<Sample> = {}): Sample => ({ ...more, files: { [`${PROJECT}/.git/HEAD`]: '', [`${HOME}/.claude/settings.json`]: json(settings), ...more.files } })
const decision = (sample: Sample, target: string, action?: string) => {
  const g = scan(sample).grants.find((x) => x.target === target && (!action || x.action === action))
  return g ? g.decision : null
}

for (const name of ['claudeSafe', 'claudeRisky', 'claudeMerged', 'claudeBroken', 'empty'] as const) {
  test(`${name}: exact grants, files and lines`, () => {
    for (const platform of ['linux', 'win32'] as const) {
      const { grants } = claude.scan(machine({ ...samples[name], platform }).context)
      assert.deepEqual(lines(grants), lines(expected[name]), platform)
      for (const g of grants) assert.deepEqual(grantProblems(g), [], g.id)
    }
  })
}

test('broken files are named by file and line only', () => {
  const { problems } = scan(samples.claudeBroken)
  assert.deepEqual(problems.map((p) => [p.file, p.line]), [['.claude/settings.json', 4], ['.mcp.json', 2]])
})

test('deny beats allow and ask at every level, and a narrower rule does not win', () => {
  const both = (allow: string, deny: string) => user({ permissions: { defaultMode: 'default', allow: [allow], deny: [deny] } })
  assert.equal(decision(both('Bash(git push origin main)', 'Bash(git push *)'), 'git push origin main'), 'deny')
  assert.equal(decision(both('Bash(git push *)', 'Bash(git *)'), 'git push *'), 'deny')
  assert.equal(decision(both('Bash(git push *)', 'Bash'), 'git push *'), 'deny')
  assert.equal(decision(both('Bash(git push *)', 'Bash(npm *)'), 'git push *'), 'allow')
  assert.equal(decision(both('Read(~/.ssh/**)', 'Read(~/.ssh/id_ed25519)'), '~/.ssh'), 'deny')
  assert.equal(decision(both('WebFetch', 'WebFetch'), 'Any website'), 'deny')
  assert.equal(decision(both('WebFetch(domain:a.example.com)', 'WebFetch(domain:*.example.com)'), 'a.example.com'), 'deny')
  assert.equal(decision(both('Bash(*)', '*'), 'Any shell command'), 'deny')
  const managed = user({ permissions: { allow: ['Bash(*)'] } }, { files: { [`${CLAUDE_SYSTEM}/managed-settings.d/10-a.json`]: json({ permissions: { deny: ['Bash'] } }) } })
  assert.equal(decision(managed, 'Any shell command'), 'deny')
})

test('starting modes', () => {
  const mode = (defaultMode: string | undefined, extra: object = {}) => user({ permissions: { defaultMode, ...extra } })
  const get = (s: Sample) => ['Any shell command', 'Any website', 'Files outside the project'].map((t) => decision(s, t)).concat(decision(s, 'Project files', 'write'))
  assert.deepEqual(get(mode('bypassPermissions')), ['allow', 'allow', 'allow', 'allow'])
  assert.deepEqual(get(mode('bypassPermissions', { disableBypassPermissionsMode: 'disable' })), ['ask', 'ask', 'ask', 'ask'])
  assert.deepEqual(get(mode('manual')), ['ask', 'ask', 'ask', 'ask'])
  assert.deepEqual(get(mode('auto')), ['unknown', 'unknown', 'unknown', 'allow'])
  assert.deepEqual(get(mode('dontAsk')), ['deny', 'deny', 'deny', 'deny'])
  assert.deepEqual(get(mode(undefined)), ['unknown', 'unknown', 'unknown', 'unknown'])
  assert.deepEqual(get(mode(undefined, { disableAutoMode: 'disable' })), ['ask', 'ask', 'ask', 'ask'])
  // An ask rule still asks in bypass mode.
  assert.equal(decision(mode('bypassPermissions', { ask: ['Bash(rm *)'] }), 'rm *'), 'ask')
  // Auto mode sets broad rules aside.
  assert.equal(decision(mode('auto', { allow: ['Bash(*)'] }), 'Any shell command'), 'unknown')
  assert.equal(decision(mode(undefined, { allow: ['Bash(*)'] }), 'Any shell command'), 'allow')
})

test('a project cannot turn on bypass or auto mode', () => {
  for (const file of ['settings.json', 'settings.local.json']) {
    for (const value of ['bypassPermissions', 'auto']) {
      const s = user({ permissions: { defaultMode: 'default' } }, { files: { [`${PROJECT}/.claude/${file}`]: json({ permissions: { defaultMode: value } }) } })
      assert.equal(decision(s, 'Any shell command'), 'ask')
    }
  }
})

test('a project that is not trusted grants nothing, but its deny rules count', () => {
  const s = user({ permissions: { defaultMode: 'default' } }, { trusted: false, files: { [`${PROJECT}/.claude/settings.json`]: json({ permissions: { allow: ['Bash(*)', 'WebFetch'], deny: ['Read(.env)'] } }) } })
  assert.equal(decision(s, 'Any shell command'), 'ask')
  assert.equal(decision(s, 'Any website'), 'ask')
  assert.equal(decision(s, '.env'), 'deny')
  assert.equal(scan(s).facts.project!.active, false)
})

test('file rules follow their anchors', () => {
  const deny = (...rules: string[]) => user({ permissions: { defaultMode: 'default', deny: rules } })
  assert.equal(decision(deny('Read(./.env)'), '.env'), 'deny')
  assert.equal(decision(deny('Read(**/.env)'), '.env'), 'deny')
  assert.equal(decision(deny('Read(//**/.env)'), '.env'), 'deny')
  // In your own settings, "/" means ~/.claude, not the project.
  assert.equal(decision(deny('Read(/.env)'), '.env'), 'allow')
  assert.equal(decision(deny('Read(*.env)', 'Read(!.env)'), '.env'), 'allow')
  assert.equal(decision(deny('Read(./secrets/**)'), './secrets/**'), 'deny')
  // A Read deny also stops edits.
  assert.equal(decision(deny('Read(./secrets/**)', 'Edit(src/**)'), 'src/**'), 'deny')
  // Write(path) does nothing in Claude Code, so it is reported instead of trusted.
  const ignored = scan(deny('Write(~/notes/**)'))
  assert.equal(ignored.problems.length, 1)
  assert.match(ignored.problems[0]!.why, /ignores/)
})

test('Edit(*) stays in the project but Edit does not', () => {
  const allow = (rule: string) => user({ permissions: { defaultMode: 'default', allow: [rule] } })
  assert.equal(decision(allow('Edit(*)'), 'Files outside the project', 'write'), 'ask')
  assert.equal(decision(allow('Edit(*)'), 'Project files', 'write'), 'allow')
  assert.equal(decision(allow('Edit'), 'Files outside the project', 'write'), 'allow')
})

test('a blocked file is "can\'t tell" while any command can run', () => {
  const s = user({ permissions: { defaultMode: 'default', allow: ['Bash(*)'], deny: ['Read(.env)'] } })
  assert.equal(decision(s, '.env'), 'unknown')
})

test('shells and interpreters count as any command, ordinary programs do not', () => {
  const allow = (rule: string) => decision(user({ permissions: { defaultMode: 'default', allow: [rule] } }), 'Any shell command')
  for (const rule of ['Bash', 'Bash(*)', 'Bash(:*)', 'Bash(bash *)', 'Bash(python3:*)', 'Bash(bash -c *)', 'PowerShell(*)']) assert.equal(allow(rule), 'allow', rule)
  for (const rule of ['Bash(npm test)', 'Bash(git *)', 'Bash(python script.py)']) assert.equal(allow(rule), 'ask', rule)
})

test('extra folders are readable, and their secrets with them', () => {
  const s = user({ permissions: { defaultMode: 'acceptEdits', additionalDirectories: ['~/other', '~/.aws'] } })
  assert.equal(decision(s, '~/other', 'read'), 'allow')
  assert.equal(decision(s, '~/other', 'write'), 'allow')
  assert.equal(decision(s, '~/.aws'), 'allow')
})

test('the sandbox narrows what commands can do', () => {
  const s = (sandbox: object, platform: NodeJS.Platform = 'linux') => scan(user({ permissions: { defaultMode: 'default' }, sandbox }, { platform })).grants.find((g) => g.target === 'Any shell command')!
  assert.deepEqual([s({ enabled: true, autoAllowBashIfSandboxed: true }).decision, s({ enabled: true, autoAllowBashIfSandboxed: true }).sandboxed], ['allow', true])
  assert.equal(s({ enabled: true }).decision, 'ask')
  assert.equal(s({ enabled: true, autoAllowBashIfSandboxed: true }, 'win32').decision, 'ask')
})

test('MCP servers: approval, switching off, blocking and rules', () => {
  const mcp = json({ mcpServers: { gh: { command: 'npx', args: ['-y', 'gh-mcp'] } } })
  const s = (settings: object, more: Partial<Sample> = {}) => user({ permissions: { defaultMode: 'default', ...(settings as { permissions?: object }).permissions }, ...Object.fromEntries(Object.entries(settings).filter(([k]) => k !== 'permissions')) }, { ...more, files: { [`${PROJECT}/.mcp.json`]: mcp, ...more.files } })
  assert.equal(decision(s({}), 'gh'), 'ask')
  assert.equal(decision(s({ enableAllProjectMcpServers: true, permissions: { allow: ['mcp__gh'] } }), 'gh'), 'allow')
  assert.equal(decision(s({ enabledMcpjsonServers: ['gh'], permissions: { allow: ['mcp__gh__*'] } }), 'gh'), 'allow')
  assert.equal(decision(s({ enabledMcpjsonServers: ['gh'], permissions: { allow: ['mcp__*'] } }), 'gh'), 'ask')
  assert.equal(decision(s({ enabledMcpjsonServers: ['gh'], permissions: { deny: ['mcp__*'], allow: ['mcp__gh'] } }), 'gh'), 'deny')
  assert.equal(decision(s({ disabledMcpjsonServers: ['gh'], enableAllProjectMcpServers: true }), 'gh'), 'deny')
  assert.equal(decision(s({ deniedMcpServers: [{ serverName: 'gh' }] }), 'gh'), 'deny')
  assert.equal(decision(s({ allowedMcpServers: [{ serverName: 'other' }] }), 'gh'), 'deny')
  assert.equal(decision(s({ enabledMcpjsonServers: ['gh'], permissions: { allow: ['mcp__gh__get_issue'] } }), 'gh: get_issue'), 'allow')
  assert.equal(decision(s({}, { files: { [`${CLAUDE_SYSTEM}/managed-mcp.json`]: json({ mcpServers: {} }) } }), 'gh'), 'deny')
  const own = user({ permissions: { defaultMode: 'default' } }, { claudeJson: { mcpServers: { mine: { url: 'https://x.example.com' } } }, claudeProject: { mcpServers: { here: { url: 'https://y.example.com' } }, disabledMcpServers: ['mine'] } })
  assert.equal(decision(own, 'mine'), 'deny')
  assert.equal(decision(own, 'here'), 'ask')
})

test('CLAUDE_CONFIG_DIR moves both files', () => {
  const m = machine({ platform: 'linux', files: { [`${HOME}/.claude/settings.json`]: json({ permissions: { defaultMode: 'bypassPermissions' } }), [`${HOME}/work/settings.json`]: json({ permissions: { defaultMode: 'default' } }), [`${HOME}/work/.claude.json`]: json({ mcpServers: { w: { url: 'https://w.example.com' } } }) } })
  m.context.env.CLAUDE_CONFIG_DIR = `${m.root}/${HOME}/work`
  const { grants } = claude.scan(m.context)
  assert.equal(grants.find((g) => g.target === 'Any shell command')!.decision, 'ask')
  assert.ok(grants.some((g) => g.target === 'w'))
})

// The pull request check, on made-up repositories with real git merges.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { check } from '../action/check.ts'
import { inRepo, note } from '../src/pull-request.ts'
import { makeTree } from './helpers.ts'
import { leaked, leakSamples } from './leaks.ts'
import { PROJECT } from './samples.ts'

const json = (v: unknown) => JSON.stringify(v, null, 2)
type Files = Record<string, string>
const claude = (permissions: object): Files => ({ '.claude/settings.json': json({ permissions }) })

/** A checkout like the one GitHub makes: the pull request merged into its target. */
function checkout(before: Files, after: Files, link?: [string, string]) {
  const root = makeTree({ 'temp/.keep': '', 'repo/README.md': 'x\n' })
  const repo = join(root, 'repo')
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const put = (files: Files) => {
    for (const name of readdirSync(repo)) if (name !== '.git' && name !== 'README.md') rmSync(join(repo, name), { recursive: true })
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, name)), { recursive: true })
      writeFileSync(join(repo, name), text)
    }
    git('add', '-A', '-f')
  }
  git('init', '-q', '-b', 'main')
  put(before)
  git('commit', '-q', '-m', 'before')
  git('checkout', '-q', '-b', 'pr')
  put(after)
  if (link) {
    mkdirSync(dirname(join(repo, link[0])), { recursive: true })
    symlinkSync(link[1], join(repo, link[0]))
    git('add', '-A', '-f')
  }
  git('commit', '-q', '--allow-empty', '-m', 'after')
  git('checkout', '-q', 'main')
  git('merge', '-q', '--no-ff', '-m', 'merge', 'pr')
  return { root, repo, git, temp: join(root, 'temp'), summary: join(root, 'summary.md') }
}
type Made = ReturnType<typeof checkout>
const envOf = (m: Made, more: Files = {}) => ({ GITHUB_WORKSPACE: m.repo, RUNNER_TEMP: m.temp, GITHUB_STEP_SUMMARY: m.summary, GITHUB_EVENT_NAME: 'pull_request', ...more })
function run(m: Made, more: Files = {}) {
  const lines: string[] = []
  const code = check(envOf(m, more), (l) => lines.push(l))
  assert.deepEqual(readdirSync(m.temp), ['.keep'], 'the temporary copies are removed')
  // GitHub doesn't wrap notes, so they are wrapped here.
  for (const l of lines) for (const part of l.replace(/^::.*?::/, '').split('%0A')) assert.ok(part.length <= 90 || !part.includes(' '), part)
  return { code, lines: lines.map((l) => l.replaceAll('%0A', ' ')), page: existsSync(m.summary) ? readFileSync(m.summary, 'utf8') : '' }
}
const compareSides = (before: Files, after: Files, more: Files = {}) => run(checkout(before, after), more)

test('each changed line, and what it opens', () => {
  const m = checkout({ ...claude({ allow: ['Bash(npm test)'], deny: ['Read(.env)'] }) }, { ...claude({ allow: ['Bash(npm test)', 'Bash(*)'] }), '.mcp.json': json({ mcpServers: { db: { command: 'npx', args: ['-y', 'db-mcp'] } } }) })
  const { code, lines, page } = run(m)
  assert.equal(code, 0)
  assert.match(page, /^## Claude Code can do more after this pull request\\\.\n/)
  assert.match(page, /`\.claude\/settings\.json`, line 5\n\n```diff\n\+ "Bash\(\*\)"\n```\n\nClaude Code can now do these \*\*without asking\*\*\. Before, it had to ask\.\n\n[\s\S]*- Run any shell command\n/)
  assert.match(page, /`\.claude\/settings\.json`, was line \d\n\n```diff\n- "Read\(\.env\)"\n```\n\nClaude Code can now do this \*\*without asking\*\*\. Before, it was blocked\.\n\n- Read \\\.env\n/)
  assert.match(page, /`\.mcp\.json`, line 3\n\n```diff\n\+ "db"\n```\n\nClaude Code can now do this, and asks first\. Before, it was not connected\.\n\n- Use the MCP server db\n/)
  assert.match(page, /### New risks[\s\S]*The db server can change without you noticing/)
  assert.match(page, /someone who trusts this repository/)
  assert.ok(page.indexOf('Run any shell command') < page.indexOf('Edit project files'), 'the riskiest comes first')
  // The made-up teammate's own files are never shown.
  assert.doesNotMatch(page + lines.join(), /~\/\.(claude|codex|gemini)|defaultMode|trust_level/)
  assert.ok(lines.some((l) => /^::warning file=\.claude\/settings\.json,line=5,title=TraceGuard::Claude Code can do more without asking: /.test(l)))
  assert.ok(lines.some((l) => /^::warning file=\.claude\/settings\.json,title=TraceGuard::.*The pull request removes "Read\(\.env\)"\.$/.test(l)))
  // The checked-out repository is left as it was.
  assert.equal(m.git('status', '--porcelain'), '')
})

test('the other two agents, a first settings file, and a hook', () => {
  const codex = compareSides({ '.codex/config.toml': 'approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n' }, { '.codex/config.toml': 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n' })
  assert.match(codex.page, /^## Codex can do more after this pull request/)
  assert.match(codex.page, /- sandbox_mode = "workspace-write"\n[\s\S]*\+ sandbox_mode = "danger-full-access"/)
  const agy = compareSides({}, { '.agents/mcp_config.json': json({ mcpServers: { x: { command: 'npx', args: ['-y', 'x-mcp'] } } }) })
  assert.match(agy.page, /Antigravity CLI can now do this, and asks first/)
  assert.match(compareSides({}, claude({ allow: ['Bash(*)'] })).page, /^## Claude Code can do more/)
  const hook = compareSides({}, { '.claude/settings.json': json({ hooks: { Stop: [{ hooks: [{ type: 'command', command: './x.sh' }] }] } }) })
  assert.match(hook.page, /^## 1 new risk in this pull request[\s\S]*"Stop" hook/)
  assert.equal(hook.lines.length, 1)
})

test('project files changing things is only said when nothing else shows it', () => {
  const only = compareSides({}, claude({ allow: ['Bash(*)'] }))
  assert.equal(only.lines.length, 1)
  assert.doesNotMatch(only.page, /New risks|came with the project/)
  const both = compareSides({}, { '.claude/settings.json': json({ permissions: { allow: ['Bash(*)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: './x.sh' }] }] } }) })
  assert.match(both.page, /### New risks[\s\S]*"Stop" hook/)
})

test('nothing changed, less access, and when the check fails', () => {
  const [tight, loose] = [claude({ deny: ['WebFetch'] }), claude({ allow: ['Bash(*)'] })]
  const same = compareSides(tight, { ...tight, 'src/a.js': 'x' }, { INPUT_FAIL: 'true' })
  assert.deepEqual([same.code, same.lines], [0, ['TraceGuard found no extra access in this pull request.']])
  assert.match(same.page, /^## Nothing changed/)
  const less = compareSides(claude({}), tight, { INPUT_FAIL: 'true' })
  assert.equal(less.code, 0)
  assert.match(less.page, /can do less after this pull request[\s\S]*### Less access[\s\S]*can no longer do/)
  assert.equal(compareSides(tight, loose, { INPUT_FAIL: 'true' }).code, 1)
  assert.equal(compareSides(tight, loose).code, 0)
  // Breaking a file must not be a way around the check.
  const broken = compareSides(tight, { '.claude/settings.json': '{ "permissions": ' }, { INPUT_FAIL: 'true' })
  assert.equal(broken.code, 1)
  assert.match(broken.page, /### Can't tell[\s\S]*### Could not read\n\n- `\.claude\/settings\.json`/)
})

test('a folder inside the repository, and settings that were not checked', () => {
  const nested: Files = { 'apps/web/.claude/settings.json': json({ permissions: { allow: ['Bash(*)'] } }), 'apps/web/.mcp.json': json({ mcpServers: { db: { url: 'https://db.example.com' } } }) }
  const m = checkout({ 'apps/web/a.js': 'x' }, { 'apps/web/a.js': 'x', ...nested })
  const top = run(m, { INPUT_FAIL: 'true' })
  assert.equal(top.code, 1)
  assert.match(top.page, /### Not checked[\s\S]*- `apps\/web\/\.claude\/settings\.json`\n- `apps\/web\/\.mcp\.json`/)
  rmSync(m.summary)
  const web = run(m, { INPUT_FOLDER: './apps/web/' })
  assert.match(web.page, /Checked for the folder `apps\/web`[\s\S]*`apps\/web\/\.claude\/settings\.json`, line 4/)
  assert.doesNotMatch(web.page, /Not checked/)
  assert.ok(web.lines.some((l) => l.startsWith('::warning file=apps/web/.claude/settings.json,line=4,')))
})

test('wrong setups say what to fix, and never pass', () => {
  const m = checkout({}, claude({ allow: ['Bash(*)'] }))
  for (const [more, said] of [
    [{ GITHUB_EVENT_NAME: 'push' }, /only works in a workflow that runs on pull_request/], [{ GITHUB_EVENT_NAME: 'pull_request_target' }, /only works/],
    [{ INPUT_FAIL: 'yes' }, /must be true or false/], [{ INPUT_FOLDER: '../x' }, /inside the repository/], [{ INPUT_FOLDER: '/etc' }, /inside the repository/], [{ INPUT_FOLDER: 'nope' }, /not in the repository/],
    [{ GITHUB_WORKSPACE: m.temp }, /Add actions\/checkout/],
  ] as [Files, RegExp][]) {
    const r = run(m, more)
    assert.equal(r.code, 1)
    assert.match(r.lines.join('\n'), said)
    assert.match(r.lines.join('\n'), /^::error title=TraceGuard::.*Nothing was checked\.$/)
  }
  // Only the last commit, as actions/checkout does by default, or the branch on its own.
  m.git('checkout', '-q', 'pr')
  assert.match(run(m).lines.join(), /fetch-depth: 2/)
})

test('hostile names stay text, in the page and in the notes', () => {
  const evil = ['</details><h1>hi', '[a](https://x.example)', '@someone #1', '`` ``` b', '%0A::error::hi', '\n::error::two\n## Big']
  const { page, lines } = compareSides({}, { '.mcp.json': json({ mcpServers: Object.fromEntries(evil.map((name) => [name, { command: 'x' }])) }), ...claude({ allow: ['Bash(echo ``` x)'] }) })
  assert.doesNotMatch(page, /hidden\)/)
  // Outside code, every special character is escaped.
  const prose = page.replace(/^(`{3,})[a-z]*\n[\s\S]*?\n\1$/gm, '').replace(/<sub>[\s\S]*<\/sub>/, '')
  assert.doesNotMatch(prose, /(?<!\\)[<[@#](?!#)(?=h1|a\]|someone|1|\/details)/)
  assert.doesNotMatch(page, /^## Big/m)
  assert.match(page, /^````+diff\n\+ "`` ``` b"\n````+$/m)
  for (const line of lines) assert.match(line, /^::(warning|notice) [^\n]*$/)
  assert.ok(lines.some((l) => l.includes('%250A::error')))
  assert.equal(note('warning', 'a\nb', 'x,y:z.json', 2), '::warning file=x%2Cy%3Az.json,line=2,title=TraceGuard::a%0Ab')
  assert.deepEqual(['a.json', '~/repo/b.json', '~/.claude/settings.json', '/etc/x', 'C:/x', 'a/(hidden)/b'].map((f) => inRepo(f, { root: '~/repo', folder: 'apps' })), ['apps/a.json', 'b.json', null, null, null, null])
})

test('at most ten notes, and the last one says that there are more', () => {
  const { lines } = compareSides({}, { '.mcp.json': json({ mcpServers: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`s${i}`, { command: 'npx', args: ['-y', `s${i}-mcp`] }])) }) })
  assert.equal(lines.length, 10)
  assert.match(lines.at(-1)!, /There are \d+ more/)
})

test('no secret in the page or the notes', () => {
  for (const { name, sample, secrets } of leakSamples('C:/nope/marker')) {
    const files = Object.fromEntries(Object.entries(sample.files).filter(([f]) => f.startsWith(`${PROJECT}/`) && !f.includes('/.git/')).map(([f, text]) => [f.slice(PROJECT.length + 1), text]))
    // Settings from the home folder go into the repository, so their secrets are tried too.
    for (const [f, text] of Object.entries(sample.files)) if (/^home\/\.(claude|codex)\//.test(f) && !f.includes('auth.json')) files[f.slice('home/'.length)] ??= text
    for (const r of [compareSides({}, files), compareSides(files, {})]) assert.deepEqual(leaked(r.page + r.lines.join('\n'), secrets), [], name)
  }
})

test('a link to a file outside the repository is not followed', { skip: process.platform === 'win32' }, () => {
  const outside = makeTree({ 'settings.json': json({ permissions: { allow: ['Bash(outside-word)'] } }) })
  const { page } = run(checkout({}, {}, ['.claude/settings.json', join(outside, 'settings.json')]))
  assert.doesNotMatch(page, /outside-word/)
  assert.match(page, /Could not read/)
})

test('the start script works as GitHub runs it', () => {
  const m = checkout({}, claude({ allow: ['Bash(*)'] }))
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const main = /^ {2}main: (.+)$/m.exec(readFileSync(join(root, 'action.yml'), 'utf8'))![1]!.trim()
  const start = (more: Files) => spawnSync(process.execPath, [join(root, main)], { cwd: m.repo, encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...envOf(m, more) } })
  const r = start({ INPUT_FAIL: 'true' })
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stdout, /^::warning file=\.claude\/settings\.json,line=4/)
  assert.match(readFileSync(m.summary, 'utf8'), /can do more/)
  // A crash fails the check without quoting anything.
  const crash = start({ RUNNER_TEMP: join(m.root, 'hunter2') })
  assert.equal(crash.status, 1)
  assert.match(crash.stdout, /could not finish the check/)
  assert.doesNotMatch(crash.stdout + crash.stderr, /hunter2/)
})

test('a pull request that only adds a block passes, even while any command is allowed', () => {
  const [open, blocked] = [claude({ allow: ['Bash(*)'] }), claude({ allow: ['Bash(*)'], deny: ['Read(~/.ssh/**)'] })]
  const { code, lines, page } = compareSides(open, blocked, { INPUT_FAIL: 'true' })
  assert.deepEqual([code, lines], [0, ['TraceGuard found no extra access in this pull request.']])
  assert.match(page, /This gives Claude Code no extra access, but TraceGuard can't tell if Claude Code can still do this\./)
  // Taking the block out might give more, so it still needs a look.
  assert.equal(compareSides(blocked, open, { INPUT_FAIL: 'true' }).code, 1)
})

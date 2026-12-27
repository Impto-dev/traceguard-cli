import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { test } from 'node:test'
import { parseJson, parseToml, Raw } from '../src/parse.ts'
import { clean, HIDDEN, isReference, looksSecret, safeCommand, safeRule, safeText, safeUrl, secretType } from '../src/safe.ts'

test('hides rules and commands that look like they hold a secret', () => {
  for (const raw of [
    'Bash(curl -H "Authorization: Bearer abc123" *)',
    'Bash(curl -H "X-Thing: abc" *)',
    'Bash(API_KEY=hunter2 npm run deploy)',
    'Bash(NODE_ENV=test npm test)',
    'Bash(deploy --password hunter2)',
    'Bash(deploy --api-key=hunter2)',
    'Bash(login --token abc)',
    'Bash(mysql -u root -phunter2 *)',
    'Bash(curl -u admin:hunter2 *)',
    'Bash(redis-cli -a hunter2)',
    'Bash(git clone https://bob:hunter2@example.com/x)',
    'Bash(curl https://example.com/?q=hunter2)',
    'Bash(gh auth login ghp_abcdefghij0123456789)',
    'Bash(echo sk-ant-abcdefgh12345678)',
    'Bash(echo AKIAIOSFODNN7EXAMPLE)',
    'Bash(echo 9f86d081884c7d659a2feaa0c55ad015)',
    'Bash(echo 123e4567-e89b-12d3-a456-426614174000)',
    'Bash(echo Zq8vR2mXk4Lw9TbN)',
    'Bash($env:TOKEN = "x")',
    'WebFetch(domain:example.com?token=abc)',
    // An invisible character must not break up a token to sneak it through.
    'Bash(echo ghp_abcd\u200befghij0123456789)',
  ]) {
    const rule = safeRule(raw)!
    assert.equal(rule.hidden, true, raw)
    assert.match(rule.text, /^[\w$]+\(hidden: looks like a secret\)$/)
    assert.equal(rule.spec, HIDDEN)
  }
})

test('leaves ordinary rules readable', () => {
  for (const raw of [
    'Bash(*)', 'Bash(git status)', 'Bash(git push *)', 'Bash(npm run test:*)', 'Bash(gh auth status)',
    'Bash(git commit --author *)', 'Bash(git log --format=%H)', 'Read(~/.aws/**)', 'Read(./secrets/**)', 'Read(./.env)',
    'WebFetch(domain:docs.example.com)', 'mcp__github__get_issue', 'Edit(//c/Users/alice/projects/my-app/**)', 'Bash(login --token *)',
  ]) {
    assert.equal(safeRule(raw)!.text, raw)
  }
  assert.equal(safeRule('not a rule at all'), null)
})

test('URLs keep only the scheme and host', () => {
  assert.deepEqual(safeUrl('https://bob:hunter2@mcp.example.com/a/b?key=zzz#frag'), { host: 'https://mcp.example.com', secret: 'password' })
  assert.deepEqual(safeUrl('https://mcp.example.com/s/anything-at-all/mcp'), { host: 'https://mcp.example.com', secret: null })
  assert.deepEqual(safeUrl('https://mcp.example.com/?api_key=abcd'), { host: 'https://mcp.example.com', secret: 'API key' })
  assert.deepEqual(safeUrl('https://mcp.example.com/?api_key=${KEY}'), { host: 'https://mcp.example.com', secret: null })
  assert.equal(safeUrl('https://ghp_abcdefghij0123456789.example.com/').host, 'https://(hidden)')
  assert.doesNotMatch(safeUrl('hunter2 not a url').host, /hunter2/)
})

test('arguments keep only the package and flag names', () => {
  const run = (line: string) => {
    const [command, ...args] = line.split(' ')
    return safeCommand(command!, args)
  }
  assert.deepEqual(run('npx -y @acme/server@1.2.3 --api-key hunter2 --region eu'), {
    program: 'npx', pkg: '@acme/server@1.2.3', pinned: true, flags: ['-y', '--api-key', '--region'], secret: 'API key',
  })
  assert.deepEqual(run('npx --unknown hunter2 pkg'), { program: 'npx', pkg: null, pinned: null, flags: ['--unknown'], secret: null })
  assert.deepEqual(run('/usr/local/bin/tool -phunter2 plainword'), { program: 'tool', pkg: null, pinned: null, flags: ['-p'], secret: null })
  assert.equal(run('docker run -i --rm -e TOKEN=hunter2 acme/server').secret, 'token')
  for (const [line, pkg, pinned] of [
    ['npx -y pkg', 'pkg', false], ['npx -y pkg@latest', 'pkg@latest', false], ['npx -y pkg@^1.0.0', 'pkg@^1.0.0', false],
    ['cmd /c npx -y pkg@2.0.1', 'pkg@2.0.1', true], ['uvx mcp-thing', 'mcp-thing', false], ['uvx --from thing==1.2.0 run', 'thing==1.2.0', true],
    ['pnpm dlx pkg', 'pkg', false], ['docker run -i --rm -e TOKEN acme/server', 'acme/server', false],
    ['docker run --rm acme/server:1.4', 'acme/server:1.4', true], ['node server.js', null, null],
  ] as const) {
    const got = run(line)
    assert.deepEqual([got.pkg, got.pinned], [pkg, pinned], line)
  }
})

test('written-out secrets are told apart from references and placeholders', () => {
  assert.equal(secretType('GITHUB_TOKEN', 'hunter2'), 'token')
  assert.equal(secretType('DB_PASSWORD', 'hunter2'), 'password')
  assert.equal(secretType('OPENAI_API_KEY', 'abc'), 'API key')
  assert.equal(secretType('DATABASE_URL', 'postgres://bob:hunter2@db/x'), 'connection string')
  assert.equal(secretType('PLAIN', 'ghp_abcdefghij0123456789'), 'token')
  assert.equal(secretType('TOKEN', '${TOKEN:-hunter2}'), 'token')
  for (const value of ['${TOKEN}', '$TOKEN', 'Bearer ${TOKEN}', '', 'your-token-here', '<token>', 'true']) {
    assert.equal(secretType('TOKEN', value), null, value)
  }
  assert.equal(secretType('LOG_LEVEL', 'debug'), null)
  assert.equal(isReference('Bearer ${A}'), true)
})

test('paths, pipe names and plain IDs under ordinary names are not secrets', () => {
  const id = '1f0c2f5e-7a2b-4c57-9d0e-3b1a7c5d9e42'
  const hash = '9f86d081884c7d659a2feaa0c55ad015'
  for (const value of [
    `C:\\Users\\alice\\AppData\\Local\\Temp\\agent\\${id}`, `/tmp/agent/${id}/sock`, `/var/run/${hash}.sock`, `~/cache/${hash}`,
    `\\\\.\\pipe\\agent-${id}`, `\\\\.\\pipe\\${hash}`, `./build/${hash}`, `file:///tmp/${id}`, id, id.toUpperCase(), `{${id}}`, hash, `agent-${id}`, `sha256:${hash}${hash}`,
    '/opt/sk-learn-examples/data',
  ]) {
    for (const name of ['NATIVE_PIPE_DIRECTORY', 'WORK_DIR', 'SESSION_FOLDER', 'INSTANCE_ID', 'BUILD_HASH', 'X-Request-Id', '']) assert.equal(secretType(name, value), null, `${name} ${value}`)
    // Under a name that says so, anything counts.
    for (const name of ['TOKEN', 'GITHUB_TOKEN', 'API_KEY', 'CLIENT_SECRET', 'Authorization', 'DB_PASSWORD']) assert.ok(secretType(name, value), `${name} ${value}`)
    // It stays hidden wherever text is shown.
    if (/[0-9a-f]{32}|-[0-9a-f]{12}/i.test(value)) assert.equal(safeText(value), HIDDEN)
  }
  // Real token shapes count under any name, inside a path or an address too.
  for (const value of ['ghp_abcdefghij0123456789', 'sk-ant-abcdefgh12345678', 'AKIAIOSFODNN7EXAMPLE', 'xoxb-123456-abcdef', 'eyJhbGciOi.eyJzdWIiOi', 'Bearer abc123', '-----BEGIN PRIVATE KEY-----', '/srv/ghp_abcdefghij0123456789/x', 'https://bob:hunter2@example.com']) {
    assert.ok(secretType('WORK_DIR', value), value)
  }
  assert.equal(safeUrl(`https://mcp.example.com/${id}/mcp`).secret, null)
  assert.equal(safeUrl(`https://mcp.example.com/?token=${id}`).secret, 'token')
})

test('strips control, bidirectional and invisible characters', () => {
  assert.equal(clean('a\u001b[31mb\u0007\u202ec\u200bd\r\ne\u{e0041}'), 'a[31mbcde')
  assert.equal(safeText('/home/x/\u001b]0;owned'), '/home/x/]0;owned')
  assert.equal(clean('x'.repeat(900)).length, 300)
  assert.equal(looksSecret('C:/Users/alice/Documents/00 - Projects/16 - TraceGuard'), false)
})

test('a parser failure reports only a line', () => {
  assert.deepEqual(parseJson('{\n  "a": 1,\n  "token": hunter2\n}'), { ok: false, line: 3 })
  assert.deepEqual(parseJson('{"a": 1,}').ok, false)
  assert.deepEqual(parseToml('a = 1\nb = hunter2\n'), { ok: false, line: 2 })
})

test('a raw value never prints itself', () => {
  const raw = new Raw('hunter2', 1)
  for (const text of [String(raw), JSON.stringify({ raw }), inspect(raw), inspect({ raw }, { showHidden: true })]) {
    assert.doesNotMatch(text, /hunter2/)
  }
})

test('JSON and TOML lines are exact', () => {
  const json = parseJson('{\n  "a": {\n    "b": [\n      1,\n      2\n    ]\n  },\n  "a": { "b": [9] }\n}')
  assert.ok(json.ok)
  assert.equal(json.root.get('a', 'b')!.items![0]!.line, 8)

  const toml = parseToml(`# comment [x]
a = "one # not a comment"
b.c = 1
list = [
  "p", # note ]
  'q',
]
text = """
[fake]
"""
[t."dotted.key"]
v = { w = [1, 2], x = '''z''' }
[[h.Pre]]
m = 1
[[h.Pre]]
m = 2
[[h.Pre.hooks]]
c = "x"
"esc\\"aped" = 3
`)
  assert.ok(toml.ok)
  const at = (...p: string[]) => toml.root.get(...p)!.line
  assert.deepEqual([at('a'), at('b', 'c'), at('list'), at('text'), at('t', 'dotted.key'), at('t', 'dotted.key', 'v', 'x')], [2, 3, 4, 8, 11, 12])
  assert.deepEqual(toml.root.get('list')!.items!.map((x) => x.line), [5, 6])
  const pre = toml.root.get('h', 'Pre')!.items!
  assert.deepEqual([pre[0]!.line, pre[0]!.get('m')!.line, pre[1]!.line, pre[1]!.get('m')!.line], [13, 14, 15, 16])
  const hook = pre[1]!.get('hooks')!.items![0]!
  assert.deepEqual([hook.line, hook.get('c')!.line, hook.get('esc"aped')!.line], [17, 18, 19])
})

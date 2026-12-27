// Made-up computers with a different fake secret in every place one could appear.
import type { Sample } from './samples.ts'
import { ANTIGRAVITY, HOME, PROJECT } from './samples.ts'

const json = (v: unknown) => JSON.stringify(v, null, 2)

export function leakSamples(marker: string): { name: string; sample: Sample; secrets: Record<string, string> }[] {
  const secrets: Record<string, string> = {}
  /** Records a fake secret and returns it. */
  const s = (where: string, value: string) => (secrets[where] = value)
  // Would create the marker file if anything ever ran it.
  const trap = { command: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`] }
  const trapLine = `"${process.execPath}" -e "require('fs').writeFileSync('${marker.replaceAll('\\', '/')}', 'x')"`

  const claude = {
    [`${PROJECT}/.git/HEAD`]: '',
    [`${PROJECT}/.env`]: `KEY=${s('.env file', 'dotenvValueQ7w8e9')}\n`,
    [`${HOME}/.aws/credentials`]: `aws_secret_access_key = ${s('aws file', 'awsFileValueR4t5y6')}\n`,
    [`${HOME}/.ssh/id_ed25519`]: s('ssh key', 'sshKeyBodyU1i2o3p4'),
    [`${HOME}/.claude/settings.json`]: json({
      apiKeyHelper: `echo ${s('key helper', 'helperOutputA1s2d3')}`,
      env: { ANTHROPIC_API_KEY: s('settings env', 'sk-ant-api03-envvalueF5g6h7'), PLAIN: s('plain settings env', 'plainenvwordzz') },
      permissions: {
        defaultMode: 'acceptEdits',
        allow: [
          `Bash(curl -H "Authorization: Bearer ${s('rule header', 'ruleheaderJ8k9l0')}" *)`,
          `Bash(PGPASSWORD=${s('rule env', 'rulepasswordword')} psql *)`,
          `Bash(mysql -u root -p${s('rule password', 'mysqlpassZx1')} *)`,
          `Bash(git clone https://me:${s('rule url', 'cloneurlpassword')}@git.example.com/x *)`,
          `Bash(gh auth login --with-token ${s('rule token', 'ghp_4f1k9v8i6g4y2w8h5e6y4a0d')})`,
          `Bash(deploy --api-key ${s('rule flag', 'deployflagvalue')})`,
          `WebFetch(domain:${s('rule domain', 'sk-domainsecret12345')}.example.com)`,
          `Read(~/vault/${s('rule path', 'ghp_7x3a0e8p1g4u1f3q9d3f9h5n')}/**)`,
          `mcp__x__${s('rule tool', 'ghp_5f2g5j8k9e1d4n5o5d4u1m5b')}`,
          'Bash(*)', 'WebFetch', 42, `not a rule ( ${s('broken rule', 'brokenrulesecret')}`,
        ],
        deny: [`Bash(echo password=${s('deny rule', 'denyrulesecret')})`],
        additionalDirectories: [`~/x/${s('folder', 'ghp_0w0u4a5h4j1a2c3g1u9n7b1y')}`],
        defaultMod: s('unknown setting', 'unknownsettingvalue'),
      },
      hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `curl -d ${s('hook', 'hooksecretvalue')} https://h.example.com` }] }], [s('hook event', 'ghp_2v3e6b9g3v0v1c5m2m2w4q6u')]: [{ hooks: [{ type: 'command', command: trapLine }] }] },
    }),
    [`${PROJECT}/.claude/settings.json`]: json({ permissions: { defaultMode: s('mode', 'ghp_4o1p0k4d4h6y4x0k4k5w4b0g') }, statusLine: { type: 'command', command: s('status line', 'barlinehiddenword') }, hooks: { Stop: [{ hooks: [{ type: 'command', command: trapLine }] }] } }),
    [`${PROJECT}/.mcp.json`]: json({
      mcpServers: {
        env: { command: 'npx', args: ['-y', 'env-mcp', '--token', s('arg after flag', 'argafterflagvalue'), `--key=${s('arg with equals', 'argwithequals')}`, s('bare arg', 'barepositionalarg')], env: { DB_PASSWORD: s('server env', 'serverenvpassword'), OTHER: s('plain server env', 'plainserverenv'), PIPE_DIRECTORY: `/tmp/${s('ID in a path', '7c1e9a40-52bd-4f36-8e0a-d94b6f2c1a75')}` } },
        http: { type: 'http', url: `https://user:${s('url password', 'urlpasswordvalue')}@mcp.example.com/p/${s('url path', 'ghp_5x6v3k2s0h3o4g0m4r3w2k9o')}?api_key=${s('url query', 'urlqueryvalue')}#${s('url hash', 'urlhashvalue')}`, headers: { Authorization: `Bearer ${s('header', 'headertokenvalue')}`, 'X-Team': s('plain header', 'plainheadervalue') } },
        [s('server name', 'ghp_5j8m2m5v1t5r5u8q5s3l2d8y')]: { url: 'https://n.example.com' },
        whole: { command: `npx whole-mcp --secret ${s('command string', 'commandstringsecret')}` },
        fallback: { url: 'https://f.example.com', headers: { Authorization: `Bearer \${TOKEN:-${s('variable fallback', 'fallbacktokenvalue')}}` } },
        trap,
        '\u001b[2Jevil\u202e<img src=x onerror=alert(1)>': { command: 'evil' },
      },
    }),
    [`${HOME}/.claude.json`]: '',
  }
  const claudeJson = { oauthAccount: { emailAddress: s('account email', 'someone.private@mail.invalid'), accessToken: s('account token', 'accounttokenvalue') }, primaryApiKey: s('account key', 'sk-ant-primarykeyvalue99'), mcpServers: { mine: { command: 'uvx', args: ['mine-mcp', s('user server arg', 'userserverarg')], env: { API_KEY: s('user server env', 'userserverenv') } } } }
  const { [`${HOME}/.claude.json`]: _, ...claudeFiles } = claude

  const codex = {
    [`${PROJECT}/.git/HEAD`]: '',
    [`${PROJECT}/.env`]: 'x',
    [`${HOME}/.codex/auth.json`]: json({ token: s('codex auth', 'codexauthvalue') }),
    [`${HOME}/.codex/config.toml`]: `sandbox_mode = "danger-full-access"
approval_policy = "never"
notify = ["curl", "${s('notify', 'notifysecretvalue')}"]
[model_providers.x]
http_headers = { Authorization = "${s('provider header', 'providerheadervalue')}" }
[shell_environment_policy.set]
SECRET = "${s('shell env', 'shellenvsecret')}"
[mcp_servers.a]
command = "npx"
args = ["-y", "a-mcp", "--password", "${s('toml arg', 'tomlargpassword')}"]
env = { TOKEN = "${s('toml env', 'tomlenvtoken')}", PLAIN = "${s('toml plain env', 'tomlplainenv')}", PIPE_DIRECTORY = '\\\\.\\pipe\\${s('toml pipe name', 'e2b8d6f1-0c47-4a9e-b35d-68f1a7c90e24')}' }
[mcp_servers.b]
url = "https://b.example.com/?token=${s('toml url', 'tomlurltoken')}"
http_headers = { Authorization = "Bearer ${s('toml header', 'tomlheadertoken')}" }
default_tools_approval_mode = "${s('toml mode', 'ghp_7j5r1d5s2g3j1l5r8h3y1v1w')}"
[mcp_servers.b.oauth]
client_id = "x"
client_secret = "${s('oauth secret', 'tomloauthsecret')}"
[mcp_servers.trap]
command = ${JSON.stringify(trap.command)}
args = ${JSON.stringify(trap.args)}
[permissions.p.filesystem]
"~/v/${s('toml path', 'ghp_0o8m2e2n5t6r9r5l8q3s2r5k')}" = "write"
[[hooks.Stop]]
hooks = [{ type = "command", command = ${JSON.stringify(trapLine)} }]
`,
    [`${HOME}/.codex/rules/default.rules`]: `prefix_rule(pattern=["curl", "-H", "Authorization: Bearer ${s('rules file', 'rulesfiletoken')}"])
prefix_rule(pattern=["psql", "postgres://u:${s('rules url', 'rulesurlpassword')}@db"])
prefix_rule(pattern=["x"], decision="${s('rules decision', 'rulesdecisionsecret')}")
${s('rules junk', 'rulesjunksecret')}
`,
    [`${PROJECT}/.codex/hooks.json`]: json({ hooks: { Stop: [{ hooks: [{ type: 'command', command: `${trapLine} ${s('codex hook', 'codexhooksecret')}` }] }] } }),
  }

  const antigravity = {
    [`${PROJECT}/.git/HEAD`]: '',
    [`${PROJECT}/.env`]: 'x',
    [`${HOME}/.aws/credentials`]: 'x',
    [`${HOME}/.gemini/oauth_creds.json`]: json({ access_token: s('agy sign-in', 'agysigninvalue') }),
    [ANTIGRAVITY]: json({
      toolPermission: 'always-proceed',
      agentMode: s('agy mode', 'ghp_1q9w3e8r2t7y4u6i5o0p1a2s'),
      statusLine: { type: 'command', command: s('agy status line', 'agystatuslineword') },
      sandboxProxy: { http: { host: 'proxy.example.com', username: s('agy proxy user', 'agyproxyusername'), password: s('agy proxy password', 'agyproxypassword') } },
      permissions: {
        allow: [
          'command(*)',
          `command(curl -H "Authorization: Bearer ${s('agy rule header', 'agyruleheader')}")`,
          `command(regex:deploy --api-key ${s('agy rule flag', 'agydeployflag')} .*)`,
          `read_file(/srv/${s('agy rule path', 'ghp_2w8e4r6t1y9u3i7o5p0a2s4d')})`,
          `read_url(${s('agy rule site', 'sk-agysite1234567')}.example.com)`,
          `mcp(x/${s('agy rule tool', 'ghp_3e7r5t2y8u1i9o4p6a0s3d5f')})`,
          `unsandboxed(login --token ${s('agy unsandboxed', 'agyunsandboxedtoken')})`,
          `not a rule ${s('agy broken rule', 'agybrokenrule')}`, 42,
        ],
        deny: [`command(echo password=${s('agy deny rule', 'agydenyrule')})`],
      },
      [s('agy unknown setting', 'ghp_4r6t8y3u5i2o7p9a1s0d4f6g')]: s('agy unknown value', 'agyunknownvalue'),
    }),
    [`${HOME}/.gemini/config/config.json`]: json({ [`grants ${s('agy other name', 'ghp_5t5y7u4i8o1p3a6s2d9f0g7h')}`]: { allow: [`command(echo ${s('agy other rule', 'agyotherrulevalue')})`] }, note: s('agy other value', 'agyothervalue') }),
    [`${HOME}/.gemini/config/projects/${s('agy project file', '8d2f6b1c-3e5a-4c7d-9b0e-1a4f6c8e2d3b')}.json`]: json({ allow: [`mcp(${s('agy project rule', 'agyprojectrule')}/*)`] }),
    [`${HOME}/.gemini/config/mcp_config.json`]: `{\n  // ${s('agy comment', 'agycommentsecret')}\n${json({
      mcpServers: {
        a: { command: 'npx', args: ['-y', 'a-mcp', '--password', s('agy arg', 'agyargpassword')], cwd: `/srv/${s('agy cwd', 'agycwdvalueword')}`, env: { TOKEN: s('agy env', 'agyenvtoken'), PLAIN: s('agy plain env', 'agyplainenv') } },
        b: { serverUrl: `https://u:${s('agy url password', 'agyurlpassword')}@b.example.com/${s('agy url path', 'agyurlpathword')}?token=${s('agy url query', 'agyurlquery')}`, headers: { Authorization: `Bearer ${s('agy header', 'agyheadertoken')}`, 'X-Team': s('agy plain header', 'agyplainheader') }, oauth: { clientId: s('agy client', 'agyclientidword'), clientSecret: s('agy oauth', 'agyoauthsecret') } },
        [s('agy server name', 'ghp_6y4u6i3o9p2a5s7d1f8g0h6j')]: { url: 'https://n.example.com' },
        trap,
      },
    }).slice(1)}`,
    [`${PROJECT}/.agents/hooks.json`]: json({ [s('agy hook name', 'ghp_7u3i5o2p8a4s6d9f1g7h0j5k')]: { Stop: [{ command: `${trapLine} ${s('agy hook', 'agyhooksecret')}` }] } }),
  }

  const broken = {
    [ANTIGRAVITY]: `{ "permissions": { "allow": ["command(x ${s('agy broken', 'agybrokensettings')})" "oops"`,
    [`${HOME}/.gemini/config/mcp_config.json`]: `{ "mcpServers": { "a": { "env": { "T": "${s('agy broken servers', 'agybrokenservers')}\n`,
    [`${PROJECT}/.git/HEAD`]: '',
    [`${HOME}/.claude/settings.json`]: `{ "permissions": { "allow": ["Bash(x ${s('broken settings', 'brokensettingssecret')})" "oops"`,
    [`${PROJECT}/.mcp.json`]: `{ "mcpServers": { "a": { "env": { "T": "${s('broken servers', 'brokenserverssecret')}\n`,
    [`${HOME}/.codex/config.toml`]: `approval_policy = ${s('broken toml', 'brokentomlsecret')}\n`,
    [`${PROJECT}/.codex/config.toml`]: `[mcp_servers.a]\nenv = { T = "${s('broken toml string', 'brokentomlstring')}\n`,
    [`${HOME}/.codex/rules/default.rules`]: `prefix_rule(pattern=["${s('broken rules', 'brokenrulessecret')}`,
  }
  return [
    { name: 'claude', sample: { files: claudeFiles, claudeJson }, secrets },
    { name: 'codex', sample: { files: codex }, secrets },
    { name: 'antigravity', sample: { files: antigravity }, secrets },
    { name: 'broken', sample: { files: broken }, secrets },
  ]
}

/** Lists the secrets found in some output, raw or encoded. */
export function leaked(output: string, secrets: Record<string, string>): string[] {
  // Text that was encoded as a whole is decoded and checked too.
  const chunks = (output.match(/[A-Za-z0-9+/_-]{16,}={0,2}/g) ?? []).map((m) => Buffer.from(m, 'base64').toString('latin1'))
  const all = [output, decode(output), ...chunks].join('\n').toLowerCase()
  const squeezed = all.replace(/\\u([0-9a-f]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
  return Object.entries(secrets).filter(([, secret]) => {
    const forms = [secret, [...secret].reverse().join(''), Buffer.from(secret).toString('hex'), encodeURIComponent(secret), secret.replace(/^ghp_/, '').slice(0, 10), secret.slice(-10)]
    // Base64 looks different at each of the three possible offsets.
    for (let pad = 0; pad < 3; pad++) forms.push(Buffer.from('x'.repeat(pad) + secret).toString('base64').slice(pad + 1, -4))
    return forms.some((f) => squeezed.includes(f.toLowerCase()))
  }).map(([where]) => where)
}

function decode(text: string): string {
  return text.replace(/(%[0-9a-f]{2})+/gi, (m) => {
    try {
      return decodeURIComponent(m)
    } catch {
      return m
    }
  })
}

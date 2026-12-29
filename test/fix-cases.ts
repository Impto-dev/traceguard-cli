// Made-up settings where a careless fix would loosen something, break a file or not work.
import { ANTIGRAVITY, CLAUDE_SYSTEM, HOME, PROJECT, type Sample } from './samples.ts'

const json = (v: unknown) => JSON.stringify(v, null, 2)
const GIT = { [`${PROJECT}/.git/HEAD`]: '' }
const SECRETS = { [`${PROJECT}/.env`]: 'x', [`${HOME}/.aws/credentials`]: 'x', [`${HOME}/.ssh/id_ed25519`]: 'x' }
const USER = `${HOME}/.codex/config.toml`
const OWN = `${PROJECT}/.codex/config.toml`
const codex = (user: string, more: Record<string, string> = {}, rest: Partial<Sample> = {}): Sample => ({ ...rest, files: { ...GIT, ...SECRETS, [USER]: user, ...more } })
const claude = (user: object, more: Record<string, string> = {}, rest: Partial<Sample> = {}): Sample => ({ ...rest, files: { ...GIT, ...SECRETS, [`${HOME}/.claude/settings.json`]: json(user), ...more } })
const project = (settings: object) => ({ [`${PROJECT}/.claude/settings.json`]: json(settings) })
const rules = (text: string, folder = `${HOME}/.codex`) => ({ [`${folder}/rules/default.rules`]: text })
const profile = (body: string, name = 'p') => `default_permissions = "${name}"\n[permissions.${/^\w+$/.test(name) ? name : `"${name}"`}]\n${body}\n`
const ask = { defaultMode: 'default' }
const agy = (user: object, more: Record<string, string> = {}, rest: Partial<Sample> = {}): Sample => ({ ...rest, files: { ...GIT, ...SECRETS, [ANTIGRAVITY]: json(user), ...more } })

export const fixCases: Record<string, Sample> = {
  // The one that was seen: nothing sets a sandbox, and the project isn't in git.
  codexDefaultReadOnly: { trusted: false, files: { ...SECRETS, [USER]: 'model = "x"\napproval_policy = "on-request"\n' } },
  codexNoGitNoTrust: { files: { ...SECRETS, [`${HOME}/.codex/rules/a.rules`]: 'prefix_rule(pattern=["ls"])\n' } },
  codexNewGitFolder: { files: { ...GIT, ...SECRETS, [`${HOME}/.codex/rules/a.rules`]: 'prefix_rule(pattern=["ls"])\n' } },
  codexDefaultTrusted: codex('model = "x"\n'),
  codexDefaultTrustedOwnFile: codex('model = "x"\n', { [OWN]: 'model = "y"\n' }),
  codexUntrustedButAsks: codex('sandbox_mode = "workspace-write"\napproval_policy = "on-request"\n', {}, { trusted: false }),
  codexTwoFiles: codex('sandbox_mode = "read-only"\n', { [OWN]: 'sandbox_mode = "workspace-write"\n' }),
  codexSleepingDefault: codex('default_permissions = ":workspace"\nsandbox_mode = "read-only"\n'),
  codexSleepingCloser: codex('sandbox_mode = "read-only"\n', { [OWN]: 'default_permissions = ":workspace"\n' }),
  codexDangerUnder: codex('sandbox_mode = "danger-full-access"\n', { [OWN]: 'sandbox_mode = "workspace-write"\n' }),
  codexDangerSleepingDefault: codex('default_permissions = ":read-only"\nsandbox_mode = "danger-full-access"\napproval_policy = "never"\n'),
  codexSaferTaken: codex('sandbox_mode = "read-only"\n[permissions.safer]\nextends = ":workspace"\n'),
  codexBuiltInReadOnly: codex('default_permissions = ":read-only"\n'),
  codexBuiltInTwice: codex('default_permissions = ":read-only"\n', { [OWN]: 'default_permissions = ":workspace"\n' }),
  codexBuiltInDanger: codex('default_permissions = ":danger-full-access"\napproval_policy = "never"\n'),
  codexNetworkInWorkspace: codex('sandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = true\nwritable_roots = ["/srv/a", "/srv/b"]\n'),
  codexDangerWithNetwork: codex('sandbox_mode = "danger-full-access"\n[sandbox_workspace_write]\nnetwork_access = true\nwritable_roots = ["/srv/a"]\n'),
  codexNever: codex('sandbox_mode = "workspace-write"\napproval_policy = "never"\n[sandbox_workspace_write]\nnetwork_access = true\nwritable_roots = ["/srv/a"]\n'),
  // "never" also turns "ask first" rules into a refusal.
  codexNeverWithPromptRule: codex('sandbox_mode = "danger-full-access"\napproval_policy = "never"\n', rules('prefix_rule(pattern=["git", "push"], decision="prompt")\n')),
  codexNeverInUserFile: codex('sandbox_mode = "read-only"\napproval_policy = "never"\n', { [OWN]: 'sandbox_mode = "danger-full-access"\n' }),
  codexNeverInProject: codex('sandbox_mode = "read-only"\n', { [OWN]: 'sandbox_mode = "workspace-write"\napproval_policy = "never"\n' }),
  codexLaunchers: codex('sandbox_mode = "read-only"\n', rules('prefix_rule(pattern=["bash", "-lc"])\nprefix_rule(\n  pattern=["python3"],\n)\nprefix_rule(pattern=["curl"])\n')),
  codexSenders: codex('sandbox_mode = "workspace-write"\n', rules('prefix_rule(pattern=["curl"])\n')),
  codexProjectStricter: codex('sandbox_mode = "danger-full-access"\n', { [OWN]: 'sandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = true\n' }),
  codexProjectOverProfile: codex(profile('extends = ":read-only"\n[permissions.p.filesystem]\n"~/notes" = "write"'), { [OWN]: 'sandbox_mode = "workspace-write"\n' }),
  codexProjectRoots: codex('sandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nwritable_roots = ["/srv/mine"]\n', { [OWN]: '[sandbox_workspace_write]\nwritable_roots = ["/srv/theirs"]\n' }),
  codexProjectServer: codex('sandbox_mode = "read-only"\n[mcp_servers.a]\nurl = "https://a.example.com"\ndefault_tools_approval_mode = "approve"\n', { [OWN]: '[mcp_servers.a]\ndefault_tools_approval_mode = "prompt"\n[mcp_servers.b]\nurl = "https://b.example.com"\n' }),
  codexProjectProfile: codex('sandbox_mode = "read-only"\n'.replace('sandbox_mode', '# sandbox_mode'), { [OWN]: profile('extends = ":workspace"\n[permissions.p.filesystem]\n"~/.aws" = "deny"\n"~/notes" = "write"\n[permissions.p.network]\nenabled = true') }),
  codexProjectPicksYours: codex('[permissions.p]\nextends = ":workspace"\n[permissions.p.filesystem]\n"~/.aws" = "deny"\n"~/notes" = "write"\n', { [OWN]: 'default_permissions = "p"\n' }),
  codexProjectHooks: codex('sandbox_mode = "read-only"\n', { [OWN]: '[[hooks.Stop]]\nhooks = [{ type = "command", command = "x" }]\n', ...rules('prefix_rule(pattern=["make"])\n', `${PROJECT}/.codex`) }),
  codexProfileNoTables: codex(profile('extends = ":workspace"')),
  codexProfileReads: codex(profile('extends = ":workspace"\n[permissions.p.filesystem]\n"~/.ssh" = "read"\n"~/.aws" = "deny"\n"~/.aws/credentials" = "read"')),
  codexProfileReadsTable: codex(profile('extends = ":workspace"\n[permissions.p.filesystem."~/.ssh"]\n"." = "read"\n"id_ed25519" = "read"')),
  codexProfileRootsText: codex(profile('[permissions.p.filesystem]\n":root" = "read"\n":workspace_roots" = "write"')),
  codexProfileRootsTable: codex(profile('extends = ":workspace"\n[permissions.p.filesystem.":workspace_roots"]\n"**/.env*" = "read"\n"src" = "write"')),
  codexProfileParent: codex('default_permissions = "child"\n[permissions.child]\nextends = "base"\n[permissions.base]\nextends = ":workspace"\n[permissions.base.filesystem]\n"~/.ssh/id_ed25519" = "read"\n"~/notes" = "write"\n[permissions.base.network]\nenabled = true\n'),
  codexProfileSpace: codex(profile('extends = ":read-only"', 'my profile')),
  codexProfileRoots: codex(profile('extends = ":workspace"\n[permissions.p.workspace_roots]\n"/srv/a" = true')),
  codexProfileNever: codex(`approval_policy = "never"\n${profile('extends = ":workspace"\n[permissions.p.network]\nenabled = true')}`),
  codexWeakWindows: codex('sandbox_mode = "read-only"\n[windows]\nsandbox = "unelevated"\n', {}, { platform: 'win32' }),
  codexSecrets: codex(`sandbox_mode = "read-only"
[mcp_servers.a]
command = "npx"
args = ["-y", "a-mcp>=1.0"]
env_vars = ["HOME"]
[mcp_servers.a.env]
A_TOKEN = "hunter2hunter2"
A_PASSWORD = "hunter3hunter3"
[mcp_servers.b]
url = "https://b.example.com/mcp"
http_headers = { Authorization = "Bearer hunter4hunter4", "X-Api-Key" = "hunter5hunter5", "X-Auth-Token" = "hunter6hunter6" }
[mcp_servers.c]
command = "uvx"
args = ["c-mcp>=1.0"]
env = { C_TOKEN = "hunter7hunter7" }
`),
  codexDocker: codex('sandbox_mode = "workspace-write"\n[mcp_servers.a]\ncommand = "docker"\nargs = ["run", "acme/server"]\n'),

  claudeUnset: claude({ permissions: { allow: ['Bash(*)', 'WebFetch', 'Edit'] } }),
  claudeUnsetNarrow: claude({ permissions: { allow: ['WebFetch', 'Read(~/.aws/**)', 'Edit'] } }),
  claudeUnsetNoPermissions: claude({ model: 'x' }, project({ permissions: { allow: ['WebFetch', 'Bash(*)', 'Write'] } })),
  claudeBypass: claude({ permissions: { defaultMode: 'bypassPermissions' } }),
  claudeBypassTwice: claude({ permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(*)'], deny: ['Read(~/.ssh/**)'] } }, { [`${CLAUDE_SYSTEM}/managed-settings.json`]: json({ permissions: { defaultMode: 'bypassPermissions' } }) }),
  claudeBypassUnderProject: claude({ permissions: { defaultMode: 'bypassPermissions' } }, project({ permissions: { defaultMode: 'acceptEdits' } })),
  claudeProjectMode: claude({ model: 'x' }, project({ permissions: { defaultMode: 'acceptEdits', additionalDirectories: ['~/other'] } })),
  claudeAuto: claude({ permissions: { defaultMode: 'auto', allow: ['WebFetch', 'Edit', 'Read'], additionalDirectories: ['~/other'] } }),
  claudeDontAsk: claude({ permissions: { defaultMode: 'dontAsk', allow: ['WebFetch', 'Edit', 'Bash(*)', 'Read'] } }),
  claudeSenders: claude({ permissions: { ...ask, allow: ['Bash(curl *)', 'Bash(wget:*)', 'Read'] } }),
  claudePowerShell: claude({ permissions: { ...ask, allow: ['PowerShell(*)'], ask: ['Bash'] } }),
  claudeLaunchers: claude({ permissions: { ...ask, allow: ['Bash(python3 *)', 'Bash(bash -c *)'] } }),
  claudeNegated: claude({ permissions: { ...ask, deny: ['Read(*.env)', 'Read(!.env)'] } }),
  claudeEdits: claude({ permissions: { ...ask, allow: ['Edit(~/notes/**)', 'Edit(//srv/**)', 'Write'] } }),
  claudeFolders: claude({ permissions: { defaultMode: 'acceptEdits', allow: ['Edit(*)'], additionalDirectories: ['~/other', '~/.aws'] } }),
  claudeManagedOnly: claude({ permissions: ask }, { [`${CLAUDE_SYSTEM}/managed-settings.json`]: json({ allowManagedPermissionRulesOnly: true, permissions: { allow: ['WebFetch'] } }) }),
  claudeSandbox: claude({ permissions: ask, sandbox: { enabled: true, autoAllowBashIfSandboxed: true } }, {}, { platform: 'linux' }),
  claudeProjectAll: claude({ permissions: ask }, { ...project({ permissions: { allow: ['Bash(make *)', 'WebFetch'] }, enableAllProjectMcpServers: true, enabledMcpjsonServers: ['db'], statusLine: { type: 'command', command: 'x' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } }), [`${PROJECT}/.mcp.json`]: json({ mcpServers: { db: { command: 'npx db-mcp@latest', env: { DB_TOKEN: 'hunter2hunter2', DB_PASSWORD: 'hunter3hunter3' } } } }) }),

  antigravityOddMode: agy({ agentMode: 'yolo', permissions: { allow: ['command(*)'] } }),
  antigravityAlways: agy({ toolPermission: 'always-proceed' }),
  // Leaving always-proceed must not wake auto mode, which reads files anywhere.
  antigravityAlwaysBoxedAuto: agy({ agentMode: 'auto', toolPermission: 'always-proceed', enableTerminalSandbox: true, permissions: { allow: ['read_file(%HOME%/.aws)'] } }),
  antigravityAlwaysBoxedUnset: agy({ toolPermission: 'always-proceed', enableTerminalSandbox: true, permissions: { allow: ['read_file(*)', 'write_file(*)'] } }),
  antigravityAlwaysPlan: agy({ agentMode: 'plan', toolPermission: 'always-proceed', permissions: { deny: ['read_file(%HOME%/.ssh)'] } }),
  antigravityAlwaysAsk: agy({ toolPermission: 'always-proceed', permissions: { ask: ['command(*)', 'read_file(.env)', 'read_url(*)', 'write_file(*)'] } }),
  antigravityAlwaysBoxedAsk: agy({ agentMode: '', toolPermission: 'always-proceed', enableTerminalSandbox: true, permissions: { ask: ['command(*)', 'read_file(*)', 'write_file(*)'], deny: ['read_file(~/.aws)', 'read_file(%HOME%/.ssh/*)'] } }),
  antigravityUnsetRules: agy({ permissions: { allow: ['command(*)', 'read_url(*)', 'execute_url(*)', 'write_file(*)'] } }),
  antigravityAutoRules: agy({ agentMode: 'auto', allowNonWorkspaceAccess: true, permissions: { allow: ['command(*)', 'read_url(*)', 'write_file(/srv/a)'] } }),
  antigravityEdits: agy({ agentMode: 'accept-edits', allowNonWorkspaceAccess: true, permissions: { allow: ['write_file(/srv/a)', 'write_file(/srv/b)'] } }),
  antigravityProceedBoxed: agy({ agentMode: '', toolPermission: 'proceed-in-sandbox', enableTerminalSandbox: true, permissions: { allow: ['command(*)', 'read_file(*)'] } }),
  antigravityLaunchers: agy({ agentMode: '', permissions: { allow: ['command(bash -c)', 'command(python3)', 'command(regex:pwsh.*)', 'command(curl)', 'command(regex:wget( .*)?)', 'read_file(*)'] } }),
  antigravitySenders: agy({ agentMode: '', permissions: { allow: ['command(regex:curl.*)', 'command(wget)', 'read_file(%HOME%/.aws)', 'read_file(.env)'] } }),
  antigravityReads: agy({ agentMode: '', allowNonWorkspaceAccess: true }),
  antigravityWriteReads: agy({ agentMode: '', permissions: { allow: ['write_file(%HOME%/.ssh)', 'write_file(%HOME%)'], deny: [] } }),
  antigravityTilde: agy({ agentMode: '', permissions: { allow: ['write_file(~/notes)', 'read_file(*)'], deny: ['read_file(~/.aws)'] } }),
  antigravityOtherRules: agy({ permissions: { allow: ['command(*)', 'read_url(*)', 'write_file(*)'] } }, { [`${HOME}/.gemini/config/config.json`]: json({ grants: { allow: ['command(ls)', 'write_file(/srv/x)', 'read_url(a.example.com)'] } }) }),
  antigravityProject: agy({ agentMode: '' }, {
    [`${PROJECT}/.agents/hooks.json`]: json({ a: { Stop: [{ command: 'x' }] }, b: { PreToolUse: [{ hooks: [{ command: 'y' }] }] } }),
    [`${PROJECT}/.agents/mcp_config.json`]: json({ mcpServers: { db: { command: 'npx', args: ['-y', 'db-mcp@latest'], env: { DB_TOKEN: 'hunter2hunter2', DB_PASSWORD: 'hunter3hunter3' } }, web: { serverUrl: 'https://w.example.com', headers: { Authorization: 'Bearer hunter4hunter4' }, oauth: { clientId: 'x', clientSecret: 'hunter5hunter5' } } } }),
  }),
  antigravityNoSettings: { files: { ...GIT, ...SECRETS, [`${PROJECT}/.agents/mcp_config.json`]: json({ mcpServers: { db: { command: 'uvx', args: ['db-mcp'] } } }) } },
}

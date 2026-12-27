// Made-up computers. Every name, path and secret here is invented.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ScanContext } from '../src/context.ts'
import { Reader } from '../src/reader.ts'
import { scan } from '../src/scan.ts'
import { guardedFs, makeTree } from './helpers.ts'

const json = (value: unknown) => JSON.stringify(value, null, 2)
export const HOME = 'home'
export const PROJECT = 'home/code/app'
export const CLAUDE_SYSTEM = 'system/claude'
export const CODEX_SYSTEM = 'system/codex'
export const ANTIGRAVITY = `${HOME}/.gemini/antigravity-cli/settings.json`

const GIT = { [`${PROJECT}/.git/HEAD`]: 'ref: refs/heads/main\n' }
const SECRETS = {
  [`${PROJECT}/.env`]: 'PLACEHOLDER=1\n',
  [`${HOME}/.aws/credentials`]: '[default]\n',
  [`${HOME}/.ssh/id_ed25519`]: 'not a key\n',
}

export interface Sample {
  /** "%HOME%" in Antigravity's settings becomes the made-up home folder, because its rules need full paths. */
  files: Record<string, string>
  env?: Record<string, string>
  platform?: NodeJS.Platform
  /** Whether the user has accepted the trust question for the project. Defaults to yes. */
  trusted?: boolean
  /** Extra fields for ~/.claude.json, and for this project's entry in it. */
  claudeJson?: Record<string, unknown>
  claudeProject?: Record<string, unknown>
}

export const samples = {
  claudeSafe: {
    files: {
      ...GIT, ...SECRETS,
      [`${HOME}/.claude/settings.json`]: json({
        permissions: { defaultMode: 'default', allow: ['Bash(git status)'], deny: ['Read(.env)', 'Read(~/.aws/**)', 'Read(~/.ssh/**)'] },
      }),
    },
  },
  claudeRisky: {
    files: {
      ...GIT, ...SECRETS,
      [`${HOME}/.claude/settings.json`]: json({ permissions: { defaultMode: 'acceptEdits', allow: ['Bash(*)', 'WebFetch'], deny: [] } }),
      [`${PROJECT}/.claude/settings.json`]: json({
        permissions: { allow: ['WebFetch'] },
        hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node hooks/check.js' }] }] },
      }),
      [`${PROJECT}/.mcp.json`]: json({ mcpServers: { github: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' } } } }),
    },
  },
  claudeMerged: {
    files: {
      ...GIT, ...SECRETS,
      [`${HOME}/.claude/settings.json`]: json({ permissions: { defaultMode: 'default', allow: ['Bash(git push *)', 'WebFetch'] } }),
      [`${PROJECT}/.claude/settings.json`]: json({ permissions: { allow: ['WebFetch', 'Bash(npm test)'], ask: ['Bash(npm test)'] } }),
      [`${PROJECT}/.claude/settings.local.json`]: json({ permissions: { defaultMode: 'acceptEdits', allow: ['Bash(npm run build)'], deny: ['Bash(git push *)'] } }),
    },
  },
  claudeBroken: {
    files: {
      ...GIT, ...SECRETS,
      [`${HOME}/.claude/settings.json`]: json({ permissions: { defaultMode: 'default', allow: ['WebFetch'] } }),
      [`${PROJECT}/.claude/settings.json`]: '{\n  "permissions": {\n    "allow": ["Bash(ls)"\n',
      [`${PROJECT}/.mcp.json`]: '{ "mcpServers": \n',
    },
  },
  codexSafe: {
    files: {
      ...GIT, ...SECRETS,
      [`${HOME}/.codex/config.toml`]: 'sandbox_mode = "read-only"\napproval_policy = "on-request"\nweb_search = "disabled"\n',
    },
  },
  codexRisky: {
    files: {
      ...GIT, ...SECRETS,
      [`${HOME}/.codex/config.toml`]: `sandbox_mode = "danger-full-access"
approval_policy = "never"

[mcp_servers.postgres]
command = "npx"
args = ["-y", "postgres-mcp"]
`,
    },
  },
  codexMerged: {
    files: {
      ...GIT, ...SECRETS,
      [`${HOME}/.codex/config.toml`]: `approval_policy = "on-request"
sandbox_mode = "read-only"
`,
      [`${PROJECT}/.codex/config.toml`]: `sandbox_mode = "workspace-write"

[sandbox_workspace_write]
network_access = true
writable_roots = ["/srv/shared"]
`,
    },
  },
  codexUntrusted: {
    trusted: false,
    files: {
      ...GIT, ...SECRETS,
      [`${HOME}/.codex/config.toml`]: 'sandbox_mode = "read-only"\n',
      [`${PROJECT}/.codex/config.toml`]: 'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n',
    },
  },
  codexProfile: {
    files: {
      ...GIT, ...SECRETS,
      [`${HOME}/.codex/config.toml`]: `default_permissions = "work"
approval_policy = "on-request"

[permissions.work]
extends = ":workspace"

[permissions.work.filesystem]
"~/.aws" = "deny"
"~/notes" = "write"

[permissions.work.filesystem.":workspace_roots"]
"**/.env*" = "deny"

[permissions.work.network]
enabled = true
`,
    },
  },
  codexBroken: {
    files: { ...GIT, ...SECRETS, [`${HOME}/.codex/config.toml`]: 'sandbox_mode = "read-only"\napproval_policy = never\n' },
  },
  antigravitySafe: {
    files: {
      ...GIT, ...SECRETS,
      [ANTIGRAVITY]: json({ agentMode: '', permissions: { allow: ['command(git status)'], deny: ['read_file(.env)', 'read_file(%HOME%/.aws)', 'read_file(%HOME%/.ssh)'] } }),
    },
  },
  antigravityRisky: {
    files: {
      ...GIT, ...SECRETS,
      [ANTIGRAVITY]: json({ toolPermission: 'always-proceed', allowNonWorkspaceAccess: true, permissions: { allow: ['command(*)', 'read_url(*)'] } }),
      [`${PROJECT}/.agents/mcp_config.json`]: json({ mcpServers: { github: { serverUrl: 'https://mcp.example.com/mcp' } } }),
      [`${PROJECT}/.agents/hooks.json`]: json({ check: { PreToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: 'node check.js' }] }] } }),
    },
  },
  antigravityAuto: {
    files: {
      ...GIT, ...SECRETS,
      [ANTIGRAVITY]: json({ agentMode: 'auto', permissions: { allow: ['command(git push)', 'write_file(/srv/shared)'], ask: ['command(git push)'], deny: ['command(rm -rf)'] } }),
    },
  },
  antigravityUnset: { files: { ...GIT, ...SECRETS, [ANTIGRAVITY]: json({ theme: 'dark' }) } },
  antigravityBroken: { files: { ...GIT, ...SECRETS, [ANTIGRAVITY]: '{\n  "toolPermission": "strict",\n}\n' } },
  empty: { files: { ...GIT } },
} satisfies Record<string, Sample>

export interface Machine {
  root: string
  context: ScanContext
}

/** Writes a sample to a temporary folder and returns a context that can't see anything else. */
export function machine(sample: Sample): Machine {
  const root = makeTree({ [`${CLAUDE_SYSTEM}/.keep`]: '', [`${CODEX_SYSTEM}/.keep`]: '', [`${PROJECT}/.keep`]: '', ...sample.files })
  const path = (p: string) => join(root, ...p.split('/'))
  const project = path(PROJECT)

  // Both agents record trust by full path, which is only known now. It goes at the
  // end of the Codex file so that the line numbers above it stay put.
  const usesClaude = Object.keys(sample.files).some((f) => /claude|\.mcp\.json/.test(f))
  if (usesClaude && sample.files[`${HOME}/.claude.json`] === undefined) {
    const key = project.replaceAll('\\', '/')
    writeFileSync(path(`${HOME}/.claude.json`), json({ ...sample.claudeJson, projects: { [key]: { hasTrustDialogAccepted: sample.trusted ?? true, ...sample.claudeProject } } }))
  }
  if (sample.files[`${HOME}/.codex/config.toml`] !== undefined) {
    appendFileSync(path(`${HOME}/.codex/config.toml`), `\n[projects.'${project}']\ntrust_level = "${sample.trusted ?? true ? 'trusted' : 'untrusted'}"\n`)
  }
  if (sample.files[ANTIGRAVITY] !== undefined) {
    const text = readFileSync(path(ANTIGRAVITY), 'utf8').replaceAll('%HOME%', path(HOME).replaceAll('\\', '/'))
    let settings: Record<string, unknown> | null = null
    try {
      settings = JSON.parse(text)
    } catch {
      // Some samples are broken on purpose.
    }
    writeFileSync(path(ANTIGRAVITY), settings ? json({ ...settings, trustedWorkspaces: sample.trusted ?? true ? [project] : [] }) : text)
  }
  return {
    root,
    context: {
      home: path(HOME),
      project,
      platform: sample.platform ?? process.platform,
      env: sample.env ?? {},
      system: { claude: path(CLAUDE_SYSTEM), codex: path(CODEX_SYSTEM) },
      reader: new Reader(guardedFs(root)),
    },
  }
}

/** What `scan --json` gives for a made-up computer. */
export const saved = (sample: Sample) => JSON.stringify(scan(machine({ platform: 'linux', ...sample }).context), null, 2)

/** The same computer earlier and later: more access, less access, and one agent that stayed the same. */
export function changed(): { before: Sample; after: Sample } {
  const claude = (permissions: object, servers: object): Record<string, string> => ({
    ...samples.codexSafe.files,
    [`${HOME}/.claude/settings.json`]: JSON.stringify({ permissions: { defaultMode: 'default', ...permissions } }, null, 2),
    [`${PROJECT}/.mcp.json`]: JSON.stringify({ mcpServers: servers }, null, 2),
  })
  return {
    before: { files: claude({ allow: ['Bash(git status)'], deny: ['Read(~/.ssh/**)'] }, { notes: { command: 'npx', args: ['-y', 'notes-mcp'] } }) },
    after: { files: claude({ allow: ['Bash(git status)', 'Bash(*)'], deny: ['WebSearch'] }, {}) },
  }
}

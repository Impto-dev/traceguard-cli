// A made-up computer with several projects. Every name and secret is invented.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppBase } from '../src/app.ts'
import { Reader } from '../src/reader.ts'
import { guardedFs, makeTree } from './helpers.ts'

const json = (v: unknown) => JSON.stringify(v, null, 2)

export function appMachine({ projects = true, platform = process.platform, extra = 0 }: { projects?: boolean; platform?: NodeJS.Platform; extra?: number } = {}) {
  const secrets = { 'project path': 'ghp_1a2b3c4d5e6f7g8h9i0j', 'account token': 'accounttokenvalue', 'settings env': 'sk-ant-api03-envvalueF5g6h7', '.env': 'dotenvValueQ7w8e9', 'codex env': 'tomlenvtoken' }
  const root = makeTree({
    'system/claude/.keep': '', 'system/codex/.keep': '',
    'home/code/recipe-box/.git/HEAD': '', 'home/code/recipe-box/.env': `KEY=${secrets['.env']}\n`,
    'home/code/garden-planner/.keep': '', 'home/work/invoice-helper/.keep': '',
    'home/.aws/credentials': '[default]\n',
    'home/.claude/settings.json': json({ env: { KEY: secrets['settings env'] }, permissions: { defaultMode: 'acceptEdits', allow: ['Bash(*)', 'WebFetch'], deny: [] } }),
  })
  const home = join(root, 'home')
  const at = (...p: string[]) => join(home, ...p)
  const trust = { hasTrustDialogAccepted: true }
  writeFileSync(at('.claude.json'), json({
    oauthAccount: { accessToken: secrets['account token'] },
    projects: projects ? { [at('code', 'recipe-box').replaceAll('\\', '/')]: trust, [at('code', 'garden-planner').replaceAll('\\', '/')]: trust, [at('x', secrets['project path']).replaceAll('\\', '/')]: trust, 'not a full path': trust,
      ...Object.fromEntries(Array.from({ length: extra }, (_, i) => [at('old', `project-${i}`).replaceAll('\\', '/'), trust])) } : {},
  }))
  makeCodex(home, `[mcp_servers.notes]\ncommand = "x"\nenv = { TOKEN = "${secrets['codex env']}" }\n${projects ? ['code/recipe-box', 'work/invoice-helper'].map((p) => `[projects.'${at(...p.split('/'))}']\ntrust_level = "trusted"\n`).join('') : ''}`)
  const base: AppBase = { home, platform, env: {}, system: { claude: join(root, 'system', 'claude'), codex: join(root, 'system', 'codex') }, reader: new Reader(guardedFs(root)) }
  return { root, base, secrets }
}
function makeCodex(home: string, text: string) {
  mkdirSync(join(home, '.codex'), { recursive: true })
  writeFileSync(join(home, '.codex', 'config.toml'), text)
}

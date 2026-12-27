// Finds the projects that Claude Code and Codex already know. Reads their two settings
// files and keeps only the project paths. It never looks inside a project.
import * as path from 'node:path'
import { normal, showFull, type ScanContext } from './context.ts'
import type { AgentId } from './model.ts'
import { parseJson, parseToml, type Parsed } from './parse.ts'
import { HIDDEN, safeText, type Safe } from './safe.ts'

export interface KnownProject {
  /** The real path. It stays in this process: the page gets the safe one. */
  folder: string
  name: Safe
  path: Safe
  agents: AgentId[]
}
export interface KnownProjects {
  projects: KnownProject[]
  /** How many were left out because their path looks like it holds a secret. */
  hidden: number
  /** Settings files that couldn't be read. */
  unread: Safe[]
}

export function findProjects(base: Omit<ScanContext, 'project'>): KnownProjects {
  const ctx: ScanContext = { ...base, project: base.home }
  const { CLAUDE_CONFIG_DIR, CODEX_HOME } = base.env
  const claudeFile = path.join(CLAUDE_CONFIG_DIR ? path.resolve(base.home, CLAUDE_CONFIG_DIR) : base.home, '.claude.json')
  const codexFile = path.join(CODEX_HOME ? path.resolve(base.home, CODEX_HOME) : path.join(base.home, '.codex'), 'config.toml')

  const projects = new Map<string, KnownProject>()
  const hidden = new Set<string>()
  const unread: Safe[] = []
  const add = (agent: AgentId, file: string, parse: (text: string) => Parsed) => {
    const read = base.reader.read(file)
    if (read.status === 'missing' || (read.status === 'ok' && read.text.trim() === '')) return
    const parsed = read.status === 'ok' ? parse(read.text) : null
    if (!parsed?.ok) return void unread.push(showFull(ctx, file))
    for (const folder of parsed.root.get('projects')?.fields?.keys() ?? []) {
      if (!path.isAbsolute(folder)) continue
      const key = normal(ctx, folder)
      const known = projects.get(key)
      if (known) {
        if (!known.agents.includes(agent)) known.agents.push(agent)
        continue
      }
      const shown = showFull(ctx, folder)
      const name = safeText(path.basename(folder) || folder)
      if (shown === HIDDEN || name === HIDDEN) hidden.add(key)
      else projects.set(key, { folder, name, path: shown, agents: [agent] })
    }
  }
  add('claude-code', claudeFile, parseJson)
  add('codex', codexFile, parseToml)
  return { projects: [...projects.values()].sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path)), hidden: hidden.size, unread }
}

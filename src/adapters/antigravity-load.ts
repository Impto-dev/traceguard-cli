// Reads Antigravity CLI's config files. Raw values never leave this file.
import * as path from 'node:path'
import { isInside, normal, repoFolders, show, showFull, type ScanContext } from '../context.ts'
import type { Change, Problem, Scope, Source } from '../model.ts'
import { parseJson, type Raw } from '../parse.ts'
import { own, safeRule, safeText, safeUrl, secretType, type Safe, type SecretType } from '../safe.ts'
import { readCommand, type PackageUse } from './servers.ts'

const ACTIONS = ['command', 'read_file', 'write_file', 'read_url', 'execute_url', 'mcp', 'unsandboxed'] as const
export type RuleAction = (typeof ACTIONS)[number]
export type List = 'allow' | 'ask' | 'deny'
export type AgentMode = '' | 'accept-edits' | 'auto' | 'plan'
export type ToolPermission = 'request-review' | 'proceed-in-sandbox' | 'always-proceed' | 'strict'

export interface Rule {
  action: RuleAction
  spec: Safe
  /** The rule as it can be shown. */
  text: Safe
  hidden: boolean
  source: Source
}

export interface Setting<T> {
  value: T
  source: Source
}

export interface ServerDef {
  name: Safe
  source: Source
  from: 'user' | 'project'
  off: boolean
  pkg: PackageUse | null
  secrets: { type: SecretType; where: Safe; source: Source; changes: Change[] }[]
}

export interface AntigravityFiles {
  found: boolean
  lookedIn: Safe[]
  settingsFile: Safe
  settingsBroken: boolean
  rules: Record<List, Rule[]>
  mode: Setting<AgentMode> | null
  /** A mode TraceGuard doesn't know. Antigravity uses the default instead. */
  oddMode: Source | null
  permission: Setting<ToolPermission> | null
  sandbox: Setting<boolean> | null
  outside: Setting<boolean> | null
  denyLine: number | null
  permissionsLine: number | null
  /** Rules kept in files whose format isn't documented. Only what kind they are is known. */
  elsewhere: { kinds: Set<RuleAction>; sources: Source[] }
  trusted: boolean
  servers: ServerDef[]
  projectHooks: Source[]
  problems: Problem[]
}

const RULE = new RegExp(`^(${ACTIONS.join('|')})\\(([\\s\\S]*)\\)$`)
const MODES: readonly string[] = ['', 'accept-edits', 'auto', 'plan']
const PERMISSIONS: readonly string[] = ['request-review', 'proceed-in-sandbox', 'always-proceed', 'strict']
/** Older names for the .agents folder still work. */
const FOLDERS = ['.agents', '.agent', '_agents', '_agent']

export function loadAntigravity(ctx: ScanContext): AntigravityFiles {
  const problems: Problem[] = []
  const lookedIn: Safe[] = []
  const cliFolder = path.join(ctx.home, '.gemini', 'antigravity-cli')
  const config = path.join(ctx.home, '.gemini', 'config')
  let projectFile = false

  const report = (file: Safe, line: number | null, why: string) => problems.push({ agent: 'antigravity-cli', file, line, why: own(why) })
  const load = (file: string, label: Safe, comments = false): Raw | 'missing' | 'broken' => {
    const read = ctx.reader.read(file)
    if (read.status === 'missing') return 'missing'
    if (read.status === 'unreadable') return report(label, null, read.why), 'broken'
    if (read.text.trim() === '') return 'missing'
    const parsed = parseJson(read.text, comments)
    if (!parsed.ok) return report(label, parsed.line, 'It is not valid JSON, so TraceGuard could not read it.'), 'broken'
    if (!parsed.root.fields) return report(label, 1, 'It does not hold settings.'), 'broken'
    return parsed.root
  }

  // --- Your own settings. The CLI has no settings file inside a project. ---
  const settingsPath = path.join(cliFolder, 'settings.json')
  const settingsFile = showFull(ctx, settingsPath)
  lookedIn.push(settingsFile)
  const root = load(settingsPath, settingsFile)
  const settings = typeof root === 'string' ? undefined : root
  const src = (line: number, says: string): Source => ({ file: settingsFile, line, scope: 'user', says: says as Safe })
  const choice = <T extends string>(key: string, allowed: readonly string[]): Setting<T> | null => {
    const raw = settings?.get(key)
    if (!raw) return null
    if (raw.string === undefined || !allowed.includes(raw.string)) return report(settingsFile, raw.line, `TraceGuard does not know this value for "${key}".`), null
    return { value: raw.string as T, source: src(raw.line, `"${key}": "${raw.string}"`) }
  }
  const toggle = (key: string): Setting<boolean> | null => {
    const raw = settings?.get(key)
    return raw?.boolean === undefined ? null : { value: raw.boolean, source: src(raw.line, `"${key}": ${raw.boolean}`) }
  }
  const mode = choice<AgentMode>('agentMode', MODES)
  const rawMode = settings?.get('agentMode')
  const permissions = settings?.get('permissions')
  const rules: AntigravityFiles['rules'] = { allow: [], ask: [], deny: [] }
  for (const list of ['allow', 'ask', 'deny'] as const) {
    const raw = permissions?.get(list)
    if (raw && !raw.items) report(settingsFile, raw.line, 'TraceGuard expected a list here.')
    for (const item of raw?.items ?? []) {
      const rule = item.string !== undefined && RULE.test(item.string) ? safeRule(item.string) : null
      if (!rule || rule.spec === null || !(ACTIONS as readonly string[]).includes(rule.tool)) report(settingsFile, item.line, 'This permission rule could not be understood.')
      else rules[list].push({ action: rule.tool as string as RuleAction, spec: rule.spec, text: rule.text, hidden: rule.hidden, source: src(item.line, `"${rule.text}"`) })
    }
  }
  const trusted = (settings?.get('trustedWorkspaces')?.items ?? []).some((i) => i.string !== undefined && isInside(ctx, ctx.project, i.string))

  // --- Rules shared with other Antigravity apps, and rules for one project ---
  const elsewhere: AntigravityFiles['elsewhere'] = { kinds: new Set(), sources: [] }
  const addElsewhere = (file: string) => {
    const label = showFull(ctx, file)
    const other = load(file, label)
    if (other === 'missing') return
    if (other === 'broken') {
      for (const a of ACTIONS) elsewhere.kinds.add(a)
      return
    }
    findRules(other, (line, name, kinds) => {
      for (const k of kinds) elsewhere.kinds.add(k)
      elsewhere.sources.push({ file: label, line, scope: 'user', says: own(`"${name}"`) })
    })
  }
  addElsewhere(path.join(config, 'config.json'))
  const projects = path.join(config, 'projects')
  const names = ctx.reader.list(projects)
  if (names === null) {
    report(showFull(ctx, projects), null, 'TraceGuard was not allowed to read it.')
    for (const a of ACTIONS) elsewhere.kinds.add(a)
  }
  for (const name of names ?? []) {
    if (!name.endsWith('.json')) continue
    const file = path.join(projects, name)
    const read = ctx.reader.read(file)
    const parsed = read.status === 'ok' ? parseJson(read.text) : null
    // Skips projects that clearly belong to other folders.
    if (parsed?.ok && !isAbout(ctx, parsed.root)) continue
    addElsewhere(file)
  }

  // --- MCP servers and hooks ---
  const servers: ServerDef[] = []
  const projectHooks: Source[] = []
  const addServers = (file: string, label: Safe, scope: Scope, from: ServerDef['from']): boolean => {
    const at = load(file, label, true)
    if (typeof at !== 'string') for (const [name, def] of at.get('mcpServers')?.fields ?? []) if (def.fields) servers.push(readServer(name, def, label, scope, from))
    return at !== 'missing'
  }
  const userServers = path.join(config, 'mcp_config.json')
  lookedIn.push(showFull(ctx, userServers))
  addServers(userServers, showFull(ctx, userServers), 'user', 'user')
  for (const folder of repoFolders(ctx).folders) {
    if (normal(ctx, folder) === normal(ctx, ctx.home)) continue
    for (const name of FOLDERS) {
      const serverFile = path.join(folder, name, 'mcp_config.json')
      const hookFile = path.join(folder, name, 'hooks.json')
      const isMain = folder === ctx.project && name === '.agents'
      if (addServers(serverFile, show(ctx, serverFile), 'project', 'project')) projectFile = true
      const hooks = load(hookFile, show(ctx, hookFile))
      if (hooks !== 'missing') projectFile = true
      if (typeof hooks !== 'string') {
        for (const [hook, def] of hooks.fields ?? []) {
          if (def.get('enabled')?.boolean === false || ![...(def.fields?.values() ?? [])].some((v) => v.items?.length)) continue
          projectHooks.push({ file: show(ctx, hookFile), line: def.line, scope: 'project', says: own(`"${safeText(hook)}" hook`) })
        }
      }
      if (isMain) lookedIn.push(show(ctx, serverFile), show(ctx, hookFile))
    }
  }

  return {
    found: ctx.reader.isFolder(cliFolder) || projectFile,
    lookedIn, settingsFile, settingsBroken: root === 'broken', rules,
    mode,
    oddMode: rawMode && !mode ? src(rawMode.line, `"agentMode": "${safeText(rawMode.scalar ?? 'not text')}"`) : null,
    permission: choice<ToolPermission>('toolPermission', PERMISSIONS),
    sandbox: toggle('enableTerminalSandbox'),
    outside: toggle('allowNonWorkspaceAccess'),
    denyLine: permissions?.get('deny')?.line ?? null,
    permissionsLine: permissions?.line ?? null,
    elsewhere, trusted, servers, projectHooks, problems,
  }
}

/** Every piece of text inside, names of settings included. */
const strings = (raw: Raw): string[] =>
  raw.string !== undefined ? [raw.string] : [...(raw.items ?? []).flatMap(strings), ...[...(raw.fields ?? [])].flatMap(([key, value]) => [key, ...strings(value)])]

/** Looks for permission rules without knowing how the file is laid out. */
function findRules(raw: Raw, found: (line: number, name: Safe, kinds: Iterable<RuleAction>) => void): void {
  for (const [key, value] of raw.fields ?? []) {
    const kinds = new Set(strings(value).flatMap((s) => (RULE.exec(s)?.[1] as RuleAction | undefined) ?? []))
    const filled = value.items ? value.items.length > 0 : value.fields ? value.fields.size > 0 : true
    // A filled permission setting in a form TraceGuard doesn't know could hold anything.
    if (/permission|grant/i.test(key) && filled) found(value.line, safeText(key), kinds.size > 0 ? kinds : ACTIONS)
    else if (kinds.size > 0 && !value.fields) found(value.line, safeText(key), kinds)
    else {
      findRules(value, found)
      for (const item of value.items ?? []) findRules(item, found)
    }
  }
}

/** True unless every folder the file names is somewhere else. */
function isAbout(ctx: ScanContext, root: Raw): boolean {
  const folders = strings(root).filter((s) => !RULE.test(s)).flatMap((s) => {
    if (/^file:\/\//i.test(s)) {
      try {
        return [decodeURIComponent(new URL(s).pathname).replace(/^\/(?=[A-Za-z]:)/, '')]
      } catch {
        return []
      }
    }
    return /^([\\/]|[A-Za-z]:[\\/])/.test(s) ? [s] : []
  })
  return folders.length === 0 || folders.some((f) => isInside(ctx, ctx.project, f) || isInside(ctx, f, ctx.project))
}

function readServer(rawName: string, def: Raw, file: Safe, scope: Scope, from: ServerDef['from']): ServerDef {
  const name = safeText(rawName)
  const src = (line: number, says: string): Source => ({ file, line, scope, says: says as Safe })
  const secrets: ServerDef['secrets'] = []
  // The docs describe no way to name an environment variable here, so the value only comes out.
  const found = (type: SecretType, line: number, where: string, remove: string, add: string[] = []) =>
    secrets.push({ type, where: own(where), source: src(line, remove), changes: [{ file, line, remove: own(remove), add: add.map(own) }] })

  for (const [group, word] of [['env', 'variable'], ['headers', 'header']] as const) {
    for (const [field, value] of def.get(group)?.fields ?? []) {
      const type = secretType(field, value.scalar ?? '')
      if (type) found(type, value.line, `the ${safeText(field)} ${word}`, `"${safeText(field)}": "(hidden)"`)
    }
  }
  const client = def.get('oauth', 'clientSecret')
  if (client && secretType('clientSecret', client.scalar ?? '')) found('secret', client.line, 'the sign-in settings', '"clientSecret": "(hidden)"')
  for (const key of ['serverUrl', 'url']) {
    const raw = def.get(key)
    if (raw?.string === undefined) continue
    const url = safeUrl(raw.string)
    if (url.secret) found(url.secret, raw.line, 'the server address', `"${key}": "${url.host}/(hidden)"`, [`"${key}": "${url.host}/(the same, without the secret)"`])
  }
  const start = readCommand(def, file, scope)
  if (start?.command.secret) {
    const [key, open, close] = def.get('args') ? ['args', '[', ']'] : ['command', '"', '"']
    found(start.command.secret, start.line, 'the command line', `"${key}": ${open}(hidden)${close}`, [`"${key}": ${open}(the same, without the secret)${close}`])
  }
  return { name, source: src(def.line, `"${name}"`), from, off: def.get('disabled')?.boolean === true, pkg: start?.pkg ?? null, secrets }
}

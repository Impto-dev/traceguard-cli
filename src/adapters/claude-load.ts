// Reads Claude Code's config files. Raw values never leave this file.
import * as path from 'node:path'
import { isInside, normal, repoFolders, show, showFull, isWindows, type ScanContext } from '../context.ts'
import type { Change, Problem, Scope, Source } from '../model.ts'
import { parseJson, type Raw } from '../parse.ts'
import { HIDDEN, looksSecret, own, safeCommand, safeRule, safeText, safeUrl, secretType, type Safe, type SecretType } from '../safe.ts'
import type { RuleSet } from './claude-rules.ts'

export type Mode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions'
const MODES: readonly string[] = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']

export interface Flag {
  value: boolean
  source: Source
}

export interface Folder {
  shown: Safe
  /** Null when the path was hidden. */
  full: string | null
  source: Source
}

export interface Settings {
  file: Safe
  scope: Scope
  /** False when the project hasn't been trusted, so its allow rules wait. */
  active: boolean
  rules: RuleSet
  mode: { value: Mode; source: Source } | null
  flags: Map<string, Flag>
  folders: Folder[]
  hooks: Source[]
  helpers: Source[]
  approvedServers: { name: string; source: Source }[]
  rejectedServers: { name: string; source: Source }[]
  deniedServers: { name: string | null; source: Source }[]
  allowedServers: { name: string | null; source: Source }[] | null
  sandboxHides: string[]
  pluginCount: number
  denyLine: number | null
  permissionsLine: number | null
}

export interface ServerDef {
  /** As Claude Code spells it in tool names. Null when hidden. */
  key: string | null
  name: Safe
  source: Source
  from: 'local' | 'project' | 'user' | 'managed'
  pkg: { name: Safe; pinned: boolean; source: Source; change: Change } | null
  secrets: { type: SecretType; where: Safe; source: Source; change: Change }[]
}

export interface ClaudeFiles {
  found: boolean
  lookedIn: Safe[]
  settings: Settings[]
  userFile: Safe
  servers: ServerDef[]
  /** Set when an organisation's file replaces every other server. */
  onlyManagedServers: boolean
  switchedOff: Set<string>
  trust: 'yes' | 'no' | 'unknown'
  problems: Problem[]
  settingsBroken: boolean
  serversBroken: boolean
}

const FLAG_PATHS = [
  ['permissions', 'blockReadsOutsideWorkingDirectories'], ['permissions', 'blockWritesOutsideWorkingDirectories'], ['permissions', 'denyInsteadOfPrompting'],
  ['allowManagedPermissionRulesOnly'], ['allowManagedHooksOnly'], ['disableAllHooks'], ['enableAllProjectMcpServers'], ['skipDangerousModePermissionPrompt'],
  ['sandbox', 'enabled'], ['sandbox', 'autoAllowBashIfSandboxed'], ['sandbox', 'allowUnsandboxedCommands'],
] as const

/** Settings that make Claude Code run a program of the file's choosing. */
const HELPERS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh', 'otelHeadersHelper', 'statusLine']

export const toolName = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, '_')

export function loadClaude(ctx: ScanContext): ClaudeFiles {
  const problems: Problem[] = []
  const lookedIn: Safe[] = []
  const custom = ctx.env.CLAUDE_CONFIG_DIR
  const configDir = custom ? path.resolve(ctx.project, custom) : path.join(ctx.home, '.claude')
  const repo = repoFolders(ctx)
  let anyFile = false

  const load = (file: string, label = show(ctx, file)): Raw | 'missing' | 'broken' => {
    lookedIn.push(label)
    const read = ctx.reader.read(file)
    if (read.status === 'missing') return 'missing'
    anyFile = true
    const fail = (line: number | null, why: string) => (problems.push({ agent: 'claude-code', file: label, line, why: own(why) }), 'broken' as const)
    if (read.status === 'unreadable') return fail(null, read.why)
    if (read.text.trim() === '') return 'missing'
    const parsed = parseJson(read.text)
    if (!parsed.ok) return fail(parsed.line, 'It is not valid JSON, so TraceGuard could not read it.')
    if (!parsed.root.fields) return fail(1, 'It does not hold settings.')
    return parsed.root
  }

  // ~/.claude.json holds account details too. Only trust and servers are kept.
  const stateFile = custom ? path.join(configDir, '.claude.json') : path.join(ctx.home, '.claude.json')
  const stateLabel = showFull(ctx, stateFile)
  const state = load(stateFile, stateLabel)
  const projects = typeof state === 'string' ? undefined : state.get('projects')?.fields
  const entry = (folder: string) => {
    for (const [key, value] of projects ?? []) if (normal(ctx, key) === normal(ctx, folder)) return value
    return undefined
  }
  const accepted = (folder: string) => entry(folder)?.get('hasTrustDialogAccepted')?.boolean === true
  const exact = accepted(repo.root ?? ctx.project) || accepted(ctx.project)
  // Trusting a parent folder counts for your own local file, but not for the project's file.
  const parent = !repo.root && [...(projects ?? [])].some(([key, value]) => isInside(ctx, ctx.project, key) && value.get('hasTrustDialogAccepted')?.boolean === true)
  const trust = exact ? 'yes' : state === 'broken' || repo.linked ? 'unknown' : 'no'
  const isHome = normal(ctx, ctx.project) === normal(ctx, ctx.home)

  let settingsBroken = false
  let serversBroken = state === 'broken'
  const settings: Settings[] = []
  const addSettings = (file: string, scope: Scope, active: boolean, label?: Safe) => {
    const root = load(file, label)
    if (root === 'broken') settingsBroken = true
    if (typeof root !== 'string') settings.push(readSettings(ctx, root, label ?? show(ctx, file), scope, active, scope === 'user' ? configDir : ctx.project, problems))
  }

  // Managed files: the main one first, then the folder in order. Later single values win.
  const managed = [path.join(ctx.system.claude, 'managed-settings.json')]
  const extra = ctx.reader.list(path.join(ctx.system.claude, 'managed-settings.d'))
  if (extra === null) {
    settingsBroken = true
    problems.push({ agent: 'claude-code', file: showFull(ctx, path.join(ctx.system.claude, 'managed-settings.d')), line: null, why: own('TraceGuard was not allowed to read it.') })
  }
  for (const name of extra ?? []) if (/^[^.].*\.json$/.test(name)) managed.push(path.join(ctx.system.claude, 'managed-settings.d', name))
  for (const file of managed.reverse()) addSettings(file, 'managed', true, showFull(ctx, file))

  // Away from Windows, your local file lives at the top of the repository.
  const localFolders = [...new Set([!isWindows(ctx) && repo.root && normal(ctx, repo.root) !== normal(ctx, ctx.home) ? repo.root : ctx.project, ctx.project])]
  for (const folder of localFolders) addSettings(path.join(folder, '.claude', 'settings.local.json'), 'local', trust !== 'no' || parent || isHome)
  const userFile = path.join(configDir, 'settings.json')
  const sharedFile = path.join(ctx.project, '.claude', 'settings.json')
  if (normal(ctx, sharedFile) !== normal(ctx, userFile)) addSettings(sharedFile, 'project', trust !== 'no')
  addSettings(userFile, 'user', true, showFull(ctx, userFile))

  const servers: ServerDef[] = []
  const addServers = (group: Raw | undefined, file: Safe, scope: Scope, from: ServerDef['from']) => {
    for (const [name, def] of group?.fields ?? []) if (def.fields) servers.push(readServer(name, def, file, scope, from))
  }
  const managedServers = path.join(ctx.system.claude, 'managed-mcp.json')
  const only = load(managedServers, showFull(ctx, managedServers))
  if (only === 'broken') serversBroken = true
  if (typeof only !== 'string') addServers(only.get('mcpServers'), showFull(ctx, managedServers), 'managed', 'managed')

  const here = entry(ctx.project)
  const atRoot = repo.root ? entry(repo.root) : undefined
  for (const own of new Set([here, atRoot])) addServers(own?.get('mcpServers'), stateLabel, 'local', 'local')
  const shared = load(path.join(ctx.project, '.mcp.json'))
  if (shared === 'broken') serversBroken = true
  if (typeof shared !== 'string') addServers(shared.get('mcpServers'), show(ctx, path.join(ctx.project, '.mcp.json')), 'project', 'project')
  if (typeof state !== 'string') addServers(state.get('mcpServers'), stateLabel, 'user', 'user')

  const switchedOff = new Set<string>()
  for (const item of [here, atRoot]) for (const n of item?.get('disabledMcpServers')?.items ?? []) if (n.string) switchedOff.add(toolName(n.string))

  return {
    found: anyFile || ctx.reader.isFolder(configDir) || ctx.reader.isFolder(path.join(ctx.project, '.claude')),
    lookedIn, settings, userFile: showFull(ctx, userFile), servers, switchedOff, trust, problems, settingsBroken, serversBroken,
    onlyManagedServers: typeof only !== 'string',
  }
}

function readSettings(ctx: ScanContext, root: Raw, file: Safe, scope: Scope, active: boolean, anchor: string, problems: Problem[]): Settings {
  const src = (line: number, says: string): Source => ({ file, line, scope, says: says as Safe })
  const odd = (raw: Raw, why: string) => problems.push({ agent: 'claude-code', file, line: raw.line, why: own(why) })
  const strings = (raw: Raw | undefined): Raw[] => {
    if (raw && !raw.items) odd(raw, 'TraceGuard expected a list here.')
    return raw?.items ?? []
  }
  const permissions = root.get('permissions')

  const rules: RuleSet = { allow: [], ask: [], deny: [] }
  for (const list of ['allow', 'ask', 'deny'] as const) {
    for (const item of strings(permissions?.get(list))) {
      const rule = item.string === undefined ? null : safeRule(item.string)
      if (!rule) odd(item, 'This permission rule could not be understood.')
      else rules[list].push({ ...rule, anchor, source: src(item.line, `"${rule.text}"`) })
    }
  }

  const flags = new Map<string, Flag>()
  for (const at of FLAG_PATHS) {
    const raw = root.get(...at)
    if (raw?.boolean !== undefined) flags.set(at.join('.'), { value: raw.boolean, source: src(raw.line, `"${at.at(-1)}": ${raw.boolean}`) })
  }
  for (const [name, at] of [['noAuto', ['disableAutoMode']], ['noAuto', ['permissions', 'disableAutoMode']], ['noBypass', ['permissions', 'disableBypassPermissionsMode']]] as const) {
    const raw = root.get(...at)
    if (raw?.string === 'disable') flags.set(name, { value: true, source: src(raw.line, `"${at.at(-1)}": "disable"`) })
  }

  let mode: Settings['mode'] = null
  const rawMode = permissions?.get('defaultMode')
  if (rawMode) {
    const value = rawMode.string === 'manual' ? 'default' : rawMode.string
    if (value && MODES.includes(value)) mode = { value: value as Mode, source: src(rawMode.line, `"defaultMode": "${rawMode.string}"`) }
    else odd(rawMode, 'TraceGuard does not know this permission mode.')
  }

  const folders: Folder[] = strings(permissions?.get('additionalDirectories')).flatMap((item) => {
    if (item.string === undefined) return []
    const shown = safeText(item.string)
    const full = shown === HIDDEN ? null : path.resolve(ctx.project, item.string.replace(/^~(?=[\\/]|$)/, () => ctx.home))
    return [{ shown: full && isInside(ctx, full, ctx.home) ? showFull(ctx, full) : shown, full, source: src(item.line, `"${shown}"`) }]
  })

  const hooks: Source[] = []
  for (const [event, value] of root.get('hooks')?.fields ?? []) {
    if (value.items?.length) hooks.push(src(value.line, `"${safeText(event)}" hook`))
  }
  const helpers = HELPERS.flatMap((name) => {
    const raw = root.get(name)
    return raw ? [src(raw.line, `"${name}"`)] : []
  })

  const named = (raw: Raw | undefined) => strings(raw).flatMap((i) => (i.string === undefined ? [] : [{ name: toolName(i.string), source: src(i.line, `"${safeText(i.string)}"`) }]))
  const matchers = (raw: Raw | undefined) =>
    strings(raw).map((i) => {
      const name = i.get('serverName')?.string
      return { name: name === undefined ? null : toolName(name), source: src(i.line, name === undefined ? '(a server rule)' : `"serverName": "${safeText(name)}"`) }
    })
  const allowed = root.get('allowedMcpServers')

  const hides = [...strings(root.get('sandbox', 'filesystem', 'denyRead')), ...(root.get('sandbox', 'credentials', 'files')?.items ?? []).flatMap((f) => (f.get('mode')?.string === 'deny' && f.get('path') ? [f.get('path')!] : []))]

  return {
    file, scope, active, rules, mode, flags, folders, hooks, helpers,
    approvedServers: named(root.get('enabledMcpjsonServers')),
    rejectedServers: named(root.get('disabledMcpjsonServers')),
    deniedServers: matchers(root.get('deniedMcpServers')),
    allowedServers: allowed ? matchers(allowed) : null,
    sandboxHides: hides.flatMap((h) => (h.string !== undefined && !looksSecret(h.string) ? [h.string] : [])),
    pluginCount: [...(root.get('enabledPlugins')?.fields?.values() ?? [])].filter((v) => v.boolean !== false).length,
    denyLine: permissions?.get('deny')?.line ?? null,
    permissionsLine: permissions?.line ?? null,
  }
}

function readServer(rawName: string, def: Raw, file: Safe, scope: Scope, from: ServerDef['from']): ServerDef {
  const name = safeText(rawName)
  const src = (line: number, says: string): Source => ({ file, line, scope, says: says as Safe })
  const secrets: ServerDef['secrets'] = []
  const found = (type: SecretType, line: number, where: string, remove: string, add: string) => {
    const source = src(line, remove)
    secrets.push({ type, where: own(where), source, change: { file, line, remove: own(remove), add: [own(add)] } })
  }
  const variable = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'TOKEN'

  for (const group of ['env', 'headers'] as const) {
    for (const [field, value] of def.get(group)?.fields ?? []) {
      const type = secretType(field, value.scalar ?? '')
      if (!type) continue
      const shown = safeText(field)
      const ref = shown === HIDDEN ? 'TOKEN' : group === 'env' ? shown : variable(`${rawName === name ? name : 'mcp'} token`)
      const bearer = group === 'headers' && /^bearer\s/i.test(value.string ?? '') ? 'Bearer ' : ''
      found(type, value.line, `the ${shown} ${group === 'env' ? 'variable' : 'header'}`, `"${shown}": "(hidden)"`, `"${shown}": "${bearer}\${${ref}}"`)
    }
  }
  const rawUrl = def.get('url')
  if (rawUrl?.string !== undefined) {
    const url = safeUrl(rawUrl.string)
    if (url.secret) found(url.secret, rawUrl.line, 'the server address', `"url": "${url.host}/(hidden)"`, `"url": "\${${variable(`${name === HIDDEN ? 'mcp' : name} url`)}}"`)
  }
  let pkg: ServerDef['pkg'] = null
  const rawCommand = def.get('command')
  if (rawCommand?.string !== undefined) {
    const args = def.get('args')
    const items = args?.items ?? []
    const command = safeCommand(rawCommand.string, items.map((a) => a.scalar ?? ''))
    if (command.secret) found(command.secret, args?.line ?? rawCommand.line, 'the command line', '"args": [(hidden)]', '"args": ["${TOKEN}"]')
    if (command.pkg && command.pinned !== null) {
      const at = items.find((a) => a.string?.includes(command.pkg!))?.line ?? rawCommand.line
      const fixed = own(command.pkg.replace(/(.)(==|@|:)[^@/:]*$/, '$1'))
      const joiner = /^(uvx|pipx|uv)$/.test(command.program) ? '==' : /^(docker|podman)$/.test(command.program) ? ':' : '@'
      pkg = {
        name: fixed, pinned: command.pinned, source: src(at, `"${command.pkg}"`),
        change: { file, line: at, remove: own(`"${command.pkg}"`), add: [own(`"${fixed}${joiner}1.2.3"`)] },
      }
    }
  }
  return { key: name === HIDDEN ? null : toolName(rawName), name, source: src(def.line, `"${name}"`), from, pkg, secrets }
}

// Reads Codex's config files. Raw values never leave this file.
import * as path from 'node:path'
import { isInside, normal, repoFolders, show, showFull, isWindows, type ScanContext } from '../context.ts'
import type { Change, Problem, Scope, Source } from '../model.ts'
import { parseJson, parseToml, type Parsed, type Raw } from '../parse.ts'
import { HIDDEN, own, safeText, safeUrl, secretType, type Safe, type SecretType } from '../safe.ts'
import { makeRule, parseRules, type PrefixRule } from './codex-rules.ts'
import { codexHome } from './codex-sessions.ts'
import { readCommand, variableName, type PackageUse } from './servers.ts'
import type { ServerFact } from './types.ts'

/** A setting, with the place it came from. */
export interface Val<T = Safe> {
  value: T
  source: Source
}

export type Access = 'read' | 'write' | 'deny'

export interface PathEntry {
  /** The path or special name, such as ~/.aws or :workspace_roots. Null when hidden. */
  base: Safe | null
  /** A path below it. "." means the base itself. */
  sub: Safe
  access: Access
  source: Source
}

export interface Profile {
  name: Safe
  line: Source
  extends: Val | null
  entries: PathEntry[]
  roots: Val[]
  network: Val<boolean> | null
  domains: { name: Safe; allow: boolean; source: Source }[]
  /** Where a new filesystem entry can go. */
  filesystem: Source | null
}

export interface CodexServer {
  name: Safe
  /** Null when the name was hidden. */
  key: string | null
  source: Source
  enabled: Val<boolean> | null
  mode: Val | null
  tools: { name: Safe; mode: Val }[]
  offTools: { name: Safe; source: Source }[]
  /** When set, only these tools are switched on. */
  onlyTools: { value: Set<Safe>; source: Source } | null
  pkg: PackageUse | null
  secrets: ServerFact['secrets']
  /** It says how to start or reach the server, so it isn't only a tweak to another file's entry. */
  complete: boolean
}

export interface Requirements {
  approvals: Val<Safe[]> | null
  sandboxes: Val<Safe[]> | null
  searches: Val<Safe[]> | null
  profiles: Val<Safe[]> | null
  servers: Val<Set<string>> | null
  denyRead: Val[]
}

export interface CodexFiles {
  found: boolean
  lookedIn: Safe[]
  userFile: Safe
  hasUserFile: boolean
  /** This project's own config file. Null when that is also your own file. */
  ownFile: Safe | null
  /** Files that are in use, the winner first. */
  order: Safe[]
  broken: boolean
  problems: Problem[]
  trust: Val | null
  inGit: boolean
  /** Every place that sets it, winner first. */
  sandboxModes: Val[]
  approvals: Val[]
  networks: Val<boolean>[]
  defaults: Val[]
  granular: Map<string, Val<boolean>>
  reviewer: Val | null
  search: Val | null
  roots: { shown: Safe; full: string | null; source: Source }[]
  networkProxy: Val<boolean> | null
  windowsSandbox: Val | null
  profiles: Map<string, Profile>
  rules: PrefixRule[]
  servers: CodexServer[]
  requirements: Requirements
  /** Access and hooks that the project's own files add. */
  projectSources: Source[]
  /** Ways to take that access away again without giving any other. */
  projectChanges: Change[]
}

interface Layer {
  file: Safe
  folder: string
  scope: Scope
  root: Raw
}

const AGENT = 'codex' as const

/** How much each setting allows. A custom profile isn't here, because it can both add and limit. */
const RANK: Record<string, number> = { 'read-only': 0, ':read-only': 0, 'workspace-write': 1, ':workspace': 1, 'danger-full-access': 2, ':danger-full-access': 2 }

/** A name as TOML needs it: with quotes unless it is plain. */
export const tomlKey = (name: Safe): Safe => own(/^[\w-]+$/.test(name) || name === HIDDEN ? name : JSON.stringify(name))

export function loadCodex(ctx: ScanContext): CodexFiles {
  const problems: Problem[] = []
  const lookedIn: Safe[] = []
  const home = codexHome(ctx)
  let broken = false
  let anyFile = false

  const load = (file: string, label: Safe, parse: (text: string) => Parsed, kind: string): Raw | null => {
    lookedIn.push(label)
    const read = ctx.reader.read(file)
    if (read.status === 'missing') return null
    anyFile = true
    const parsed: Parsed = read.status === 'ok' ? parse(read.text) : { ok: false, line: null }
    if (parsed.ok) return parsed.root
    broken = true
    problems.push({ agent: AGENT, file: label, line: parsed.line, why: read.status === 'unreadable' ? read.why : own(`It is not valid ${kind}, so TraceGuard could not read it.`) })
    return null
  }
  const layers: Layer[] = []
  const addLayer = (file: string, scope: Scope, label: Safe) => {
    const root = load(file, label, parseToml, 'TOML')
    if (root) layers.push({ file: label, folder: path.dirname(file), scope, root })
    return root
  }

  // --- Files outside the project ---
  const windows = isWindows(ctx)
  const managedFile = windows ? path.join(home, 'managed_config.toml') : path.join(ctx.system.codex, 'managed_config.toml')
  addLayer(managedFile, 'managed', showFull(ctx, managedFile))
  const userPath = path.join(home, 'config.toml')
  const userFile = showFull(ctx, userPath)
  const user = addLayer(userPath, 'user', userFile)
  if (!windows) {
    const systemFile = path.join(ctx.system.codex, 'config.toml')
    addLayer(systemFile, 'system', showFull(ctx, systemFile))
  }

  // --- The project's own files, only when it is trusted ---
  const markers = layers.map((l) => l.root.get('project_root_markers')?.items).find((m) => m !== undefined)
  const repo = repoFolders(ctx)
  let folders = repo.folders
  if (markers) {
    const names = markers.flatMap((m) => (m.string && /^[\w.-]+$/.test(m.string) ? [m.string] : []))
    folders = [ctx.project]
    const above: string[] = []
    for (let at = ctx.project; ; at = path.dirname(at)) {
      above.push(at)
      if (names.some((n) => ctx.reader.exists(path.join(at, n)))) {
        folders = above
        break
      }
      if (normal(ctx, at) === normal(ctx, ctx.home) || path.dirname(at) === at) break
    }
  }
  let trust: Val | null = null
  for (const folder of new Set([ctx.project, folders.at(-1)!, repo.root ?? ctx.project])) {
    for (const layer of layers) {
      for (const [key, value] of layer.root.get('projects')?.fields ?? []) {
        const level = value.get('trust_level')
        if (!trust && level?.string && normal(ctx, key) === normal(ctx, folder)) {
          trust = { value: safeText(level.string), source: { file: layer.file, line: level.line, scope: layer.scope, says: own(`trust_level = "${safeText(level.string)}"`) } }
        }
      }
    }
  }
  const trusted = trust?.value === 'trusted'
  const projectLayers: Layer[] = []
  for (const folder of folders) {
    const file = path.join(folder, '.codex', 'config.toml')
    if (normal(ctx, file) === normal(ctx, userPath)) continue
    // An untrusted project's file has no effect, so a mistake in it doesn't matter.
    const before: boolean = broken
    const root = load(file, show(ctx, file), parseToml, 'TOML')
    if (!trusted) broken = before
    if (root) projectLayers.push({ file: show(ctx, file), folder: path.dirname(file), scope: 'project', root })
  }
  // Company settings rank first, then the project, then your own.
  const active = [...layers.filter((l) => l.scope === 'managed'), ...(trusted ? projectLayers : []), ...layers.filter((l) => l.scope !== 'managed')]

  const src = (layer: { file: Safe; scope: Scope }, line: number, says: string): Source => ({ file: layer.file, line, scope: layer.scope, says: own(says) })
  const every = (from: Layer[], ...at: string[]): Val[] =>
    from.flatMap((l) => {
      const raw = l.root.get(...at)
      return raw?.string === undefined ? [] : [{ value: safeText(raw.string), source: src(l, raw.line, `${at.at(-1)} = "${safeText(raw.string)}"`) }]
    })
  const everyFlag = (from: Layer[], ...at: string[]): Val<boolean>[] =>
    from.flatMap((l) => {
      const raw = l.root.get(...at)
      return raw?.boolean === undefined ? [] : [{ value: raw.boolean, source: src(l, raw.line, `${at.at(-1)} = ${raw.boolean}`) }]
    })
  const expect = (vals: Val[], allowed: string[]) => {
    for (const v of vals) {
      if (allowed.includes(v.value)) continue
      broken = true
      problems.push({ agent: AGENT, file: v.source.file, line: v.source.line, why: own(v.value === 'untrusted' ? 'Codex no longer supports this approval setting, and may not start.' : 'TraceGuard does not know this value.') })
    }
    return vals
  }
  const resolve = (layer: Layer, text: string) => path.resolve(layer.folder, text.replace(/^~(?=[\\/]|$)/, () => ctx.home))

  const sandboxModes = expect(every(active, 'sandbox_mode'), ['read-only', 'workspace-write', 'danger-full-access'])
  const approvals = expect(every(active, 'approval_policy'), ['on-request', 'never', 'on-failure'])
  const granular = new Map<string, Val<boolean>>()
  const approvalLayer = active.find((l) => l.root.get('approval_policy'))
  const table = approvalLayer?.root.get('approval_policy', 'granular')
  if (approvalLayer && table) {
    approvals.unshift({ value: own('granular'), source: src(approvalLayer, table.line, 'approval_policy = granular') })
    for (const [name, raw] of table.fields ?? []) if (raw.boolean !== undefined) granular.set(name, { value: raw.boolean, source: src(approvalLayer, raw.line, `${safeText(name)} = ${raw.boolean}`) })
  }
  const search = expect(every(active, 'web_search').slice(0, 1), ['disabled', 'cached', 'indexed', 'live'])[0] ?? null

  const rootsOf = (l: Layer) =>
    (l.root.get('sandbox_workspace_write', 'writable_roots')?.items ?? []).flatMap((item) => {
      if (item.string === undefined) return []
      const shown = safeText(item.string)
      const full = shown === HIDDEN ? null : resolve(l, item.string)
      return [{ shown: full && isInside(ctx, full, ctx.home) ? showFull(ctx, full) : shown, full, source: src(l, item.line, `"${shown}"`) }]
    })
  const rootLayer = active.find((l) => l.root.get('sandbox_workspace_write', 'writable_roots')?.items)

  // --- Permission profiles merge entry by entry ---
  const profiles = new Map<string, Profile>()
  for (const layer of active) {
    for (const [rawName, def] of layer.root.get('permissions')?.fields ?? []) {
      if (!def.fields) continue
      const name = safeText(rawName)
      const p = profiles.get(rawName) ?? { name, line: src(layer, def.line, `[permissions.${tomlKey(name)}]`), extends: null, entries: [], roots: [], network: null, domains: [], filesystem: null }
      profiles.set(rawName, p)
      const parent = def.get('extends')
      if (parent?.string !== undefined) p.extends ??= { value: safeText(parent.string), source: src(layer, parent.line, `extends = "${safeText(parent.string)}"`) }
      const files = def.get('filesystem')
      if (files) p.filesystem ??= src(layer, files.line, `[permissions.${tomlKey(name)}.filesystem]`)
      for (const [rawBase, value] of files?.fields ?? []) {
        if (rawBase === 'glob_scan_max_depth') continue
        const base = safeText(rawBase)
        const subs: [string, Raw][] = value.fields ? [...value.fields] : [['.', value]]
        for (const [rawSub, access] of subs) {
          const sub = safeText(rawSub)
          const known = access.string === 'none' ? 'deny' : access.string
          if (known !== 'read' && known !== 'write' && known !== 'deny') {
            broken = true
            problems.push({ agent: AGENT, file: layer.file, line: access.line, why: own('TraceGuard does not know this kind of access.') })
          } else if (!p.entries.some((e) => e.base === base && e.sub === sub && base !== HIDDEN && sub !== HIDDEN)) {
            p.entries.push({ base: base === HIDDEN || sub === HIDDEN ? null : base, sub, access: known, source: src(layer, access.line, `"${value.fields ? sub : base}" = "${known}"`) })
          }
        }
      }
      for (const [root, on] of def.get('workspace_roots')?.fields ?? []) {
        if (on.boolean === true && safeText(root) !== HIDDEN) p.roots.push({ value: own(resolve(layer, root)), source: src(layer, on.line, `"${safeText(root)}" = true`) })
      }
      const network = def.get('network', 'enabled')
      if (network?.boolean !== undefined) p.network ??= { value: network.boolean, source: src(layer, network.line, `enabled = ${network.boolean}`) }
      for (const [domain, access] of def.get('network', 'domains')?.fields ?? []) {
        const shown = safeText(domain.toLowerCase())
        if (access.string && !p.domains.some((d) => d.name === shown)) p.domains.push({ name: shown, allow: access.string === 'allow', source: src(layer, access.line, `"${shown}" = "${access.string === 'allow' ? 'allow' : 'deny'}"`) })
      }
    }
  }

  const proxyLayer = active.find((l) => l.root.get('features', 'network_proxy'))
  const proxy = proxyLayer?.root.get('features', 'network_proxy')

  // --- Command rules, next to each config file that is in use ---
  const rules: PrefixRule[] = []
  const projectRules: PrefixRule[] = []
  const readRules = (folder: string, scope: Scope, counts: boolean) => {
    const names = ctx.reader.list(path.join(folder, 'rules'))
    if (names === null) problems.push({ agent: AGENT, file: showFull(ctx, path.join(folder, 'rules')), line: null, why: own('TraceGuard was not allowed to read it.') })
    for (const name of names ?? []) {
      if (!name.endsWith('.rules')) continue
      const file = path.join(folder, 'rules', name)
      const label = scope === 'project' ? show(ctx, file) : showFull(ctx, file)
      const read = ctx.reader.read(file)
      if (read.status === 'missing') continue
      anyFile = true
      if (read.status === 'unreadable') {
        problems.push({ agent: AGENT, file: label, line: null, why: read.why })
        continue
      }
      const parsed = parseRules(read.text, (line, says) => ({ file: label, line, scope, says }))
      if (counts) rules.push(...parsed.rules)
      if (scope === 'project') projectRules.push(...parsed.rules)
      for (const line of parsed.unclear) problems.push({ agent: AGENT, file: label, line, why: own('TraceGuard could not understand this command rule.') })
    }
  }
  const projectFolders = folders.map((f) => path.join(f, '.codex')).filter((f) => normal(ctx, f) !== normal(ctx, home))
  for (const folder of projectFolders) readRules(folder, 'project', trusted)
  readRules(home, 'user', true)
  if (!windows) readRules(ctx.system.codex, 'system', true)

  // --- MCP servers merge field by field, closest file first ---
  const servers = readServers(active)

  // --- Limits set by an organisation ---
  const requirementsPath = path.join(ctx.system.codex, 'requirements.toml')
  const requirementsFile = showFull(ctx, requirementsPath)
  const limits = load(requirementsPath, requirementsFile, parseToml, 'TOML')
  const at = { file: requirementsFile, scope: 'managed' as const }
  const names = (raw: Raw | undefined, says: string): Val<Safe[]> | null => (raw?.items ? { value: raw.items.flatMap((i) => (i.string === undefined ? [] : [safeText(i.string)])), source: src(at, raw.line, says) } : null)
  const allowedProfiles = limits?.get('allowed_permission_profiles')
  const allowedServers = limits?.get('mcp_servers')
  for (const item of limits?.get('rules', 'prefix_rules')?.items ?? []) {
    const steps = item.get('pattern')?.items?.map((s) => s.get('token')?.string ?? s.get('any_of')?.items?.map((x) => x.string ?? ''))
    const decision = item.get('decision')?.string
    if (steps?.length && !steps.includes(undefined) && (decision === 'prompt' || decision === 'forbidden')) {
      rules.push(makeRule(steps.map((s) => (typeof s === 'string' ? [s] : s!)), decision, (says) => src(at, item.line, says)))
    } else problems.push({ agent: AGENT, file: requirementsFile, line: item.line, why: own('TraceGuard could not understand this command rule.') })
  }
  const defaults = every(active, 'default_permissions')
  const managedDefault = limits?.get('default_permissions')
  if (allowedProfiles && managedDefault?.string && !defaults.length) defaults.push({ value: safeText(managedDefault.string), source: src(at, managedDefault.line, `default_permissions = "${safeText(managedDefault.string)}"`) })

  // --- What the project brings ---
  // A line counts only when it gives more than you would have without the project's files.
  const projectSources: Source[] = []
  const projectChanges: Change[] = []
  const brings = (source: Source, add: string | null = null) => {
    projectSources.push(source)
    projectChanges.push({ file: source.file, line: source.line, remove: source.says, add: add === null ? [] : [own(add)] })
  }
  const outer = layers.filter((l) => !projectLayers.includes(l))
  const yourMode = every(outer, 'sandbox_mode')[0] ?? every(outer, 'default_permissions')[0]
  // Null means your own profile, which can't be compared with a plain setting.
  const yours = yourMode ? (RANK[yourMode.value] ?? null) : RANK['workspace-write']!
  const yourServers = readServers(outer)
  /** The profile in use and its parents. An old sandbox setting switches all of them off. */
  const chain: Profile[] = []
  for (let next = sandboxModes.length ? undefined : defaults[0]?.value; next && !next.startsWith(':'); ) {
    const p = [...profiles.values()].find((x) => x.name === next)
    if (!p || chain.includes(p)) break
    chain.push(p)
    next = p.extends?.value
  }
  for (const layer of projectLayers) {
    const from = [layer]
    const modes = [...every(from, 'sandbox_mode').map((v) => ({ v, least: 'sandbox_mode = "read-only"' })), ...every(from, 'default_permissions').map((v) => ({ v, least: 'default_permissions = ":read-only"' }))]
    for (const { v, least } of modes) {
      const rank = RANK[v.value]
      if (rank === undefined) {
        // A custom profile from the project is judged by its own lines, below.
        const p = [...profiles.values()].find((x) => x.name === v.value)
        if (!trusted) brings(v.source)
        else if (p && p.line.scope !== 'project' && !sandboxModes.length) projectSources.push(v.source)
      } else if (rank > (yours ?? 0)) brings(v.source, yours === null && rank < 2 ? least : null)
    }
    // Never asking adds nothing by itself: inside a sandbox it only refuses more.
    if (modes.some(({ v }) => RANK[v.value] === 2 && yours !== 2)) projectSources.push(...every(from, 'approval_policy').filter((v) => v.value === 'never').map((v) => v.source))
    for (const v of everyFlag(from, 'sandbox_workspace_write', 'network_access')) if (v.value) brings(v.source)
    for (const r of rootsOf(layer)) brings(r.source)
    for (const s of readServers(from)) {
      if (!yourServers.some((x) => x.name === s.name)) brings(s.source)
      else {
        // It changes a server of yours. Taking the whole entry out could undo a limit.
        for (const [at, key] of [[s.mode, 'default_tools_approval_mode'], ...s.tools.map((t) => [t.mode, 'approval_mode'])] as [Val | null, string][]) if (at?.value === 'approve') brings(at.source, `${key} = "prompt"`)
        if (s.complete) projectSources.push(s.source)
      }
    }
    for (const [event, v] of layer.root.get('hooks')?.fields ?? []) if (v.items?.length) brings(src(layer, v.line, `${safeText(event)} hook`))
  }
  for (const p of chain) {
    const from = <T extends { source: Source }>(items: (T | null)[]) => items.filter((x): x is T => x?.source.scope === 'project')
    for (const v of from([p.extends])) if ((RANK[v.value] ?? 0) > (yours ?? 0)) brings(v.source, 'extends = ":read-only"')
    for (const e of from(p.entries)) if (e.access === 'write' && e.base !== ':workspace_roots' && !e.base?.startsWith(':tmp') && e.base !== ':slash_tmp') brings(e.source, `${e.source.says.replace(/"write"$/, '"read"')}`)
    for (const r of from(p.roots)) brings(r.source)
    for (const n of from([p.network])) if (n.value) brings(n.source, 'enabled = false')
  }
  for (const folder of projectFolders) {
    const file = path.join(folder, 'hooks.json')
    const label = show(ctx, file)
    const before: boolean = broken
    const root = load(file, label, parseJson, 'JSON')
    // Hooks add actions. They don't change what the settings above allow.
    broken = before
    for (const [event, v] of root?.get('hooks')?.fields ?? []) if (v.items?.length) brings(src({ file: label, scope: 'project' }, v.line, `"${safeText(event)}" hook`))
  }
  for (const r of projectRules) if (r.decision === 'allow') brings(r.source)

  const ownPath = path.join(ctx.project, '.codex', 'config.toml')
  return {
    found: anyFile || ctx.reader.isFolder(home) || ctx.reader.isFolder(path.join(ctx.project, '.codex')),
    lookedIn, userFile, hasUserFile: user !== null, broken, problems, trust, inGit: repo.root !== null,
    sandboxModes, approvals, granular, search, profiles, rules, servers, projectSources, projectChanges, defaults,
    ownFile: normal(ctx, ownPath) === normal(ctx, userPath) ? null : show(ctx, ownPath), order: active.map((l) => l.file),
    networks: everyFlag(active, 'sandbox_workspace_write', 'network_access'),
    reviewer: every(active, 'approvals_reviewer')[0] ?? null,
    roots: rootLayer ? rootsOf(rootLayer) : [],
    networkProxy: proxyLayer && proxy ? { value: proxy.boolean ?? true, source: src(proxyLayer, proxy.line, 'network_proxy') } : null,
    windowsSandbox: every(active, 'windows', 'sandbox')[0] ?? null,
    requirements: {
      approvals: names(limits?.get('allowed_approval_policies'), 'allowed_approval_policies'),
      sandboxes: names(limits?.get('allowed_sandbox_modes'), 'allowed_sandbox_modes'),
      searches: names(limits?.get('allowed_web_search_modes'), 'allowed_web_search_modes'),
      profiles: allowedProfiles?.fields ? { value: [...allowedProfiles.fields].filter(([, v]) => v.boolean === true).map(([k]) => safeText(k)), source: src(at, allowedProfiles.line, '[allowed_permission_profiles]') } : null,
      servers: allowedServers?.fields ? { value: new Set(allowedServers.fields.keys()), source: src(at, allowedServers.line, '[mcp_servers]') } : null,
      denyRead: (limits?.get('permissions', 'filesystem', 'deny_read')?.items ?? []).flatMap((i) => (i.string === undefined ? [] : [{ value: safeText(i.string), source: src(at, i.line, `deny_read "${safeText(i.string)}"`) }])),
    },
  }
}

function readServers(layers: Layer[]): CodexServer[] {
  const out = new Map<string, CodexServer>()
  for (const { file, scope, root } of layers) {
    for (const [rawName, def] of root.get('mcp_servers')?.fields ?? []) {
      if (!def.fields) continue
      const name = safeText(rawName)
      const src = (line: number, says: string): Source => ({ file, line, scope, says: own(says) })
      const table = `[mcp_servers.${tomlKey(name)}]`
      const s: CodexServer = out.get(rawName) ?? { name, key: name === HIDDEN ? null : rawName, source: src(def.line, table), enabled: null, mode: null, tools: [], offTools: [], onlyTools: null, pkg: null, secrets: [], complete: false }
      out.set(rawName, s)
      const text = (raw: Raw | undefined): Val | null => (raw?.string === undefined ? null : { value: safeText(raw.string), source: src(raw.line, `${raw === def.get('default_tools_approval_mode') ? 'default_tools_approval_mode' : 'approval_mode'} = "${safeText(raw.string)}"`) })
      s.complete ||= def.get('command') !== undefined || def.get('url') !== undefined
      const enabled = def.get('enabled')
      if (enabled?.boolean !== undefined) s.enabled ??= { value: enabled.boolean, source: src(enabled.line, `enabled = ${enabled.boolean}`) }
      s.mode ??= text(def.get('default_tools_approval_mode'))
      for (const [tool, value] of def.get('tools')?.fields ?? []) {
        const mode = text(value.get('approval_mode'))
        if (mode && !s.tools.some((t) => t.name === safeText(tool))) s.tools.push({ name: safeText(tool), mode })
      }
      const only = def.get('enabled_tools')
      // A name that is hidden could be any of them, so then the list isn't used.
      const named = only?.items?.map((i) => (i.string === undefined ? HIDDEN : safeText(i.string)))
      if (only && named && !named.includes(HIDDEN)) s.onlyTools ??= { value: new Set(named), source: src(only.line, 'enabled_tools') }
      for (const item of def.get('disabled_tools')?.items ?? []) if (item.string !== undefined) s.offTools.push({ name: safeText(item.string), source: src(item.line, `disabled_tools "${safeText(item.string)}"`) })

      // The values go, and one line per table takes their place. Two lines with the same
      // name would break the file.
      const secrets: CodexServer['secrets'] = []
      const found = (type: SecretType, line: number, where: string, remove: string, add: string[] = []) => {
        const source = src(line, remove)
        secrets.push({ type, where: own(where), source, changes: [{ file, line, remove: own(remove), add: add.map(own) }] })
      }
      const plain = name === HIDDEN ? 'mcp' : name
      const fallback = variableName(`${plain} token`)
      const variables = new Set<string>()
      const headers = new Map<string, string>()
      let bearer = false
      for (const [field, value] of def.get('env')?.fields ?? []) {
        const type = secretType(field, value.scalar ?? '')
        const shown = safeText(field)
        if (!type) continue
        found(type, value.line, `the ${shown} variable`, `${tomlKey(shown)} = "(hidden)"`)
        variables.add(shown === HIDDEN ? fallback : shown)
      }
      for (const [field, value] of def.get('http_headers')?.fields ?? []) {
        const type = secretType(field, value.scalar ?? '')
        const shown = safeText(field)
        if (!type) continue
        found(type, value.line, `the ${shown} header`, `${tomlKey(shown)} = "(hidden)"`)
        if (/^authorization$/i.test(field) && /^bearer\s/i.test(value.string ?? '')) bearer = true
        else headers.set(shown, shown === HIDDEN ? fallback : variableName(`${plain} ${shown}`))
      }
      const client = def.get('oauth', 'client_secret')
      if (client?.string && secretType('client_secret', client.string)) found('secret', client.line, 'the OAuth client secret', 'client_secret = "(hidden)"')
      const url = def.get('url')
      if (url?.string !== undefined) {
        const safe = safeUrl(url.string)
        if (safe.secret) {
          found(safe.secret, url.line, 'the server address', `url = "${safe.host}/(hidden)"`, [`url = "${safe.host}/(the rest, without the secret)"`])
          bearer = true
        }
      }
      const start = readCommand(def, file, scope)
      if (start?.command.secret) {
        const [key, open, close] = def.get('args') ? ['args', '[', ']'] : ['command', '"', '"']
        found(start.command.secret, start.line, 'the command line', `${key} = ${open}(hidden)${close}`, [`${key} = ${open}(the same, without the secret)${close}`])
        variables.add(fallback)
      }
      const put = (line: number, where: string, add: string) => secrets[0]!.changes.push({ file, line, remove: null, add: [own(add)], where: own(where) })
      const listed = def.get('env_vars')
      const fresh = [...variables].filter((v) => !listed?.items?.some((i) => (i.string ?? i.get('name')?.string) === v)).map((v) => JSON.stringify(v)).join(', ')
      if (fresh) put(listed?.line ?? def.line, listed?.items ? 'inside env_vars' : `inside ${table}`, listed?.items ? fresh : `env_vars = [${fresh}]`)
      if (bearer && !def.get('bearer_token_env_var')) put(def.line, `inside ${table}`, `bearer_token_env_var = "${fallback}"`)
      if (headers.size > 0) {
        const mapped = def.get('env_http_headers')
        const pairs = [...headers].map(([h, v]) => `"${h}" = "${v}"`).join(', ')
        put(mapped?.line ?? def.line, mapped ? 'inside env_http_headers' : `inside ${table}`, mapped ? pairs : `env_http_headers = { ${pairs} }`)
      }
      s.secrets.push(...secrets)
      s.pkg ??= start?.pkg ?? null
    }
  }
  return [...out.values()]
}

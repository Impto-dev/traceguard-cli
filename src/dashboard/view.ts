// Works out what to show. No page access here, so it can be tested on its own.
import type { AgentId, Change, Finding, Fix, Grant, Report } from '../model.ts'

export const joinWords = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)
export const GUESS = 'This access is a best guess. No setting says it for certain.'
export const place = (s: { file: string; line: number | null }) => (s.line === null ? s.file : `${s.file}, line ${s.line}`)

export interface ReportView {
  phrases: { text: string; finding: Finding }[]
  rest: Finding[]
  /** "3 smaller things", unless a high risk is among them. */
  restTitle: string
}

export function reportView(report: Report): ReportView {
  const phrases = (report.headline?.phrases ?? []).flatMap((p) => {
    const finding = report.findings.find((f) => f.id === p.finding)
    return finding ? [{ text: p.text as string, finding }] : []
  })
  const rest = report.findings.filter((f) => !phrases.some((p) => p.finding === f))
  const smaller = rest.every((f) => f.level === 'medium') && phrases.some((p) => p.finding.level === 'high')
  return { phrases, rest, restTitle: `${rest.length} ${smaller ? 'smaller' : 'more'} ${rest.length === 1 ? 'thing' : 'things'}` }
}

/** Changes grouped by where they go, so a place is named once. */
export function byPlace(changes: Change[]): { where: string; remove: string[]; add: string[] }[] {
  const out: { where: string; remove: string[]; add: string[] }[] = []
  for (const c of changes) {
    const where = `${place(c)}${c.where ? `, ${c.where}` : ''}`
    let group = out.find((g) => g.where === where)
    if (!group) out.push((group = { where, remove: [], add: [] }))
    if (c.remove) group.remove.push(c.remove)
    group.add.push(...c.add)
  }
  return out
}

/** One new setting copies as just that. Anything else copies as steps, so no file is missed. */
export function copyText(fix: Fix): string {
  const groups = byPlace(fix.changes)
  const only = groups[0]
  if (groups.length === 1 && only && only.add.length > 0) return only.add.join(only.where.includes('.json') ? ',\n' : '\n')
  return groups.map((g) => [g.where, ...g.remove.map((l) => `- ${l}`), ...g.add.map((l) => `+ ${l}`)].join('\n')).join('\n\n')
}

export type State = Grant['decision'] | 'none'
export const WORDS: Record<State, string> = { allow: 'Allowed', ask: 'Asks first', deny: 'Blocked', unknown: "Can't tell", none: 'Not connected' }

export interface Cell {
  agent: AgentId
  state: State
  red: boolean
  reason: string
  grant: Grant | null
}
export interface Row {
  key: string
  label: string
  /** The end of the label, when it is a path, command or name taken from a config. */
  code: string | null
  cells: Cell[]
}
export interface Group {
  title: string
  rows: Row[]
}

const LABELS: Record<string, string> = {
  'file:read:Project files': 'Read project files',
  'file:write:Project files': 'Edit project files',
  'file:read:Files outside the project': 'Read files outside the project',
  'file:write:Files outside the project': 'Edit files outside the project',
  'command:run:Any shell command': 'Any shell command',
  'network:send:Any website': 'Any website',
  'network:read:Web search': 'Web search',
}

export function accessTable(report: Report): Group[] {
  const agents = report.agents.filter((a) => a.found)
  const risky = new Set(report.findings.flatMap((f) => f.grants))
  const find = (agent: AgentId, key: string) => report.grants.find((g) => g.agent === agent && `${g.kind}:${g.action}:${g.target}` === key)

  const cell = (agent: { id: AgentId; name: string }, key: string, sample: Grant): Cell => {
    const own = find(agent.id, key)
    if (own) return { agent: agent.id, state: own.decision, red: risky.has(own.id), reason: own.reason, grant: own }
    if (sample.kind === 'mcp') {
      const server = sample.target.includes(': ') ? find(agent.id, `mcp:use:${sample.target.split(': ')[0]}`) : undefined
      if (server) return { agent: agent.id, state: server.decision, red: risky.has(server.id), reason: `There is no rule for this tool, so it follows the server. ${server.reason}`, grant: server }
      if (report.problems.some((p) => p.agent === agent.id)) return { agent: agent.id, state: 'unknown', red: false, reason: 'A file could not be read, and this server might be in it.', grant: null }
      return { agent: agent.id, state: 'none', red: false, reason: `${agent.name} has no settings for this server.`, grant: null }
    }
    // Nothing names this one, so the wider row decides.
    const outside = /^(~|\/|[A-Za-z]:|\.\.\/)/.test(sample.target)
    const wider = sample.kind === 'command' ? 'command:run:Any shell command' : sample.kind === 'network' ? 'network:send:Any website' : `file:${sample.action}:${outside ? 'Files outside the project' : 'Project files'}`
    const from = find(agent.id, wider)
    if (!from) return { agent: agent.id, state: 'unknown', red: false, reason: 'TraceGuard found no setting for this.', grant: null }
    return { agent: agent.id, state: from.decision, red: risky.has(from.id), reason: `${agent.name} has no rule for this one, so it follows "${LABELS[wider]}". ${from.reason}`, grant: from }
  }

  const rows = new Map<string, Row & { kind: Grant['kind'] }>()
  for (const g of report.grants) {
    const key = `${g.kind}:${g.action}:${g.target}`
    if (rows.has(key)) continue
    const plain = LABELS[key]
    const label = plain ?? (g.kind === 'file' && g.action === 'write' ? `Edit ${g.target}` : g.target)
    rows.set(key, { key, kind: g.kind, label, code: plain === undefined ? g.target : null, cells: agents.map((a) => cell(a, key, g)) })
  }
  const pick = (...kinds: Grant['kind'][]) => [...rows.values()].filter((r) => kinds.includes(r.kind)).sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind)).map(({ kind: _, ...row }) => row)
  return [
    { title: 'Files', rows: pick('file', 'secret') },
    { title: 'Commands and network', rows: pick('command', 'network') },
    { title: 'MCP servers', rows: pick('mcp').sort((a, b) => a.label.localeCompare(b.label)) },
  ].filter((g) => g.rows.length > 0)
}

export function filterTable(groups: Group[], search: string, withoutAsking: boolean): Group[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  return groups
    .map((g) => ({ ...g, rows: g.rows.filter((r) => words.every((w) => r.label.toLowerCase().includes(w)) && (!withoutAsking || r.cells.some((c) => c.state === 'allow'))) }))
    .filter((g) => g.rows.length > 0)
}

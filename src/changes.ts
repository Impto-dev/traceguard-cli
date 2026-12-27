// What changed between a report saved earlier and a new scan.
import { grantProblems, SCHEMA_VERSION, type AgentId, type Finding, type Grant, type Report, type Source } from './model.ts'
import type { Reader } from './reader.ts'
import { joinWords, nameOf, place, writer, type TextOptions } from './terminal.ts'

export type Direction = 'more' | 'less' | 'unclear'
export interface AccessChange {
  agent: AgentId
  name: string
  direction: Direction
  was: string
  now: string
  /** Why it is like this now. */
  reason: string
  /** Settings that had a say and are no longer in the files, and the other way round. */
  gone: Source[]
  added: Source[]
  /** What decides it now, for when no line was seen to come or go. */
  sources: Source[]
}
export interface Changes {
  before: Report
  after: Report
  access: AccessChange[]
  newRisks: Finding[]
  goneRisks: Finding[]
}

// --- Reading a saved report ---
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const isText = (v: unknown) => typeof v === 'string'
const isSource = (v: unknown) => isObject(v) && isText(v.file) && isText(v.says) && (v.line === null || typeof v.line === 'number')
const isListOf = (v: unknown, test: (item: unknown) => boolean) => Array.isArray(v) && v.every(test)

/** Returns the report, or what is wrong. The message never repeats the file or its path. */
export function readSaved(reader: Reader, file: string): Report | string {
  const read = reader.read(file, true)
  if (read.status === 'missing') return "TraceGuard can't find that saved report."
  if (read.status === 'unreadable') return `TraceGuard can't open that saved report. ${read.why}`
  let r: unknown
  try {
    r = JSON.parse(read.text)
  } catch {
    // The parser's own message would quote the file.
    r = null
  }
  const ok =
    isObject(r) && r.schemaVersion === SCHEMA_VERSION && isText(r.project) && isText(r.scannedAt) && isObject(r.tool) && isText(r.tool.version) &&
    isListOf(r.agents, (a) => isObject(a) && isText(a.id) && isText(a.name) && typeof a.found === 'boolean') &&
    isListOf(r.grants, (g) => isObject(g) && isListOf(g.sources, isSource) && grantProblems(g).length === 0) &&
    isListOf(r.findings, (f) => isObject(f) && isText(f.id) && isText(f.agent) && isText(f.title) && isListOf(f.sources, isSource)) &&
    isListOf(r.problems, isObject)
  return ok ? (r as unknown as Report) : "That file isn't a report this version of TraceGuard can read. Save one with: traceguard-cli scan --json > before.json"
}

// --- Comparing ---
const HIDDEN_COMMAND = /^\(hidden command: (.*), line \d+\)$/
const keyOf = (g: Grant) => `${g.kind}:${g.action}:${g.target}`

/** The row that decides about something a report doesn't list by name. */
function wider(g: Grant): string {
  if (g.kind === 'command') return 'command:run:Any shell command'
  if (g.kind === 'network') return 'network:send:Any website'
  if (g.kind === 'mcp') return `mcp:use:${g.target.split(': ')[0]}`
  const outside = g.kind === 'secret' ? g.target !== '.env' : /^(~|\/|\\\\|[a-z]:|\.\.[\\/])/i.test(g.target)
  return `file:${g.action}:${outside ? 'Files outside the project' : 'Project files'}`
}

const level = (g: Grant | undefined) => (!g || g.decision === 'deny' ? 0 : g.decision === 'ask' ? 1 : g.sandboxed ? 2 : 3)
const words = (g: Grant | undefined) => (!g ? 'not connected' : { allow: g.sandboxed ? 'allowed inside its sandbox' : 'allowed', ask: 'asks first', deny: 'blocked', unknown: "can't tell" }[g.decision])
/** Lines that appear nowhere in the other report. A line that only stopped mattering was not removed. */
const missing = (from: readonly Source[], other: Report, id: AgentId) => from.filter((s) => !other.grants.some((g) => g.agent === id && g.sources.some((o) => o.file === s.file && o.says === s.says)))

export function compare(before: Report, after: Report): Changes {
  const access: AccessChange[] = []
  const covered = (r: Report, id: AgentId) => r.agents.some((a) => a.id === id && a.found)
  // An agent that is new or gone gets one line, not a list of everything.
  for (const { id } of after.agents.filter((a) => covered(before, a.id) && covered(after, a.id))) {
    const rows = (r: Report) => new Map(r.grants.filter((g) => g.agent === id && !HIDDEN_COMMAND.test(g.target)).map((g) => [keyOf(g), g]))
    const [old, fresh] = [rows(before), rows(after)]
    for (const [key, row] of new Map([...old, ...fresh])) {
      const was = old.get(key) ?? old.get(wider(row))
      const now = fresh.get(key) ?? fresh.get(wider(row))
      const unclear = was?.decision === 'unknown' || now?.decision === 'unknown'
      if (unclear ? was?.decision === now?.decision : level(was) === level(now)) continue
      access.push({
        agent: id, name: nameOf(row), direction: unclear ? 'unclear' : level(now) > level(was) ? 'more' : 'less', was: words(was), now: words(now),
        reason: now?.reason ?? 'This server is no longer in the settings.', gone: missing(was?.sources ?? [], after, id), added: missing(now?.sources ?? [], before, id), sources: now?.sources ?? [],
      })
    }
    // Hidden commands are only known by their file, so TraceGuard can count them but not match them up.
    const hidden = (r: Report) => {
      const files = new Map<string, Grant[]>()
      for (const g of r.grants.filter((x) => x.agent === id)) {
        const file = HIDDEN_COMMAND.exec(g.target)?.[1]
        if (file !== undefined) files.set(file, [...(files.get(file) ?? []), g])
      }
      return files
    }
    const [oldHidden, newHidden] = [hidden(before), hidden(after)]
    const tally = (list: Grant[] = []) => joinWords(['allow', 'ask', 'deny', 'unknown'].flatMap((d) => {
      const some = list.filter((g) => g.decision === d)
      return some.length ? [`${some.length} ${words(some[0])}`] : []
    })) || 'none'
    for (const file of new Set([...oldHidden.keys(), ...newHidden.keys()])) {
      const [was, now] = [tally(oldHidden.get(file)), tally(newHidden.get(file))]
      if (was !== now) access.push({ agent: id, name: `Hidden commands in ${file}`, direction: 'unclear', was, now, reason: 'They look like they hold a secret, so TraceGuard can count them but not compare them.', gone: [], added: [], sources: [] })
    }
  }
  const has = (r: Report, f: Finding) => r.findings.some((x) => x.id === f.id)
  return { before, after, access, newRisks: after.findings.filter((f) => !has(before, f)), goneRisks: before.findings.filter((f) => !has(after, f)) }
}

// --- Showing it ---
export function compareText({ before, after, access, newRisks, goneRisks }: Changes, options: TextOptions): string {
  const { out, say, bold, red, green, dim } = writer(options)
  const when = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(before.scannedAt)
  const found = (r: Report, id: string) => r.agents.find((a) => a.id === id)?.found
  const joined = after.agents.filter((a) => a.found && !found(before, a.id))
  const left = before.agents.filter((a) => a.found && !found(after, a.id))
  const of = (d: Direction) => access.filter((c) => c.direction === d)
  const who = (list: AccessChange[]) => joinWords(after.agents.filter((a) => list.some((c) => c.agent === a.id)).map((a) => a.name))

  say('TraceGuard', 0, bold)
  say(`${after.project}, compared with the report saved ${when ? `on ${when[1]} at ${when[2]} UTC` : 'earlier'}`, 0, dim)
  say()
  if (of('more').length > 0) say(`${who(of('more'))} can do more than before.`, 0, bold)
  else if (newRisks.length > 0) say(`${newRisks.length === 1 ? '1 new risk' : `${newRisks.length} new risks`} since then.`, 0, bold)
  else if (joined.length > 0) say(`${joinWords(joined.map((a) => a.name))} ${joined.length === 1 ? 'is' : 'are'} new here.`, 0, bold)
  else if (of('unclear').length > 0) say("Something changed, but TraceGuard can't tell if it gives more access.", 0, bold)
  else if (of('less').length > 0) say(`${who(of('less'))} can do less than before.`, 0, bold)
  else if (goneRisks.length > 0 || left.length > 0) say('Less to worry about than before.', 0, bold)
  else say('Nothing changed in the access TraceGuard can see.', 0, bold)
  if (before.tool.version !== after.tool.version) say(`The saved report is from TraceGuard ${before.tool.version} and this is ${after.tool.version}. Some differences may come from TraceGuard itself.`)
  for (const a of joined) say(before.agents.some((b) => b.id === a.id) ? `${a.name} was not found before. Scan to see everything it can do.` : `The saved report is too old to cover ${a.name}. Scan to see everything it can do.`)
  for (const a of left) say(`${a.name} was found before, but not now.`)

  const risks = (title: string, list: Finding[], style: (t: string) => string, where: boolean) => {
    if (list.length === 0) return
    say()
    say(`${title} (${list.length})`, 0, bold)
    for (const f of list) {
      say(`- ${f.title}`, 2, style)
      if (where) for (const s of f.sources) say(`${place(s)}: ${s.says}`, 4)
    }
  }
  const section = (title: string, list: AccessChange[]) => {
    if (list.length === 0) return
    say()
    say(`${title} (${list.length})`, 0, bold)
    for (const agent of after.agents) {
      // Things that changed for the same reason are listed together.
      const groups = new Map<string, AccessChange[]>()
      for (const c of list.filter((x) => x.agent === agent.id)) {
        const key = JSON.stringify([c.reason, c.gone, c.added, c.sources])
        groups.set(key, [...(groups.get(key) ?? []), c])
      }
      if (groups.size === 0) continue
      say()
      say(agent.name, 2)
      for (const [i, group] of [...groups.values()].entries()) {
        if (i > 0) say()
        for (const c of group) say(`${c.name}: was ${c.was}, now ${c.now}`, 4)
        const { reason, gone, added, sources } = group[0]!
        say(reason, 6, dim)
        for (const s of gone) say(`- ${place(s)}: ${s.says}`, 6, red)
        for (const s of added) say(`+ ${place(s)}: ${s.says}`, 6, green)
        if (gone.length + added.length === 0) for (const s of sources) say(`${place(s)}: ${s.says}`, 6)
      }
    }
  }
  risks('New risks', newRisks, red, true)
  section('More access', of('more'))
  section("Can't tell", of('unclear'))
  section('Less access', of('less'))
  risks('Risks that are gone', goneRisks, (t) => t, false)
  if (after.problems.length > 0) {
    say()
    say('Could not read', 0, bold)
    for (const p of after.problems) say(`${place(p)}: ${p.why}`, 2)
  }
  say()
  say('This compares settings, not what an agent did. It misses what a scan misses, and changes inside hidden values.', 0, dim)
  return `${out.join('\n')}\n`
}

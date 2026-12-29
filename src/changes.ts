// What changed between a report saved earlier and a new scan. The page uses this too, so it only works on data.
import { grantProblems, SCHEMA_VERSION, TEMP_FOLDER, type AgentId, type Finding, type Grant, type Report, type Source } from './model.ts'
import { visible } from './safe.ts'
import { joinWords, nameOf } from './words.ts'

export type Direction = 'more' | 'less' | 'unclear'
export interface Side {
  /** Null when it stands for several things at once. */
  state: Grant['decision'] | 'none' | null
  sandboxed: boolean
  text: string
}
export interface AccessChange {
  agent: AgentId
  name: string
  direction: Direction
  was: Side
  now: Side
  /** The rows of the new report that decide this. */
  grants: string[]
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

export const NOT_A_REPORT = "That file isn't a report this version of TraceGuard can read."

/** Null when the text isn't a report. */
export function parseSaved(text: string): Report | null {
  let r: unknown
  try {
    // Someone may have edited the file, so marks that disguise text go here too.
    r = JSON.parse(text, (_, v: unknown) => (typeof v === 'string' ? visible(v) : v))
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
  return ok ? (r as unknown as Report) : null
}

// --- Comparing ---
const HIDDEN_COMMAND = /^\(hidden command: (.*), line \d+\)$/
const keyOf = (g: Grant) => `${g.kind}:${g.action}:${g.target}`

/** The row that decides about something a report doesn't list by name. */
function wider(g: Grant): string {
  if (g.kind === 'command') return 'command:run:Any shell command'
  if (g.kind === 'network') return 'network:send:Any website'
  if (g.kind === 'mcp') return `mcp:use:${g.target.split(': ')[0]}`
  const outside = g.kind === 'secret' ? g.target !== '.env' : g.target === TEMP_FOLDER || /^(~|\/|\\\\|[a-z]:|\.\.[\\/])/i.test(g.target)
  return `file:${g.action}:${outside ? 'Files outside the project' : 'Project files'}`
}

const level = (g: Grant | undefined) => (!g || g.decision === 'deny' ? 0 : g.decision === 'ask' ? 1 : g.sandboxed ? 2 : 3)
const words = (g: Grant | undefined) => (!g ? 'not connected' : { allow: g.sandboxed ? 'allowed inside its sandbox' : 'allowed', ask: 'asks first', deny: 'blocked', unknown: "can't tell" }[g.decision])
const side = (g: Grant | undefined): Side => ({ state: g?.decision ?? 'none', sandboxed: g?.decision === 'allow' && g.sandboxed, text: words(g) })
const several = (text: string): Side => ({ state: null, sandboxed: false, text })
/** Lines that appear nowhere in the other report. A line that only stopped mattering was not removed. */
const missing = (from: readonly Source[], other: Report, id: AgentId) => from.filter((s) => !other.grants.some((g) => g.agent === id && g.sources.some((o) => o.file === s.file && o.says === s.says)))

const settingOf = (s: Source) => /^"?([\w.-]+)"?\s*[:=]\s/.exec(s.says)?.[1]
/**
 * The lines that really came or went. A report only lists lines that decide something, so a line can
 * vanish from it because another one now outranks it. Those are not called new or gone.
 */
function moved(was: Grant | undefined, now: Grant | undefined, before: Report, after: Report, id: AgentId) {
  if (was?.decision === 'unknown' || now?.decision === 'unknown') return { gone: [], added: [] }
  const [old, fresh] = [was?.sources ?? [], now?.sources ?? []]
  // A setting such as "defaultMode" counts when its value changed, or when nothing at all was set on the other side.
  const sure = (other: readonly Source[]) => (s: Source) => {
    const name = settingOf(s)
    return name === undefined || other.length === 0 || other.some((o) => o.file === s.file && settingOf(o) === name)
  }
  const gone = missing(old, after, id).filter(sure(fresh))
  const added = missing(fresh, before, id).filter(sure(old))
  // A stricter rule hides a looser one, so only the stricter side is certain. A changed setting has both.
  const rules = (list: Source[]) => list.some((s) => settingOf(s) === undefined)
  const settings = (list: Source[]) => list.filter((s) => settingOf(s) !== undefined)
  if (rules(gone) && rules(added)) return level(now) > level(was) ? { gone, added: settings(added) } : { gone: settings(gone), added }
  return { gone, added }
}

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
        agent: id, name: nameOf(row), direction: unclear ? 'unclear' : level(now) > level(was) ? 'more' : 'less', was: side(was), now: side(now), grants: now ? [now.id] : [],
        reason: now?.reason ?? 'This server is no longer in the settings.', ...moved(was, now, before, after, id), sources: now?.sources ?? [],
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
      if (was !== now) access.push({ agent: id, name: `Hidden commands in ${file}`, direction: 'unclear', was: several(was), now: several(now), grants: [], reason: 'They look like they hold a secret, so TraceGuard can count them but not compare them.', gone: [], added: [], sources: [] })
    }
  }
  const has = (r: Report, f: Finding) => r.findings.some((x) => x.id === f.id)
  return { before, after, access, newRisks: after.findings.filter((f) => !has(before, f)), goneRisks: before.findings.filter((f) => !has(after, f)) }
}

/** New risks that the list of extra access doesn't already show. It only shows a risk for what is allowed now. */
export const otherRisks = ({ access, newRisks }: Changes) => newRisks.filter((f) => !f.grants.some((id) => access.some((c) => c.direction === 'more' && c.now.state === 'allow' && c.grants.includes(id))))
/** Not clear, but not more either: it was already fully allowed, or it is blocked or gone now. */
export const notMore = ({ direction, was, now }: AccessChange) =>
  direction === 'unclear' && ((was.state === 'allow' && !was.sandboxed) || now.state === 'deny' || now.state === 'none')
/** What is shown under a change, so changes that would show the same share it. */
export const marked = (c: AccessChange) => c.gone.length + c.added.length > 0
export const shownCause = (c: AccessChange) => (marked(c) ? [c.gone, c.added] : [c.reason, c.sources])

/** The main sentence, and what to know before trusting the rest. */
export function summary({ before, after, access, newRisks, goneRisks }: Changes, than = 'than before', since = 'since then'): { title: string; notes: string[] } {
  const found = (r: Report, id: string) => r.agents.find((a) => a.id === id)?.found
  const joined = after.agents.filter((a) => a.found && !found(before, a.id))
  const left = before.agents.filter((a) => a.found && !found(after, a.id))
  const who = (d: Direction) => joinWords(after.agents.filter((a) => access.some((c) => c.direction === d && c.agent === a.id)).map((a) => a.name))
  const title = who('more') ? `${who('more')} can do more ${than}.`
    : newRisks.length > 0 ? `${newRisks.length === 1 ? '1 new risk' : `${newRisks.length} new risks`} ${since}.`
    : joined.length > 0 ? `${joinWords(joined.map((a) => a.name))} ${joined.length === 1 ? 'is' : 'are'} new here.`
    : access.some((c) => c.direction === 'unclear' && !notMore(c)) ? "Something changed, but TraceGuard can't tell if it gives more access."
    : who('less') ? `${who('less')} can do less ${than}.`
    : who('unclear') ? "No extra access, but TraceGuard can't tell if there is less."
    : goneRisks.length > 0 || left.length > 0 ? `Less to worry about ${than}.`
    : 'Nothing changed in the access TraceGuard can see.'
  return {
    title,
    notes: [
      ...(before.tool.version === after.tool.version ? [] : [`The saved report is from TraceGuard ${before.tool.version} and this is ${after.tool.version}. Some differences may come from TraceGuard itself.`]),
      ...joined.map((a) => `${before.agents.some((b) => b.id === a.id) ? `${a.name} was not found before.` : `The saved report is too old to cover ${a.name}.`} The normal report shows everything it can do.`),
      ...left.map((a) => `${a.name} was found before, but not now.`),
    ],
  }
}

/** Changes with the same cause, listed together. */
export function byCause(list: AccessChange[], cause = (c: AccessChange): unknown => [c.reason, c.gone, c.added, c.sources]): AccessChange[][] {
  const groups = new Map<string, AccessChange[]>()
  for (const c of list) {
    const key = JSON.stringify([c.agent, cause(c)])
    groups.set(key, [...(groups.get(key) ?? []), c])
  }
  return [...groups.values()]
}

export const LIMITS = 'This compares settings, not what an agent did. It misses what a scan misses, and changes inside hidden values.'

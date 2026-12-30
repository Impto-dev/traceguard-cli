// What an agent did in each past session, in order. Unlike the Used tab, this shows commands and file names,
// so src/shown.ts decides what may be seen of each one.
import type { ScanContext } from './context.ts'
import type { Session, Step, Timeline } from './model.ts'
import type { AgentScan } from './adapters/types.ts'
import { secretPlaces } from './adapters/secrets.ts'
import { MOST_TIME, type Use } from './sessions.ts'
import { shownStep } from './shown.ts'
import { DAYS } from './used.ts'

/** The newest ones. More would only make the page slow. */
const MOST_SESSIONS = 20
/** In each session and group. The counts go on after this. */
const MOST_STEPS = { plain: 500, outside: 150, secret: 150, online: 150, refused: 150 }
/** In all sessions together. After this, the oldest ones lose their steps. */
const MOST_KEPT = 30_000

type Group = keyof typeof MOST_STEPS
interface Open extends Session { groups: Record<Group, (Step & { order: number })[]> }

const groupOf = (x: Step): Group => (x.outcome === 'refused' ? 'refused' : x.secret ? 'secret' : x.sends || x.kind === 'online' ? 'online' : x.outside ? 'outside' : 'plain')

/** Reads past sessions. Call it only when someone asks. */
export function timelineOf(ctx: ScanContext, scans: AgentScan[], now = new Date(), mostTime = MOST_TIME): Timeline {
  const start = performance.now()
  const since = new Date(now.getTime() - DAYS * 24 * 60 * 60 * 1000)
  const places = secretPlaces(ctx)
  const all = new Map<string, Open>()
  let kept = 0
  let order = 0
  let blind = false

  for (const scan of scans) {
    if (!scan.summary.found || !scan.usage) continue
    const agent = scan.summary.id
    const add = (use: Use, at: Date, outcome: Step['outcome'], id: string) => {
      const key = `${agent} ${id}`
      const time = at.toISOString()
      let s = all.get(key)
      if (!s) all.set(key, (s = { agent, start: time, end: time, counts: { read: 0, write: 0, command: 0, online: 0, mcp: 0 }, refused: 0, steps: [], left: 0, gaps: false, groups: { plain: [], outside: [], secret: [], online: [], refused: [] } }))
      if (time < s.start) s.start = time
      if (time > s.end) s.end = time
      if (use.kind === 'command' && use.text === null) {
        if (outcome !== 'refused') return void (s.gaps = true)
        // It is given once for each shell.
        if (use.tool === 'PowerShell') return
      }
      const step = { at: time, outcome, ...shownStep(ctx, places, use), order: order++ }
      if (outcome === 'refused') s.refused++
      else s.counts[step.kind]++
      const group = groupOf(step)
      if (s.groups[group].length >= MOST_STEPS[group]) return void s.left++
      s.groups[group].push(step)
      if (++kept > MOST_KEPT) forgetOldest()
    }
    // The agents share one time limit.
    const left = Math.max(0, mostTime - (performance.now() - start))
    const read = scan.usage.read(ctx, since, now, (use, at, sure, id) => add(use, at, sure ? 'done' : 'unclear', id), left, (use, at, id) => add(use, at, 'refused', id))
    blind ||= read.blind
  }
  const newest = byEnd()
  const sessions = newest.slice(0, MOST_SESSIONS).map(({ groups, ...s }): Session => ({
    ...s, steps: Object.values(groups).flat().sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.order - b.order)).map(({ order: _, ...step }) => step),
  }))
  return { days: DAYS, sessions, older: newest.length - sessions.length, blind }

  function byEnd(): Open[] {
    return [...all.values()].sort((a, b) => (a.end < b.end ? 1 : a.end > b.end ? -1 : 0))
  }
  /** Sessions come in any order, so the newest are only known by looking. */
  function forgetOldest(): void {
    for (const s of byEnd().reverse()) {
      if (kept <= MOST_KEPT / 2) return
      const n = Object.values(s.groups).reduce((sum, g) => sum + g.length, 0)
      s.left += n
      kept -= n
      s.groups = { plain: [], outside: [], secret: [], online: [], refused: [] }
    }
  }
}

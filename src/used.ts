// Compares what an agent may do with what it did in past sessions.
import type { AgentScan } from './adapters/types.ts'
import { programsIn } from './commands.ts'
import type { ScanContext } from './context.ts'
import type { Report, Used, UsedRow } from './model.ts'
import type { Safe } from './safe.ts'
import { MOST_TIME, type Use } from './sessions.ts'

export const DAYS = 30
/** With more programs than this, a list of rules helps nobody. */
const MOST_PROGRAMS = 8

/** Reads past sessions. Call it only when someone asks. */
export function addUsed(ctx: ScanContext, report: Report, scans: AgentScan[], now = new Date()): Report {
  const start = performance.now()
  // The agents share one time limit.
  const used = scans.filter((s) => s.summary.found && s.usage).map((s) => usedBy(ctx, s, now, Math.max(0, MOST_TIME - (performance.now() - start))))
  return { ...report, used }
}

function usedBy(ctx: ScanContext, scan: AgentScan, now: Date, mostTime: number): Used {
  const usage = scan.usage!
  const since = new Date(now.getTime() - DAYS * 24 * 60 * 60 * 1000)
  const seen = new Map<string, { times: number; last: Date }>()
  const maybe = new Set<string>()
  const programs = { Bash: new Set<Safe>(), PowerShell: new Set<Safe>() }
  const doubtful = { Bash: new Set<Safe>(), PowerShell: new Set<Safe>() }
  let commands = 0
  let anyCommand = false
  let certain = true
  const { blind, ...counted } = usage.read(ctx, since, now, (use: Use, at: Date, sure: boolean) => {
    for (const [id, ran] of usage.match(use)) {
      if (!sure || ran === 'maybe') {
        maybe.add(id)
        continue
      }
      const s = seen.get(id)
      seen.set(id, { times: (s?.times ?? 0) + 1, last: s && s.last > at ? s.last : at })
    }
    if (use.kind !== 'command') return
    anyCommand = true
    if (sure) commands++
    const names = use.text === null ? null : programsIn(use.text, use.tool)
    if (!names) return void (certain = false)
    for (const name of names.sure) (sure ? programs : doubtful)[use.tool].add(name)
    for (const name of names.maybe) doubtful[use.tool].add(name)
  }, mostTime)
  // A program that may not have run is fine to leave out only if it ran another time.
  certain &&= !blind && (['Bash', 'PowerShell'] as const).every((tool) => [...doubtful[tool]].every((name) => programs[tool].has(name)))
  const narrow = commands > 0 && certain && programs.Bash.size + programs.PowerShell.size <= MOST_PROGRAMS
    ? usage.narrow({ Bash: [...programs.Bash].sort(), PowerShell: [...programs.PowerShell].sort() }) : null

  const rows = scan.grants.filter((g) => g.decision === 'allow').map((g): UsedRow => {
    const s = seen.get(g.id)
    if (s) return { grant: g.id, answer: 'used', times: s.times, last: s.last.toISOString(), fix: g.kind === 'command' && g.target === 'Any shell command' ? narrow : null }
    // A command can open a file or a site without naming it.
    const hidden = g.kind === 'file' || g.kind === 'secret' || (g.kind === 'network' && g.action === 'send')
    if (counted.sessions === 0 || blind || maybe.has(g.id) || (hidden && anyCommand)) return { grant: g.id, answer: 'unknown', times: 0, last: null, fix: null }
    return { grant: g.id, answer: 'not-seen', times: 0, last: null, fix: usage.remove(g.id) }
  })
  return { agent: scan.summary.id, days: DAYS, ...counted, commands, programs: narrow ? [...new Set([...programs.Bash, ...programs.PowerShell])].sort() : [], rows }
}

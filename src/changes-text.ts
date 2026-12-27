// The compare command: reading a saved report and printing what changed.
import { byCause, LIMITS, NOT_A_REPORT, parseSaved, summary, type AccessChange, type Changes, type Direction } from './changes.ts'
import type { Finding, Report } from './model.ts'
import type { Reader } from './reader.ts'
import { writer, type TextOptions } from './terminal.ts'
import { place } from './words.ts'

/** Returns the report, or what is wrong. The message never repeats the file or its path. */
export function readSaved(reader: Reader, file: string): Report | string {
  const read = reader.read(file, true)
  if (read.status === 'missing') return "TraceGuard can't find that saved report."
  if (read.status === 'unreadable') return `TraceGuard can't open that saved report. ${read.why}`
  return parseSaved(read.text) ?? `${NOT_A_REPORT} Save one with: traceguard-cli scan --json > before.json`
}

export function compareText(changes: Changes, options: TextOptions): string {
  const { before, after, access, newRisks, goneRisks } = changes
  const { title, notes } = summary(changes)
  const { out, say, bold, red, green, dim } = writer(options)
  const when = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(before.scannedAt)
  const of = (d: Direction) => access.filter((c) => c.direction === d)
  say('TraceGuard', 0, bold)
  say(`${after.project}, compared with the report saved ${when ? `on ${when[1]} at ${when[2]} UTC` : 'earlier'}`, 0, dim)
  say()
  say(title, 0, bold)
  for (const note of notes) say(note)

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
      const groups = byCause(list.filter((c) => c.agent === agent.id))
      if (groups.length === 0) continue
      say()
      say(agent.name, 2)
      for (const [i, group] of groups.entries()) {
        if (i > 0) say()
        for (const c of group) say(`${c.name}: was ${c.was.text}, now ${c.now.text}`, 4)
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
  say(LIMITS, 0, dim)
  return `${out.join('\n')}\n`
}

// What past sessions used, as text.
import type { Report, Used, UsedRow } from './model.ts'
import { writer, type TextOptions } from './terminal.ts'
import { nameOf, place } from './words.ts'

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })

/** The answer in one sentence. */
export function usedTitle(used: Used, agent: string): string {
  if (used.sessions === 0) return `No ${agent} sessions found for this project in the last ${used.days} days.`
  const n = used.rows.filter((r) => r.answer === 'used').length
  return used.rows.length === 0 ? `${agent} can't do anything without asking that TraceGuard knows of.` : `${agent} used ${n} of the ${used.rows.length} things it can do without asking.`
}

/** What makes the answer less certain. */
export function usedNotes(used: Used): string[] {
  const out: string[] = []
  if (used.unreadable) out.push(`${plural(used.unreadable, 'session file')} could not be read, so something listed as not seen may have been used.`)
  if (used.unknown) out.push(`${plural(used.unknown, 'entry').replace('entrys', 'entries')} could not be understood or had no clear answer, so the counts may be too low.`)
  return out
}

export function usedText(report: Report, options: TextOptions): string {
  const { out, say, bold, red, green, dim } = writer(options)
  if (!report.used?.length) {
    say('Past sessions', 0, bold)
    say('TraceGuard can only read past Claude Code sessions for now, and Claude Code was not found.')
    return `${out.join('\n')}\n`
  }
  for (const used of report.used) {
    const agent = report.agents.find((a) => a.id === used.agent)!.name
    const nameFor = (r: UsedRow) => nameOf(report.grants.find((g) => g.id === r.grant)!)
    const list = (title: string, answer: UsedRow['answer'], line: (r: UsedRow) => string, why?: string) => {
      const rows = used.rows.filter((r) => r.answer === answer)
      if (rows.length === 0) return
      say()
      say(`${title} (${rows.length})`, 0, bold)
      if (why) say(why, 2)
      for (const r of rows) {
        say(`- ${line(r)}`, 2)
        if (!r.fix) continue
        say(`Fix: ${r.fix.title}. ${r.fix.text}`, 4)
        for (const c of r.fix.changes) {
          say(`${place(c)}${c.where ? `, ${c.where}` : ''}`, 6, dim)
          if (c.remove) say(`- ${c.remove}`, 6, red)
          for (const added of c.add) say(`+ ${added}`, 6, green)
        }
      }
    }
    say(usedTitle(used, agent), 0, bold)
    if (used.sessions > 0) say(`Last ${used.days} days, ${plural(used.sessions, `${agent} session`)} in this project.`, 0, dim)
    for (const note of usedNotes(used)) say(note)
    if (used.sessions === 0) continue
    list(`Not seen in ${used.days} days`, 'not-seen', nameFor)
    list('Used', 'used', (r) => `${nameFor(r)}: ${plural(r.times, 'time')}, last on ${day(r.last!)}`)
    list("Can't tell", 'unknown', nameFor, 'A command can do these without naming them, so a session may not show it.')
  }
  return `${out.join('\n')}\n`
}

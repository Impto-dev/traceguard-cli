// What past sessions used, as text.
import type { Report, UsedRow } from './model.ts'
import { writer, type TextOptions } from './terminal.ts'
import { nameOf, NOT_SHOWN, onDay, place, times, usedNotes, usedPeriod, usedTitle } from './words.ts'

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
    if (used.sessions > 0) say(usedPeriod(used, agent), 0, dim)
    for (const note of usedNotes(used)) say(note)
    if (used.sessions === 0) continue
    list(`Not seen in ${used.days} days`, 'not-seen', nameFor)
    list('Used', 'used', (r) => `${nameFor(r)}: ${times(r.times)}, last ${onDay(r.last!)}`)
    list("Can't tell", 'unknown', nameFor, NOT_SHOWN)
  }
  return `${out.join('\n')}\n`
}

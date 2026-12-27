// The report as text. Everything from a config file goes through visible() again,
// so nothing in it can control the terminal.
import type { Finding, Grant, Report, Source } from './model.ts'
import { visible } from './safe.ts'

export interface TextOptions {
  colour: boolean
  width: number
}

export const joinWords = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)
export const GUESS = 'This access is a best guess. No setting says it for certain.'
export const place = (s: { file: string; line: number | null }) => (s.line === null ? s.file : `${s.file}, line ${s.line}`)

/** The dashboard's names for access that no path or command names. A test keeps the two the same. */
const NAMES: Record<string, string> = {
  'file:read:Project files': 'Read project files',
  'file:write:Project files': 'Edit project files',
  'file:read:Files outside the project': 'Read files outside the project',
  'file:write:Files outside the project': 'Edit files outside the project',
  'command:run:Any shell command': 'Any shell command',
  'network:send:Any website': 'Any website',
  'network:read:Web search': 'Web search',
}
const VERBS: Record<Grant['kind'], string> = { file: 'Read', secret: 'Read', command: 'Run', network: 'Reach', mcp: 'MCP server' }
export const nameOf = (g: Grant) => NAMES[`${g.kind}:${g.action}:${g.target}`] ?? `${g.action === 'write' ? 'Edit' : VERBS[g.kind]} ${g.target}`

/** Collects lines of text. All of it is cleaned here, whatever it comes from. */
export function writer({ colour, width }: TextOptions) {
  const out: string[] = []
  const max = Math.max(30, Math.min(width, 100))
  const paint = (code: string) => (text: string) => (colour ? `\u001b[${code}m${text}\u001b[0m` : text)
  const bold = paint('1')
  const red = paint('31')
  const green = paint('32')
  const dim = paint('2')
  const same = (text: string) => text
  const say = (text = '', indent = 0, style: (t: string) => string = same) => {
    const pad = ' '.repeat(indent)
    for (const line of wrap(visible(text), max - indent)) out.push(line === '' ? '' : pad + style(line))
    if (text === '') out.push('')
  }
  return { out, say, bold, red, green, dim }
}

export function textReport(report: Report, options: TextOptions): string {
  const { out, say, bold, red, green, dim } = writer(options)
  const found = report.agents.filter((a) => a.found)

  say('TraceGuard', 0, bold)
  say(`${report.project}${found.length ? `, ${joinWords(found.map((a) => a.name))}` : ''}`, 0, dim)
  say()

  if (found.length === 0) {
    say('No agents found.', 0, bold)
    say(`TraceGuard looked for ${joinWords(report.agents.map((a) => a.name))} in:`)
    for (const file of new Set(report.agents.flatMap((a) => a.lookedIn))) say(file, 2)
    return `${out.join('\n')}\n`
  }

  if (report.headline) {
    const { before, phrases, after, why } = report.headline
    say(before + joinWords(phrases.map((p) => p.text)) + after, 0, bold)
    say(why)
    if (phrases.some((p) => report.findings.find((f) => f.id === p.finding)?.guessed)) say('Part of this is a best guess.')
  } else say('Nothing risky in the settings TraceGuard could read.', 0, bold)

  for (const [level, name] of [['high', 'High risk'], ['medium', 'Medium risk']] as const) {
    const group = report.findings.filter((f) => f.level === level)
    if (group.length === 0) continue
    say()
    say(`${name} (${group.length})`, 0, bold)
    for (const f of group) finding(f)
  }

  function finding(f: Finding) {
    say()
    say(f.title, 2, level(f))
    say(f.reason, 4)
    if (f.guessed) say(GUESS, 4)
    else if (f.sources.length === 0) say('Where: no setting says so. This is how it works by default.', 4)
    f.sources.forEach((s: Source, i) => say(`${i === 0 ? 'Where:' : '      '} ${place(s)}: ${s.says}`, 4))
    say(`Fix: ${f.fix.title}. ${f.fix.text}`, 4)
    let last = ''
    for (const c of f.fix.changes) {
      const where = `${place(c)}${c.where ? `, ${c.where}` : ''}`
      if (where !== last) say(where, 6, dim)
      last = where
      if (c.remove) say(`- ${c.remove}`, 6, red)
      for (const line of c.add) say(`+ ${line}`, 6, green)
    }
  }
  function level(f: Finding) {
    return f.level === 'high' ? (t: string) => bold(red(t)) : bold
  }

  const unclear = report.grants.filter((g) => g.decision === 'unknown')
  if (unclear.length > 0) {
    say()
    say(`Can't tell (${unclear.length})`, 0, bold)
    for (const agent of found) {
      const own = unclear.filter((g) => g.agent === agent.id)
      if (own.length === 0) continue
      say()
      say(agent.name, 2)
      for (const [i, reason] of [...new Set(own.map((g) => g.reason))].entries()) {
        if (i > 0) say()
        say(reason, 4)
        for (const g of own.filter((x) => x.reason === reason)) say(`- ${nameOf(g)}`, 4)
      }
    }
  }

  if (report.problems.length > 0) {
    say()
    say('Could not read', 0, bold)
    for (const p of report.problems) say(`${place(p)}: ${p.why}`, 2)
  }
  say()
  say("What TraceGuard can't see", 0, bold)
  for (const agent of found) {
    say(agent.name, 2)
    for (const c of report.cannotSee.filter((x) => x.agent === agent.id)) say(`- ${c.text}`, 4)
  }
  say()
  say('TraceGuard gives you visibility. It never edits your files or blocks anything.', 0, dim)
  return `${out.join('\n')}\n`
}

function wrap(text: string, width: number): string[] {
  const lead = /^ */.exec(text)![0]
  const lines: string[] = []
  let line = ''
  for (const word of text.trim().split(/ +/)) {
    if (line !== '' && line.length + 1 + word.length > width - lead.length) {
      lines.push(lead + line)
      line = word
    } else line = line === '' ? word : `${line} ${word}`
  }
  if (line !== '') lines.push(lead + line)
  return lines
}

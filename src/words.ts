// Words shared by the terminal report and the page.
import { TEMP_FOLDER, type Grant, type Used } from './model.ts'

export const joinWords = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)
export const GUESS = 'This access is a best guess. No setting says it for certain.'
export const place = (s: { file: string; line: number | null }) => (s.line === null ? s.file : `${s.file}, line ${s.line}`)

/** Access that no path or command names. */
export const LABELS: Record<string, string> = {
  'file:read:Project files': 'Read project files',
  'file:write:Project files': 'Edit project files',
  'file:read:Files outside the project': 'Read files outside the project',
  'file:write:Files outside the project': 'Edit files outside the project',
  [`file:read:${TEMP_FOLDER}`]: 'Read the Windows temp folder',
  [`file:write:${TEMP_FOLDER}`]: 'Edit the Windows temp folder',
  'command:run:Any shell command': 'Any shell command',
  'network:send:Any website': 'Any website',
  'network:read:Web search': 'Web search',
}
const VERBS: Record<Grant['kind'], string> = { file: 'Read', secret: 'Read', command: 'Run', network: 'Reach', mcp: 'MCP server' }
export const nameOf = (g: Grant) => LABELS[`${g.kind}:${g.action}:${g.target}`] ?? `${g.action === 'write' ? 'Edit' : VERBS[g.kind]} ${g.target}`

// --- What past sessions used ---
/** The agents whose past sessions TraceGuard can read. */
export const READS = new Set<string>(['claude-code', 'codex'])
export const ONLY_THESE = 'TraceGuard can only read past Claude Code and Codex sessions for now.'
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
/** The answer in one sentence. */
export function usedTitle(used: Used, agent: string): string {
  if (used.sessions === 0) return `No ${agent} sessions found for this project in the last ${used.days} days.`
  const n = used.rows.filter((r) => r.answer === 'used').length
  return used.rows.length === 0 ? `${agent} can't do anything without asking that TraceGuard knows of.` : `${agent} used ${n} of the ${used.rows.length} things it can do without asking.`
}

/** What makes the answer less certain. */
export function usedNotes(used: Used): string[] {
  const out: string[] = []
  if (used.unreadable) out.push(`${plural(used.unreadable, 'session file')} could not be read, so anything it didn't see is listed as "Can't tell".`)
  if (used.unknown) out.push(`${plural(used.unknown, 'entry').replace('entrys', 'entries')} could not be understood or had no clear answer, so the counts may be too low.`)
  return out
}
export const usedPeriod = (used: Used, agent: string) => (used.sessions === 0 ? 'Nothing to compare yet.' : `Last ${used.days} days, ${plural(used.sessions, `${agent} session`)} in this project.`)
export const NOT_SHOWN = 'A command can do these without naming them, or part of a session was unclear.'
export const times = (n: number) => plural(n, 'time')
/** "on 19 December", or "today" where the reader's own clock is known. */
export function onDay(iso: string, local = false): string {
  const date = new Date(iso)
  if (local && date.toDateString() === new Date().toDateString()) return 'today'
  return `on ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(local ? {} : { timeZone: 'UTC' }) })}`
}

// What a pull request changes, as a page for GitHub and as notes on the changed lines.
import { byCause, LIMITS, marked, notMore, otherRisks, summary, type AccessChange, type Changes, type Direction } from './changes.ts'
import type { Report, Source } from './model.ts'
import { joinWords } from './words.ts'

const LINKS = 'https://github.com/Impto-dev/traceguard-cli/blob/main/docs'
export const ASSUMES = 'This is for someone who trusts this repository and otherwise gets asked first. Their own settings can change it.'
/** GitHub refuses a page over 1 MB and shows only ten notes. */
const MAX_PAGE = 900_000
const MAX_NOTES = 10
/** GitHub cuts off long lines in a note. */
const NOTE_WIDTH = 90
/** The risk rule for settings that come with a project. */
const PROJECT_FILES = 5

export interface Where {
  /** How the top of the repository is written in a report. */
  root: string
  /** The scanned folder inside it, or an empty text. */
  folder: string
}

// --- Text from settings, which could hold anything ---
/** Markdown takes any punctuation as plain text after a backslash. */
const plain = (text: string) => text.replace(/[!-/:-@[-`{-~]/g, '\\$&')
const ticks = (text: string, least: number) => '`'.repeat(Math.max(least, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)))
const code = (text: string) => {
  const fence = ticks(text, 1)
  const pad = /^`|`$/.test(text) ? ' ' : ''
  return `${fence}${pad}${text}${pad}${fence}`
}

/** A file as the repository names it, or null when it isn't in there. */
export function inRepo(file: string, { root, folder }: Where): string | null {
  if (file.includes('(hidden)')) return null
  if (file.startsWith(`${root}/`)) return file.slice(root.length + 1)
  if (/^(~|\/|[a-z]:)/i.test(file)) return null
  return folder === '' ? file : `${folder}/${file}`
}

// --- Sentences ---
/** "Any shell command" becomes "Run any shell command", so every line says what the agent does. */
const doing = (name: string) => name.replace(/^Any shell command$/, 'Run any shell command').replace(/^Any website$/, 'Open any website').replace(/^Web search$/, 'Search the web').replace(/^MCP server /, 'Use the MCP server ')

function sentence(agent: string, c: AccessChange, many: boolean): string {
  const it = many ? 'these' : 'this'
  if (notMore(c)) return c.now.state === 'unknown' ? `This gives ${agent} no extra access, but TraceGuard can't tell if ${agent} can still do ${it}.` : `${agent} can't do ${it} now. TraceGuard couldn't tell before.`
  if (c.direction === 'unclear') return `TraceGuard can't tell if ${agent} can do more here. Before: ${c.was.text}. Now: ${c.now.text}.`
  const was = { none: 'Before, it was not connected.', deny: 'Before, it was blocked.', ask: 'Before, it had to ask.', allow: c.was.sandboxed ? 'Before, only inside its sandbox.' : 'Before, it did not have to ask.', unknown: '' }[c.was.state ?? 'unknown']
  const now = {
    allow: c.now.sandboxed ? `${agent} can now do ${it} only inside its sandbox, without asking.` : `${agent} can now do ${it} **without asking**.`,
    ask: c.direction === 'more' ? `${agent} can now do ${it}, and asks first.` : `${agent} now has to ask before it does ${it}.`,
    deny: `${agent} can no longer do ${it}.`, none: `${agent} can no longer do ${it}.`, unknown: '',
  }[c.now.state ?? 'unknown']
  return `${now} ${was}`
}

/** Changes from the same lines, split where the outcome differs. */
const outcomes = (group: AccessChange[]) => byCause(group, (c) => [c.was.text, c.now.text])
const fromRepo = (list: readonly Source[]) => list.filter((s) => s.scope !== 'user')

/** Changes with the same lines behind them, with the riskiest first. */
function groupsOf({ access, after }: Changes, direction: Direction): AccessChange[][] {
  const risk = (c: AccessChange) => {
    const at = after.findings.findIndex((f) => c.grants.some((id) => f.grants.includes(id)))
    return at === -1 ? after.findings.length : at
  }
  const list = access.filter((c) => c.direction === direction).sort((a, b) => risk(a) - risk(b))
  return byCause(list, (c) => (marked(c) ? [c.gone, c.added] : [c.reason, fromRepo(c.sources)]))
}

/** That project files change what an agent can do is only news when the lines behind it aren't shown already. */
function risksOf(changes: Changes) {
  const shown = new Set(changes.access.filter((c) => c.direction === 'more').flatMap((c) => c.added).map((s) => `${s.file}:${s.line}`))
  return otherRisks(changes).filter((f) => f.rule !== PROJECT_FILES || !f.sources.every((s) => shown.has(`${s.file}:${s.line}`)))
}

/** The page for the check. */
export function pullRequestPage(changes: Changes, where: Where, unchecked: readonly string[] = []): string {
  const { before, after, goneRisks } = changes
  const agent = (r: Report, id: string) => r.agents.find((a) => a.id === id)!.name
  const file = (s: { file: string }) => code(inRepo(s.file, where) ?? s.file)
  const line = (s: Source, sign: string) => {
    const says = `${sign}${sign && ' '}${s.says}`
    const fence = ticks(says, 3)
    return `${file(s)}${s.line === null ? '' : `, ${sign === '-' ? 'was ' : ''}line ${s.line}`}\n\n${fence}${sign && 'diff'}\n${says}\n${fence}`
  }
  const parts: string[] = [`## ${plain(summary(changes, 'after this pull request', 'in this pull request').title)}`]
  if (where.folder !== '') parts.push(`Checked for the folder ${code(where.folder)}.`)

  const section = (title: string | null, direction: Direction) => {
    const groups = groupsOf(changes, direction)
    if (groups.length === 0) return
    if (title) parts.push(`### ${title}`)
    for (const group of groups) {
      const first = group[0]!
      parts.push(...fromRepo(first.gone).map((s) => line(s, '-')), ...fromRepo(first.added).map((s) => line(s, '+')))
      if (!marked(first)) parts.push(...fromRepo(first.sources).map((s) => line(s, '')), plain(first.reason))
      for (const same of outcomes(group)) parts.push(`${sentence(agent(after, first.agent), same[0]!, same.length > 1)}\n\n${same.map((c) => `- ${plain(doing(c.name))}`).join('\n')}`)
    }
  }
  section(null, 'more')
  const risks = risksOf(changes)
  if (risks.length > 0) {
    parts.push('### New risks')
    for (const f of risks) parts.push(...fromRepo(f.sources).map((s) => line(s, '')), `${plain(f.title)}. ${plain(f.reason)}`)
  }
  section("Can't tell", 'unclear')
  section('Less access', 'less')
  if (goneRisks.length > 0) parts.push('### Risks that are gone', goneRisks.map((f) => `- ${plain(f.title)} (${agent(before, f.agent)})`).join('\n'))
  if (after.problems.length > 0) parts.push('### Could not read', after.problems.map((p) => `- ${file(p)}${p.line === null ? '' : `, line ${p.line}`}: ${plain(p.why)}`).join('\n'))
  if (unchecked.length > 0) parts.push('### Not checked', `This pull request also changes agent settings outside the checked folder:\n\n${unchecked.map((f) => `- ${code(f)}`).join('\n')}`)

  const end = `<sub>${ASSUMES} ${LIMITS} <a href="${LINKS}/pull-requests.md">About this check</a></sub>`
  const kept: string[] = []
  let size = 0
  for (const part of parts) {
    size += Buffer.byteLength(part) + 2
    if (size > MAX_PAGE) {
      kept.push('**There is more, but it does not fit on this page.** Run TraceGuard on your computer to see all of it.')
      break
    }
    kept.push(part)
  }
  return `${[...kept, end].join('\n\n')}\n`
}

// --- Notes on the changed lines ---
function wrap(text: string): string {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    if (line !== '' && line.length + word.length >= NOTE_WIDTH) {
      lines.push(line)
      line = word
    } else line = line === '' ? word : `${line} ${word}`
  }
  return [...lines, line].join('\n')
}
const data = (text: string) => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
const property = (text: string) => data(text).replaceAll(':', '%3A').replaceAll(',', '%2C')
export function note(kind: 'error' | 'warning' | 'notice', message: string, file: string | null = null, line: number | null = null): string {
  const at = file === null ? '' : `file=${property(file)},${line === null ? '' : `line=${line},`}`
  return `::${kind} ${at}title=TraceGuard::${data(wrap(message))}`
}

/** One GitHub command for each cause: extra access and new risks first, then what isn't clear. */
export function pullRequestNotes(changes: Changes, where: Where): string[] {
  const agent = (id: string) => changes.after.agents.find((a) => a.id === id)!.name
  const out: string[] = []
  const add = (kind: 'warning' | 'notice', text: string, s: Source | undefined, removed = false) => {
    const file = s ? inRepo(s.file, where) : null
    // A removed line has no place in the new file, so its note goes on the file.
    out.push(note(kind, removed && s ? `${text} The pull request removes ${s.says}.` : text, file, removed ? null : (s?.line ?? null)))
  }
  const access = (direction: Direction) => {
    for (const group of groupsOf({ ...changes, access: changes.access.filter((c) => !notMore(c)) }, direction)) {
      const { agent: id, gone, added, sources, reason } = group[0]!
      const names = group.map((c) => doing(c.name))
      const list = joinWords(names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names)
      const all = group.every((c) => c.now.state === 'allow' && !c.now.sandboxed)
      const text = direction === 'more' ? `${agent(id)} can do more${all ? ' without asking' : ''}: ${list}.` : `TraceGuard can't tell if ${agent(id)} can do more: ${list}. ${reason}`
      const [plus, minus] = [fromRepo(added)[0], fromRepo(gone)[0]]
      add(direction === 'more' ? 'warning' : 'notice', text, plus ?? minus ?? fromRepo(sources)[0], !plus && minus !== undefined)
    }
  }
  access('more')
  for (const f of risksOf(changes)) add('warning', `${f.title}. ${f.reason}`, fromRepo(f.sources)[0])
  access('unclear')
  if (out.length <= MAX_NOTES) return out
  return [...out.slice(0, MAX_NOTES - 1), note('notice', `There are ${out.length - MAX_NOTES + 1} more. Open the check's summary to see them all.`)]
}

/** Less access is fine. Anything that adds access, adds a risk or can't be judged needs a look. */
export const needsLook = ({ access, newRisks }: Changes) => newRisks.length > 0 || access.some((c) => c.direction !== 'less' && !notMore(c))

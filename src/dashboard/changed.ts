import { byCause, compare, LIMITS, NOT_A_REPORT, parseSaved, summary, type AccessChange, type Changes, type Side } from '../changes.ts'
import type { Finding, Report } from '../model.ts'
import { place } from '../words.ts'
import { el, type Child } from './dom.ts'
import { WORDS } from './view.ts'

/** The chosen report. It stays in this page and is never sent or stored. */
let saved: Report | null = null
let problem: string | null = null
/** Goes up when another project is opened, so a file still being read is dropped. */
let round = 0
const MAX_BYTES = 64 * 1024 * 1024

/** For when another project is opened. */
export function forget() {
  round++
  saved = null
  problem = null
}

function when(at: string): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return 'earlier'
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return `today at ${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
  return `on ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })}`
}

/** Hands the report to the browser as a download. TraceGuard itself writes nothing. */
function save(report: Report, say: (text: string) => void) {
  const folder = report.project.split('/').at(-1)!.replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'report'
  const day = new Date()
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }))
  const two = (n: number) => String(n).padStart(2, '0')
  el('a', { href: url, download: `traceguard-${folder}-${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}.json` }).click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  say('Your browser is saving the report.')
}

export function drawChanged(report: Report, draw: () => void, say: (text: string) => void): Child[] {
  if (saved && saved.project !== report.project) forget()
  const input = el('input', { type: 'file', accept: '.json,application/json', hidden: true, id: 'saved', 'aria-label': 'Saved report' })
  input.addEventListener('change', async () => {
    const file = input.files?.[0]
    if (!file) return
    const mine = round
    let read: Report | null = null
    try {
      const bytes = file.size <= MAX_BYTES ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array()
      // Windows PowerShell saves text as UTF-16.
      read = parseSaved(new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(bytes))
    } catch {
      // The file went away or can't be opened.
    }
    if (mine !== round) return
    problem = !read ? `${NOT_A_REPORT} Choose one that you saved here.` : read.project !== report.project ? 'That report is about another project. Choose one that you saved for this project.' : null
    if (read && !problem) saved = read
    draw()
    const next = document.querySelector<HTMLElement>(problem ? '#choose' : 'main h1')
    if (!problem) next?.setAttribute('tabindex', '-1')
    next?.focus()
  })
  const choose = (look: string, text: string) => el('button', { type: 'button', id: 'choose', class: look, click: () => input.click() }, text)
  const error = problem !== null && el('p', { class: 'wrong', role: 'alert' }, problem)
  const saving = el('div', { class: 'act' },
    el('button', { type: 'button', class: 'go', id: 'save', click: () => save(report, say) }, 'Save this report'),
    !saved && choose('link', 'Choose a saved report'),
    el('span', {}, 'Secret values are hidden, but it shows folder names and settings. Keep it private.'))

  if (!saved) {
    return [
      el('h1', {}, 'See what changed since an earlier report.'),
      el('p', { class: 'why' }, 'Save a report now. Later, choose it here to see what your agents can do more or less than before.'),
      saving, input, error,
    ]
  }
  const changes = compare(saved, report)
  const { title, notes } = summary(changes)
  return [
    el('h1', {}, title),
    el('p', { class: 'why' }, `Compared with the report you saved ${when(saved.scannedAt)}. `, choose('link', 'Choose another')),
    input, error,
    ...notes.map((n) => el('p', { class: 'quiet' }, n)),
    ...lists(changes),
    el('section', {}, el('p', { class: 'quiet' }, LIMITS), saving),
  ]
}

function lists(changes: Changes): Child[] {
  const { access, after, before, newRisks, goneRisks } = changes
  const named = (r: Report, f: Finding) => r.agents.find((a) => a.id === f.agent)?.name
  // A risk that the table already marks in red isn't listed twice.
  const other = newRisks.filter((f) => !f.grants.some((id) => access.some((c) => c.direction === 'more' && c.grants.includes(id))))
  const risks = (title: string, r: Report, list: Finding[], where: boolean) =>
    list.length > 0 && el('section', {}, el('h2', {}, title), el('ul', { class: 'plain' }, ...list.map((f) =>
      el('li', {}, f.title.includes(named(r, f) ?? '') ? f.title : `${f.title} (${named(r, f)})`, ...(where ? f.sources.flatMap((s) => [el('br'), el('code', {}, `${place(s)}: ${s.says}`)]) : [])))))
  const risky = new Set(after.findings.flatMap((f) => f.grants))
  const section = (title: string, direction: AccessChange['direction']) => {
    const list = access.filter((c) => c.direction === direction)
    return list.length > 0 && el('section', {}, el('h2', {}, title), ...after.agents.flatMap((a) => {
      const mine = list.filter((c) => c.agent === a.id)
      return mine.length === 0 ? [] : [el('table', { class: 'diff' },
        el('caption', { class: 'unseen' }, `${title}, ${a.name}`),
        el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, a.name), el('th', { scope: 'col' }, 'Before'), el('th', { scope: 'col' }, 'Now'))),
        ...byCause(mine, cause).map((group) => el('tbody', {}, ...group.map((c) => row(c, c.grants.some((id) => risky.has(id)))), lines(group[0]!))))]
    }))
  }
  return [
    risks('New risks', after, other, true),
    section('More access', 'more'), section("Can't tell", 'unclear'), section('Less access', 'less'),
    risks('Risks that are gone', before, goneRisks, false),
  ]
}

function row(c: AccessChange, risky: boolean): HTMLElement {
  const side = (s: Side, look: string) => el('td', {}, el('span', { class: `side ${s.state ?? 'none'} ${look}` },
    s.state && el('i', { 'aria-hidden': 'true' }),
    el('span', {}, s.state ? WORDS[s.state] : s.text, s.sandboxed && ' in its sandbox'),
    look === 'risk' && el('span', { class: 'unseen' }, ', a risk')))
  return el('tr', {}, el('th', { scope: 'row' }, c.name), side(c.was, 'was'), side(c.now, risky && c.now.state === 'allow' ? 'risk' : ''))
}

const marked = (c: AccessChange) => c.gone.length + c.added.length > 0
/** What is shown under a change, so changes that would show the same share it. */
const cause = (c: AccessChange) => (marked(c) ? [c.gone, c.added] : [c.reason, c.sources])

/** The settings behind a change. The reason is only needed when they don't explain it. */
function lines(c: AccessChange): HTMLElement {
  const { gone, added, sources, reason } = c
  const line = (mark: string, word: string, look: string) => (s: AccessChange['gone'][number]) =>
    el('div', { class: 'change' }, el('code', {}, place(s)), el('code', { class: look }, el('span', { class: 'unseen' }, `${word}: `), `${mark} ${s.says}`))
  return el('tr', { class: 'lines' }, el('td', { colspan: '3' },
    !marked(c) && el('p', {}, reason),
    ...gone.map(line('-', 'Gone', 'cut')), ...added.map(line('+', 'New', 'new')),
    ...(marked(c) ? [] : sources.map((s) => el('div', {}, el('code', {}, `${place(s)}: ${s.says}`))))))
}

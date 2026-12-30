import type { Report, Session, Step, StepKind, Timeline } from '../model.ts'
import { joinWords, ONLY_THESE, READS, times } from '../words.ts'
import { el, type Child } from './dom.ts'

export interface TimelinePage {
  /** Null until someone asks. It is never part of a saved report. */
  timeline: Timeline | null
  chosen: number
  read(): void
  stop(): void
  choose(index: number): void
}

/** Something in a session that people would want to know first. */
export interface Stand {
  title: string
  text: string
  what: string[]
  risk?: true
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
function day(iso: string, now = new Date()): string {
  const at = new Date(iso)
  const before = new Date(now)
  before.setDate(now.getDate() - 1)
  if (at.toDateString() === now.toDateString()) return 'Today'
  return at.toDateString() === before.toDateString() ? 'Yesterday' : at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
}
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const WORDS = ['Nothing stands', 'One thing stands', 'Two things stand', 'Three things stand', 'Four things stand']
const MOST_SHOWN = 5

/** What stands out, the most serious first. */
export function standsOut(s: Session): Stand[] {
  const out: Stand[] = []
  const names = (steps: Step[]) => {
    const all = [...new Set(steps.map((x) => x.what as string))]
    return all.length > MOST_SHOWN ? [...all.slice(0, MOST_SHOWN), `and ${all.length - MOST_SHOWN} more`] : all
  }
  const at = (steps: Step[]) => {
    const all = [...new Set(steps.map((x) => clock(x.at)))]
    return all.length > 3 ? `${all[0]} to ${all.at(-1)}` : joinWords(all)
  }
  // Something that failed or was cut off may still have happened, and a headline has to say so.
  const sure = (steps: Step[]) => steps.some((x) => x.outcome === 'done')
  const ran = s.steps.filter((x) => x.outcome !== 'refused')
  const secret = ran.filter((x) => x.secret)
  const first = secret.find((x) => x.outcome === 'done') ?? secret[0]
  if (first) {
    const online = ran.filter((x) => (x === first ? x.both : x.sends && (x.at > first.at || (x.at === first.at && ran.indexOf(x) > ran.indexOf(first))) && (!x.secret || x.both)))
    const certain = first.outcome === 'done' && sure(online)
    const opened = first.outcome === 'done' ? 'It opened a secret file' : 'It may have opened a secret file'
    if (online.length && certain) out.push({ title: `${opened}, then went online`, text: `${at([first, online.at(-1)!])}. TraceGuard can't see what was sent.`, what: names([...secret, ...online]), risk: true })
    else out.push({ title: opened, text: `${at(secret)}.${online.length ? ' It may have gone online afterwards.' : ''}`, what: names([...secret, ...online]) })
  }
  const changed = ran.filter((x) => x.kind === 'write' && x.outside)
  if (changed.length) out.push({ title: `It ${sure(changed) ? 'changed' : 'may have changed'} ${new Set(changed.map((x) => x.what)).size === 1 ? 'a file' : 'files'} outside the project`, text: `${at(changed)}.`, what: names(changed) })
  const refused = s.steps.filter((x) => x.outcome === 'refused')
  if (s.refused) out.push({ title: s.refused === 1 ? 'Something was refused' : `${s.refused} things were refused`, text: `${refused.length ? `${at(refused)}. ` : ''}By you, or by your settings.`, what: names(refused) })
  return out
}

const GROUPS: [StepKind, (n: number) => string][] = [
  ['read', (n) => `Read files ${times(n)}`],
  ['write', (n) => `Changed files ${times(n)}`],
  ['command', (n) => `Ran ${count(n, 'command')}`],
  ['online', (n) => `Went online ${times(n)}`],
  ['mcp', (n) => `Used MCP servers ${times(n)}`],
]

export function drawTimeline(report: Report, page: TimelinePage): Child[] {
  const found = report.agents.filter((a) => a.found && READS.has(a.id))
  if (!found.length) return [el('h1', {}, 'Nothing to show yet.'), el('p', { class: 'why' }, `${ONLY_THESE} It found no settings for either one here.`)]
  const agents = joinWords(found.map((a) => a.name))
  const { timeline } = page
  if (!timeline) {
    return [
      el('h1', {}, `See what ${agents} did, step by step.`),
      el('p', { class: 'why' }, 'TraceGuard can read past sessions for this project and show what stands out in each one.'),
      el('div', { class: 'fix' },
        el('h2', {}, 'What it shows'),
        el('p', {}, 'Short commands, file names and site names from the last 30 days, on this page only. Anything that looks like a secret is hidden, but a password in plain words can slip through, and a command can hold private words. Be careful with screenshots. Your messages, the replies and results are never shown. Nothing is saved or sent.'),
        el('div', { class: 'act' }, el('button', { type: 'button', class: 'go', id: 'read-timeline', click: page.read }, 'Show past sessions'), el('span', {}, 'Off again when you close or refresh this page.'))),
    ]
  }
  const stopper = el('button', { type: 'button', class: 'link', id: 'stop-timeline', click: page.stop }, 'Stop reading sessions')
  const missing = timeline.blind && el('p', { class: 'quiet' }, 'Part of these sessions could not be read or understood, so some steps can be missing.')
  const s = timeline.sessions[page.chosen]
  if (!s) return [el('h1', {}, `No sessions found for this project in the last ${timeline.days} days.`), el('p', { class: 'why' }, stopper), missing]

  const stands = standsOut(s)
  const minutes = Math.round((Date.parse(s.end) - Date.parse(s.start)) / 60_000)
  const name = report.agents.find((a) => a.id === s.agent)!.name
  const plainLabel = (x: Session) => `${day(x.start)}, ${clock(x.start)}`
  /** Two sessions can start in the same minute. */
  const label = (x: Session) => {
    const same = timeline.sessions.filter((y) => plainLabel(y) === plainLabel(x))
    return same.length > 1 ? `${plainLabel(x)} (${same.indexOf(x) + 1})` : plainLabel(x)
  }
  const pick = (x: Session, i: number) => (i === page.chosen
    ? el('b', { 'aria-current': 'true' }, label(x))
    : el('button', { type: 'button', class: 'link', click: () => page.choose(i) }, label(x), found.length > 1 && el('span', { class: 'unseen' }, `, ${report.agents.find((a) => a.id === x.agent)!.name}`)))
  const picks = timeline.sessions.map(pick)
  const near = page.chosen < 4 ? 4 : page.chosen + 1
  return [
    el('h1', {}, `${WORDS[stands.length]} out in this session.`),
    el('p', { class: 'why' }, `${name}, ${minutes < 1 ? 'less than a minute' : minutes < 120 ? count(minutes, 'minute') : `${Math.round(minutes / 60)} hours`}. `, stopper),
    el('div', { class: 'picks', role: 'group', 'aria-label': 'Sessions' }, ...picks.slice(0, near), picks.length > near && el('details', { class: 'rest' }, el('summary', {}, `${picks.length - near} more`), el('div', { class: 'picks' }, ...picks.slice(near)))),
    timeline.older > 0 && el('p', { class: 'quiet' }, `${count(timeline.older, 'older session')} not shown.`),
    missing,
    s.left > 0 && el('p', { class: 'quiet' }, `This session is too long to show in full. ${count(s.left, 'step')} can only be counted, so something that stands out can be missing.`),
    s.gaps && el('p', { class: 'quiet' }, "This session ran commands that it doesn't name, so they are missing here."),
    ...stands.map((x) => el('section', { class: 'stand' }, el('h2', x.risk ? { class: 'risk' } : {}, x.title), el('p', {}, x.text), ...x.what.map((w) => el('code', {}, w)))),
    el('section', {}, el('h2', {}, 'Everything it did'), ...GROUPS.filter(([kind]) => s.counts[kind] > 0).map(([kind, title]) => group(s, kind, title(s.counts[kind])))),
  ]
}

/** Every step of one kind. The same thing twice is one line. */
function group(s: Session, kind: StepKind, title: string): HTMLElement {
  const lines = new Map<string, Step[]>()
  for (const x of s.steps) if (x.kind === kind && x.outcome !== 'refused') lines.set(x.what, [...(lines.get(x.what) ?? []), x])
  const shown = [...lines.values()].reduce((n, l) => n + l.length, 0)
  const about = (steps: Step[]) => [
    clock(steps[0]!.at), steps.length > 1 && times(steps.length), steps[0]!.outside && 'outside the project',
    steps.some((x) => x.outcome === 'unclear') && (steps.length > 1 ? 'some may not have worked' : 'may not have worked'),
  ].filter(Boolean).join(', ')
  return el('details', {}, el('summary', {}, title), el('div', { class: 'more' },
    el('ul', { class: 'uses steps' }, ...[...lines].map(([what, steps]) => el('li', {}, el('code', {}, what), el('span', { class: 'quiet' }, about(steps))))),
    s.counts[kind] > shown && el('p', { class: 'quiet' }, `${s.counts[kind] - shown} more not shown.`)))
}

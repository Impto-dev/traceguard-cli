import type { Fix, Report, Used, UsedRow } from '../model.ts'
import { joinWords, nameOf, NOT_SHOWN, ONLY_THESE, onDay, READS, times, usedNotes, usedPeriod, usedTitle } from '../words.ts'
import { el, type Child } from './dom.ts'

export interface UsedPage {
  /** What past sessions used. Null until someone asks. It is never part of a saved report. */
  used: Used[] | null
  /** Reads the sessions. */
  read(): void
  stop(): void
  changes(fix: Fix): HTMLElement[]
  copyButton(fix: Fix, look: 'go' | 'link'): HTMLButtonElement
}

const NEVER = 'TraceGuard never edits your files.'

export function drawUsed(report: Report, page: UsedPage): Child[] {
  const found = report.agents.filter((a) => a.found && READS.has(a.id))
  if (!found.length) return [el('h1', {}, 'Nothing to compare yet.'), el('p', { class: 'why' }, `${ONLY_THESE} It found no settings for either one here.`)]
  const names = joinWords(found.map((a) => a.name))
  if (!page.used) {
    return [
      el('h1', {}, `See what ${names} really used.`),
      el('p', { class: 'why' }, `TraceGuard can read past ${names} sessions for this project and compare them with what is allowed.`),
      el('div', { class: 'fix' },
        el('h2', {}, 'What it reads'),
        el('p', {}, 'Only which tools ran, on what, and when, from the last 30 days. It skips your messages, the replies and command output. Nothing is saved or sent.'),
        el('div', { class: 'act' }, el('button', { type: 'button', class: 'go', id: 'read-used', click: page.read }, 'Read past sessions'), el('span', {}, 'Off again when you close or refresh this page.'))),
    ]
  }
  return page.used.flatMap((used, i) => answers(report, used, report.agents.find((a) => a.id === used.agent)!.name, page, i === 0))
}

function answers(report: Report, used: Used, agent: string, page: UsedPage, top: boolean): Child[] {
  const name = (r: UsedRow) => nameOf(report.grants.find((g) => g.id === r.grant)!)
  const rows = (answer: UsedRow['answer']) => used.rows.filter((r) => r.answer === answer)
  const [unseen, seen, unclear] = [rows('not-seen'), rows('used'), rows('unknown')]
  const wide = seen.find((r) => r.fix)
  const line = (r: UsedRow) => el('li', {}, el('span', {}, name(r)), r.last && el('span', { class: 'quiet' }, `${times(r.times)}, last ${onDay(r.last, true)}`))
  const act = (fix: Fix) => el('div', { class: 'act' }, page.copyButton(fix, 'go'), el('span', {}, NEVER))
  const first = unseen.find((r) => r.fix)
  return [
    el('h1', { class: top ? '' : 'next' }, usedTitle(used, agent)),
    el('p', { class: 'why' }, `${usedPeriod(used, agent)} `, top && el('button', { type: 'button', class: 'link', id: 'stop-used', click: page.stop }, 'Stop reading sessions')),
    ...usedNotes(used).map((n) => el('p', { class: 'quiet' }, n)),
    ...(used.sessions === 0 ? [] : [
      unseen.length > 0 && el('section', {}, el('h2', {}, `Not seen in ${used.days} days`), ...unseen.map((r) =>
        el('details', { open: r === first }, el('summary', {}, name(r), el('span', {}, 'Allowed')),
          el('div', { class: 'more' }, ...(r.fix ? [el('p', {}, r.fix.text), ...page.changes(r.fix), act(r.fix)] : [el('p', {}, 'No single rule gives this, so there is no simple line to take out.')]))))),
      wide?.fix && el('section', {}, el('h2', {}, 'Allowed more than it used'),
        el('div', { class: 'fix' },
          el('h3', {}, `Any command is allowed, but it only ran ${joinWords(used.programs)}`),
          el('p', {}, `${used.commands === 1 ? '1 command' : `${used.commands} commands`} in ${used.sessions === 1 ? '1 session' : `${used.sessions} sessions`}. ${wide.fix.text}`),
          ...page.changes(wide.fix), act(wide.fix))),
      seen.length > 0 && el('section', {}, el('h2', {}, 'Used'), el('ul', { class: 'uses' }, ...seen.map(line))),
      unclear.length > 0 && el('section', {}, el('h2', {}, "Can't tell"), el('p', { class: 'quiet' }, NOT_SHOWN), el('ul', { class: 'uses' }, ...unclear.map(line))),
    ]),
  ]
}

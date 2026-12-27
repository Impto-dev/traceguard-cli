import type { Report, Source } from '../model.ts'
import { el, type Child } from './dom.ts'
import { accessTable, filterTable, WORDS, type Cell, type Row } from './view.ts'

// Kept while switching tabs and scanning again.
let search = ''
let withoutAsking = false
let selected: { row: string; agent: string } | null = null

const label = (row: Row) => (row.code === null ? [row.label] : [row.label.slice(0, row.label.length - row.code.length), el('code', {}, row.code)])

/** Draws the whole tab. Only the table body changes while searching, so focus stays put. */
export function drawAccess(report: Report, sources: (s: Source[], guessed: boolean) => Child[], say: (text: string) => void): HTMLElement[] {
  const agents = report.agents.filter((a) => a.found)
  const groups = accessTable(report)
  const body = el('div', { id: 'access' })
  const nameOf = (id: string) => agents.find((a) => a.id === id)!.name as string

  const button = (row: Row, cell: Cell) => {
    const open = selected?.row === row.key && selected.agent === cell.agent
    return el('td', {},
      el('button', {
        type: 'button', class: `${cell.state}${cell.red && cell.state === 'allow' ? ' risk' : ''}`,
        'aria-expanded': String(open), 'aria-controls': open ? 'detail' : false,
        'aria-label': `${row.label}, ${nameOf(cell.agent)}: ${WORDS[cell.state]}${cell.red && cell.state === 'allow' ? ', a risk' : ''}`,
        'data-cell': `${row.key} ${cell.agent}`,
        click: () => {
          selected = open ? null : { row: row.key, agent: cell.agent }
          table()
          // The table was redrawn, so put focus back on the same cell.
          body.querySelectorAll<HTMLElement>('[data-cell]').forEach((b) => b.dataset.cell === `${row.key} ${cell.agent}` && b.focus())
        },
      }, el('i', { 'aria-hidden': 'true' }), WORDS[cell.state]))
  }
  const detail = (row: Row, cell: Cell) =>
    el('tr', { class: 'detail', id: 'detail' }, el('td', { colspan: String(agents.length + 1) },
      el('h3', {}, `${nameOf(cell.agent)}: `, ...label(row)),
      el('p', {}, cell.reason),
      cell.grant?.sandboxed && el('p', {}, "This only works inside the agent's sandbox."),
      cell.grant?.kind === 'secret' && cell.grant.present === false && el('p', {}, 'TraceGuard found no secret there now.'),
      ...(cell.grant && (cell.grant.sources.length > 0 || cell.state !== 'unknown') ? sources(cell.grant.sources, cell.grant.confidence === 'guessed') : [])))

  function table() {
    const shown = filterTable(groups, search, withoutAsking)
    if (shown.length === 0) {
      const clear = el('button', { type: 'button', class: 'link', click: () => {
        search = box.value = ''
        count()
        box.focus()
      } }, 'Clear the search')
      return body.replaceChildren(search === '' ? el('p', { class: 'nothing' }, 'Nothing is allowed without asking.') : el('p', { class: 'nothing' }, 'Nothing matches. ', clear, ' to see everything.'))
    }
    body.replaceChildren(el('table', { class: agents.length > 2 && 'many' },
      el('caption', { class: 'unseen' }, 'What each agent can access'),
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'On this computer'), ...agents.map((a) => el('th', { scope: 'col' }, a.name)))),
      ...shown.map((g) => el('tbody', {},
        el('tr', { class: 'group' }, el('th', { scope: 'rowgroup', colspan: String(agents.length + 1) }, g.title)),
        ...g.rows.flatMap((r) => {
          const open = selected?.row === r.key ? r.cells.find((c) => c.agent === selected!.agent) : undefined
          const line = el('tr', {}, el('th', { scope: 'row' }, ...label(r)), ...r.cells.map((c) => button(r, c)))
          return open ? [line, detail(r, open)] : [line]
        })))))
  }
  const count = () => {
    table()
    const n = filterTable(groups, search, withoutAsking).reduce((sum, g) => sum + g.rows.length, 0)
    say(n === 0 ? 'Nothing matches.' : `${n} ${n === 1 ? 'row' : 'rows'}`)
  }

  const box = el('input', { type: 'search', id: 'search', 'aria-label': 'Who can touch', placeholder: 'Who can touch… .env, aws, github', autocomplete: 'off', spellcheck: 'false', input: (e) => ((search = (e.target as HTMLInputElement).value), count()) })
  box.value = search
  const only = el('input', { type: 'checkbox', change: (e) => ((withoutAsking = (e.target as HTMLInputElement).checked), count()) })
  only.checked = withoutAsking
  table()
  return [
    el('h1', { class: 'unseen' }, 'All access'),
    el('div', { class: 'find' }, box, el('label', {}, only, 'Without asking only')),
    ...(report.problems.length > 0 ? [el('p', { class: 'quiet gap' }, 'Some files could not be read, so parts of this say "Can\'t tell". The Report tab names them.')] : []),
    body,
  ]
}

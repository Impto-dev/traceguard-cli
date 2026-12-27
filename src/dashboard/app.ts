import type { AgentId, Finding, Fix, Report, Source } from '../model.ts'
import { byPlace, copyText, joinWords, place, reportView } from './view.ts'

type Child = Node | string | null | undefined | false

/** Makes an element. Text always goes in as text, so nothing from a config can become HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string | boolean | ((e: Event) => void)> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) {
    if (typeof value === 'function') node.addEventListener(name, value)
    else if (value === true) node.setAttribute(name, '')
    else if (value !== false) node.setAttribute(name, value)
  }
  node.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false))
  return node
}
const get = (id: string) => document.getElementById(id)!

// --- Session token: taken from the address bar, then removed from it ---
const KEY = 'traceguard-token'
const token = location.hash.slice(1) || sessionStorage.getItem(KEY) || ''
if (location.hash) history.replaceState(null, '', location.pathname)
sessionStorage.setItem(KEY, token)

let report: Report | null = null
let tab: 'report' | 'access' = 'report'
let chosen = 0
let stopped = false

const say = (text: string) => (get('spoken').textContent = text)
const agentName = (id: AgentId) => report!.agents.find((a) => a.id === id)!.name as string

async function call(path: string, method = 'GET'): Promise<Response> {
  return fetch(path, { method, headers: { 'X-TraceGuard-Token': token }, cache: 'no-store', credentials: 'omit' })
}

function notice(text: string | null) {
  get('notice').hidden = text === null
  get('notice').textContent = text
}
function stop(text = 'TraceGuard has stopped. Run the scan again in your terminal.') {
  stopped = true
  notice(text)
  ;(get('rescan') as HTMLButtonElement).disabled = true
}

async function load(path: string, method: string) {
  const scope = get('scope')
  const button = get('rescan') as HTMLButtonElement
  scope.textContent = 'Reading your settings…'
  button.disabled = true
  try {
    const answer = await call(path, method)
    if (answer.status === 401) return stop('This link is out of date. Open the newest one from your terminal.')
    if (!answer.ok) notice('The scan failed. Try again, or run it again in your terminal.')
    else {
      report = (await answer.json()) as Report
      notice(null)
      chosen = 0
      draw()
      if (method === 'POST') say('Scan finished.')
    }
  } catch {
    stop()
  } finally {
    button.disabled = stopped
    const found = report?.agents.filter((a) => a.found).map((a) => a.name as string) ?? []
    scope.textContent = report ? [report.project as string, joinWords(found)].filter(Boolean).join(', ') : ''
  }
}

// --- Report ---
function changes(fix: Fix): HTMLElement[] {
  return byPlace(fix.changes).map((g) =>
    el('div', { class: 'change' },
      el('code', {}, g.where),
      ...g.remove.map((l) => el('code', { class: 'cut' }, el('span', { class: 'unseen' }, 'Remove: '), `- ${l}`)),
      ...g.add.map((l) => el('code', { class: 'new' }, el('span', { class: 'unseen' }, 'Add: '), `+ ${l}`)),
    ))
}

function copyButton(fix: Fix, look: 'go' | 'link'): HTMLButtonElement {
  let timer = 0
  const button = el('button', {
    type: 'button', class: look,
    click: async () => {
      let done = 'Copied'
      try {
        await navigator.clipboard.writeText(copyText(fix))
      } catch {
        done = "Couldn't copy"
      }
      button.textContent = done
      say(done)
      clearTimeout(timer)
      timer = window.setTimeout(() => (button.textContent = 'Copy fix'), 2000)
    },
  }, 'Copy fix')
  return button
}

const sourceLine = (s: Source) => el('li', {}, el('code', {}, `${place(s)}: ${s.says}`))
export const sourceList = (sources: Source[]) =>
  sources.length > 0 ? el('ul', { class: 'where' }, ...sources.map(sourceLine)) : el('p', { class: 'where' }, 'No setting says so. This is how it works by default.')

function row(f: Finding): HTMLElement {
  return el('details', {},
    el('summary', {}, f.title, el('span', {}, agentName(f.agent))),
    el('div', { class: 'more' },
      el('p', {}, f.reason),
      sourceList(f.sources),
      el('h3', {}, f.fix.title),
      el('p', {}, f.fix.text),
      ...changes(f.fix),
      copyButton(f.fix, 'link'),
    ))
}

function fixPanel(f: Finding): HTMLElement {
  return el('div', { class: 'fix', id: 'fix', role: 'region', 'aria-labelledby': 'fix-title' },
    el('h2', { id: 'fix-title' }, f.fix.title),
    el('p', {}, f.fix.text),
    ...changes(f.fix),
    el('div', { class: 'act' }, copyButton(f.fix, 'go'), el('span', {}, 'TraceGuard never edits your files.')))
}

function drawReport(r: Report): Child[] {
  if (!r.agents.some((a) => a.found)) {
    return [
      el('h1', {}, 'No agents found.'),
      el('p', { class: 'why' }, `TraceGuard looked for ${joinWords(r.agents.map((a) => a.name as string))} in these places:`),
      el('ul', { class: 'plain where' }, ...[...new Set(r.agents.flatMap((a) => a.lookedIn as string[]))].map((f) => el('li', {}, el('code', {}, f)))),
    ]
  }
  const view = reportView(r)
  const out: Child[] = []
  if (r.headline && view.phrases.length > 0) {
    const h1 = el('h1', {}, r.headline.before)
    view.phrases.forEach((p, i) => {
      if (i > 0) h1.append(i === view.phrases.length - 1 ? ' and ' : ', ')
      h1.append(el('button', {
        type: 'button', 'aria-pressed': String(i === chosen), 'aria-controls': 'fix',
        click: () => {
          chosen = i
          h1.querySelectorAll('button').forEach((b, n) => b.setAttribute('aria-pressed', String(n === i)))
          get('fix').replaceWith(fixPanel(p.finding))
          say(`Showing the fix: ${p.finding.fix.title}`)
        },
      }, p.text))
    })
    h1.append(r.headline.after)
    out.push(h1, el('p', { class: 'why' }, r.headline.why + (view.phrases.length > 1 ? ' Pick one to fix.' : '')), fixPanel(view.phrases[chosen]!.finding))
  } else {
    out.push(el('h1', {}, 'Nothing risky in the settings TraceGuard could read.'), el('p', { class: 'why' }, "Some things are out of its sight. They're listed below."))
  }
  if (r.problems.length > 0) {
    out.push(el('section', {},
      el('h2', {}, r.problems.length === 1 ? "1 thing couldn't be read" : `${r.problems.length} things couldn't be read`),
      el('ul', { class: 'plain' }, ...r.problems.map((p) => el('li', {}, el('code', {}, place(p)), el('br'), p.why))),
      el('p', { class: 'quiet' }, "Anything they might change is marked \"Can't tell\".")))
  }
  if (view.rest.length > 0) out.push(el('section', {}, el('h2', {}, view.restTitle), ...view.rest.map(row)))
  out.push(el('section', {},
    el('h2', {}, "What TraceGuard can't see"),
    ...r.agents.filter((a) => a.found).map((a) =>
      el('details', { open: r.findings.length === 0 },
        el('summary', {}, a.name),
        el('div', { class: 'more' }, el('ul', { class: 'plain' }, ...r.cannotSee.filter((c) => c.agent === a.id).map((c) => el('li', {}, c.text))))))))
  return out
}

function draw() {
  if (!report) return
  for (const name of ['report', 'access'] as const) {
    if (name === tab) get(`tab-${name}`).setAttribute('aria-current', 'page')
    else get(`tab-${name}`).removeAttribute('aria-current')
  }
  get('main').replaceChildren(...drawReport(report).filter((c): c is Node => c instanceof Node))
}

for (const name of ['report', 'access'] as const) {
  const button = get(`tab-${name}`)
  button.dataset.text = button.textContent!
  button.addEventListener('click', () => {
    tab = name
    draw()
  })
}
get('rescan').addEventListener('click', () => load('/api/scan', 'POST'))
get('main').append(el('h1', { class: 'quiet' }, 'Reading your settings…'))

if (!token) {
  get('main').replaceChildren(el('h1', {}, 'Open the link from your terminal.'), el('p', { class: 'why' }, 'It holds a key for this session, so nobody else can open the report.'))
  get('scope').textContent = ''
  ;(get('rescan') as HTMLButtonElement).disabled = true
} else {
  await load('/api/report', 'GET')
  setInterval(async () => {
    if (stopped) return
    try {
      if ((await call('/api/alive')).status === 401) stop('This link is out of date. Open the newest one from your terminal.')
    } catch {
      stop()
    }
  }, 2000)
}

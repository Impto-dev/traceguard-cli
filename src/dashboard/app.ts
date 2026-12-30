import type { AgentId, Finding, Fix, Report, Source, Timeline, Used } from '../model.ts'
import { drawAccess } from './access.ts'
import { drawChanged, forget } from './changed.ts'
import { el, get, type Child } from './dom.ts'
import { drawStart, header, type Listed, type Pick } from './start.ts'
import { GUESS, joinWords, place } from '../words.ts'
import { drawTimeline } from './timeline.ts'
import { drawUsed } from './used.ts'
import { byPlace, copyText, reportView } from './view.ts'

// --- Session token: taken from the address bar, then removed from it ---
const KEY = 'traceguard-token'
const token = location.hash.slice(1) || sessionStorage.getItem(KEY) || ''
if (location.hash) history.replaceState(null, '', location.pathname)
sessionStorage.setItem(KEY, token)

// --- The two versions: started from a terminal, or by double-clicking ---
const inApp = document.documentElement.hasAttribute('data-app')
const WORDS = inApp
  ? { stopped: 'TraceGuard has stopped. Open it again to carry on.', old: 'This page is from an earlier run. Open TraceGuard again.', failed: 'The scan failed. Your files were not changed. Try again, or pick another project.', noKey: 'Open TraceGuard again.' }
  : { stopped: 'TraceGuard has stopped. Run the scan again in your terminal.', old: 'This link is out of date. Open the newest one from your terminal.', failed: 'The scan failed. Try again, or run it again in your terminal.', noKey: 'Open the link from your terminal.' }
const PROJECT = 'traceguard-project'
/** Goes up each time the page moves on, so a slow answer can't undo that. */
let visit = 0
/** Goes up each time reading sessions starts or stops, for the same reason. */
let reads = 0
/** The same for the timeline, which has its own switch. */
let timelineReads = 0

let report: Report | null = null
/** What past sessions used. Kept apart from the report, so saving a report never includes it. */
let used: Used[] | null = null
/** The steps of past sessions, kept apart for the same reason. */
let timeline: Timeline | null = null
let session = 0
/** Everything from past sessions goes, whatever happens next. */
function forgetSessions() {
  reads++
  timelineReads++
  used = null
  timeline = null
  session = 0
}
const TABS = ['report', 'access', 'changed', 'used', 'timeline'] as const
let tab: (typeof TABS)[number] = 'report'
let chosen = 0
let stopped = false

const say = (text: string) => (get('spoken').textContent = text)
const agentName = (id: AgentId) => report!.agents.find((a) => a.id === id)!.name as string

async function call(path: string, method = 'GET', body?: string): Promise<Response> {
  return fetch(path, { method, body: body ?? null, headers: { 'X-TraceGuard-Token': token }, cache: 'no-store', credentials: 'omit' })
}

function notice(text: string | null) {
  get('notice').hidden = text === null
  get('notice').textContent = text
}
function stop(text = WORDS.stopped) {
  stopped = true
  // It says it has stopped, so nothing from a session may stay behind.
  const shown = document.getElementById('stop-timeline') ?? document.getElementById('stop-used')
  forgetSessions()
  if (shown && report) draw()
  // The project is already closed, so there is nothing to go back to.
  else if (shown) get('main').replaceChildren(el('h1', {}, 'TraceGuard has stopped.'))
  notice(text)
  for (const id of ['rescan', 'back', 'quit']) (get(id) as HTMLButtonElement).disabled = true
}

/** Says it is reading, but only when that takes long enough to notice. Returns how to stop saying it. */
function reading(): () => void {
  const mine = visit
  const timer = setTimeout(() => {
    // Not after someone has gone back to the list.
    if (mine === visit) get('scope').textContent = 'Reading your settings…'
  }, 300)
  return () => clearTimeout(timer)
}
let scannedTimer = 0
/** A quick scan often changes nothing on screen, so the button says that it ran. */
function scanned() {
  const button = get('rescan')
  button.textContent = 'Scanned'
  clearTimeout(scannedTimer)
  scannedTimer = window.setTimeout(() => (button.textContent = 'Scan again'), 2000)
  say('Scan finished.')
}

async function load(path: string, method: string) {
  const button = get('rescan') as HTMLButtonElement
  const done = reading()
  button.disabled = true
  try {
    const answer = await call(path, method)
    if (answer.status === 401) return stop(WORDS.old)
    if (!answer.ok) notice(WORDS.failed)
    else {
      report = (await answer.json()) as Report
      notice(null)
      chosen = 0
      draw()
      if (method === 'POST') scanned()
    }
  } catch {
    stop()
  } finally {
    done()
    button.disabled = stopped
    showScope()
  }
}
function showScope() {
  const found = report?.agents.filter((a) => a.found).map((a) => a.name as string) ?? []
  get('scope').textContent = report ? [report.project as string, joinWords(found)].filter(Boolean).join(', ') : ''
}

// --- Picking a project, in the double-click version only ---
/** Scans a project and shows it. Returns what went wrong, or null. */
async function open(what: Pick): Promise<string | null> {
  const mine = ++visit
  const first = report === null
  const rescan = get('rescan') as HTMLButtonElement
  const done = reading()
  rescan.disabled = true
  try {
    const answer = await call('/api/open', 'POST', JSON.stringify(what))
    // Someone went back while this was running.
    if (mine !== visit) return null
    if (answer.status === 401) return stop(WORDS.old), null
    if (answer.status === 400) return ((await answer.json()) as { error: string }).error
    if (!answer.ok) return WORDS.failed
    const opened = (await answer.json()) as { id: string; report: Report }
    if (mine !== visit) return null
    // One step in the browser's history, so its Back button returns to the list.
    if (history.state?.project !== opened.id) forgetSessions()
    if (history.state?.project !== opened.id) history.pushState({ project: opened.id }, '')
    sessionStorage.setItem(PROJECT, opened.id)
    report = opened.report
    chosen = 0
    notice(null)
    header({ report: true })
    if (first) tab = 'report'
    draw()
    document.title = `${report.project}, TraceGuard`
    // The button that was pressed is gone, so start reading from the top.
    if (first) focusTop()
    if (first) say('Scan finished.')
    else scanned()
    return null
  } catch {
    stop()
    return null
  } finally {
    done()
    if (mine === visit) {
      rescan.disabled = stopped
      showScope()
    }
  }
}
/** Shows a project from the browser's history, or the list if that fails. */
async function reopen(id: string) {
  const problem = await open({ id })
  if (problem === null) return
  history.replaceState(null, '')
  await start(false)
  notice(problem)
}
const focusTop = () => {
  const h1 = document.querySelector<HTMLElement>('h1')
  h1?.setAttribute('tabindex', '-1')
  h1?.focus()
  scrollTo(0, 0)
}

// The app stops soon after its last tab closes, so each tab says when it opens and closes.
const tabId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
const tell = (state: 'open' | 'here' | 'close') =>
  fetch('/api/tab', { method: 'POST', headers: { 'X-TraceGuard-Token': token }, body: JSON.stringify({ id: tabId, state }), cache: 'no-store', credentials: 'omit', keepalive: state === 'close' })
function keepOpen() {
  const quietly = (state: 'open' | 'close') => {
    if (!stopped) tell(state).catch(() => {})
  }
  quietly('open')
  addEventListener('pagehide', () => quietly('close'))
  addEventListener('pageshow', (e) => {
    // Came back with the Back button.
    if (e.persisted) quietly('open')
  })
}

async function start(move: boolean) {
  const mine = ++visit
  report = null
  forgetSessions()
  forget()
  sessionStorage.removeItem(PROJECT)
  document.title = 'TraceGuard'
  try {
    const answer = await call('/api/projects')
    if (mine !== visit) return
    if (answer.status === 401) return stop(WORDS.old)
    // The page still works with nothing to list.
    const listed = (answer.ok ? await answer.json() : { platform: '', hidden: 0, unread: ['the settings'], projects: [] }) as Listed
    notice(null)
    header({ report: false })
    showScope()
    get('main').replaceChildren(...drawStart(listed, open, say))
    if (move) focusTop()
  } catch {
    stop()
  }
}
/** Scans the open project again, keeping the report in place if that fails. */
async function again() {
  const problem = await open({ id: sessionStorage.getItem(PROJECT) ?? '' })
  if (problem !== null) notice(problem)
}

/** Reads past sessions, after someone pressed the button. Scans again too, so both are from the same moment. */
async function readUsed(first: boolean) {
  const mine = ++visit
  const run = ++reads
  const late = () => stopped || mine !== visit || run !== reads
  const buttons = [get('rescan'), document.getElementById('read-used')].filter((b): b is HTMLButtonElement => b !== null)
  const restore = () => buttons.forEach((b) => (b.disabled = stopped))
  buttons.forEach((b) => (b.disabled = true))
  if (first) say('Reading past sessions.')
  try {
    const answer = await call('/api/used', 'POST', inApp ? JSON.stringify({ id: sessionStorage.getItem(PROJECT) ?? '' }) : undefined)
    if (late()) return
    if (answer.status === 401) return stop(WORDS.old)
    if (!answer.ok) return notice(answer.status === 400 ? ((await answer.json()) as { error: string }).error : WORDS.failed)
    const body = await answer.json()
    if (late()) return
    const { used: found, ...rest } = (inApp ? (body as { report: Report }).report : body) as Report
    report = rest
    used = found ?? []
    chosen = 0
    notice(null)
    draw()
    showScope()
    if (!first) return scanned()
    if (tab === 'used') focusTop()
    say('Finished reading past sessions.')
  } catch {
    stop()
  } finally {
    if (run === reads) restore()
  }
}
function stopUsed() {
  reads++
  used = null
  ;(get('rescan') as HTMLButtonElement).disabled = stopped
  draw()
  focusTop()
  say('Stopped reading sessions.')
}

/** Reads the steps of past sessions, after someone pressed the button. */
async function readTimeline() {
  const run = ++timelineReads
  // Changing the project forgets sessions, which counts as stopping. A scan of the same one doesn't matter here.
  const late = () => stopped || run !== timelineReads
  const button = document.getElementById('read-timeline') as HTMLButtonElement | null
  if (button) button.disabled = true
  say('Reading past sessions.')
  try {
    const answer = await call('/api/timeline', 'POST', inApp ? JSON.stringify({ id: sessionStorage.getItem(PROJECT) ?? '' }) : undefined)
    if (late()) return
    if (answer.status === 401) return stop(WORDS.old)
    if (!answer.ok) return notice(answer.status === 400 ? ((await answer.json()) as { error: string }).error : WORDS.failed)
    const found = (await answer.json()) as Timeline
    if (late()) return
    timeline = found
    session = 0
    notice(null)
    draw()
    if (tab === 'timeline') focusTop()
    say('Finished reading past sessions.')
  } catch {
    stop()
  } finally {
    if (run === timelineReads && button) button.disabled = stopped
  }
}
function stopTimeline() {
  timelineReads++
  timeline = null
  draw()
  focusTop()
  say('Stopped reading sessions.')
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
/** What was read, or what the answer rests on when no setting says it. */
const sourceList = (sources: Source[], guessed: boolean): Child[] => [
  guessed ? el('p', {}, GUESS) : sources.length === 0 && el('p', { class: 'where' }, 'No setting says so. This is how it works by default.'),
  sources.length > 0 && el('ul', { class: 'where' }, ...sources.map(sourceLine)),
]

function row(f: Finding): HTMLElement {
  return el('details', {},
    el('summary', {}, f.title, el('span', {}, agentName(f.agent))),
    el('div', { class: 'more' },
      el('p', {}, f.reason),
      ...sourceList(f.sources, f.guessed),
      el('h3', {}, f.fix.title),
      el('p', {}, f.fix.text),
      ...changes(f.fix),
      f.fix.changes.length > 0 && copyButton(f.fix, 'link'),
    ))
}

function fixPanel(f: Finding): HTMLElement {
  return el('div', { class: 'fix', id: 'fix', role: 'region', 'aria-labelledby': 'fix-title' },
    el('h2', { id: 'fix-title' }, f.fix.title),
    f.guessed && el('p', {}, GUESS),
    el('p', {}, f.fix.text),
    ...changes(f.fix),
    el('div', { class: 'act' }, f.fix.changes.length > 0 && copyButton(f.fix, 'go'), el('span', {}, 'TraceGuard never edits your files.')))
}

function drawReport(r: Report): Child[] {
  if (!r.agents.some((a) => a.found)) {
    return [
      el('h1', {}, 'No agents found.'),
      el('p', { class: 'why' }, `TraceGuard looked for ${joinWords(r.agents.map((a) => a.name as string))} in these places:`),
      ...r.agents.map((a) => el('section', {}, el('h2', {}, a.name), el('ul', { class: 'plain where' }, ...[...new Set(a.lookedIn as string[])].map((f) => el('li', {}, el('code', {}, f)))))),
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
        el('div', { class: 'more' }, el('ul', { class: 'plain' }, ...r.cannotSee.filter((c) => c.agent === a.id).map((c) => el('li', {}, ...c.text.split(/(--[\w-]+)/).map((part, i) => (i % 2 ? el('span', { class: 'flag' }, part) : part))))))))))
  return out
}

function draw() {
  if (!report) return
  for (const name of TABS) {
    if (name === tab) get(`tab-${name}`).setAttribute('aria-current', 'page')
    else get(`tab-${name}`).removeAttribute('aria-current')
  }
  const access = tab === 'access' && report.agents.some((a) => a.found)
  const shown = tab === 'used' ? drawUsed(report, { used, read: () => readUsed(true), stop: stopUsed, changes, copyButton }) : tab === 'timeline' ? drawTimeline(report, { timeline, chosen: session, read: readTimeline, stop: stopTimeline, choose: (i) => ((session = i), draw(), focusTop()) }) : tab === 'changed' ? drawChanged(report, draw, say) : access ? drawAccess(report, sourceList, say) : drawReport(report)
  get('main').replaceChildren(...shown.filter((c): c is Node => c instanceof Node))
}

for (const name of TABS) {
  const button = get(`tab-${name}`)
  button.dataset.text = button.textContent!
  button.addEventListener('click', () => {
    tab = name
    draw()
  })
}
get('rescan').addEventListener('click', () => (used ? readUsed(false) : inApp ? again() : load('/api/scan', 'POST')))
get('back').addEventListener('click', () => (history.state?.project ? history.back() : start(true)))
if (inApp) {
  addEventListener('popstate', async () => {
    if (stopped) return
    const id: unknown = history.state?.project
    if (typeof id !== 'string') return start(true)
    report = null
    forgetSessions()
    await reopen(id)
  })
}
get('quit').addEventListener('click', async () => {
  try {
    if (!(await call('/api/quit', 'POST')).ok) return notice("TraceGuard couldn't stop. Try again.")
  } catch {
    // It had already stopped.
  }
  stopped = true
  report = null
  forgetSessions()
  notice(null)
  header({ report: false })
  get('quit').hidden = true
  showScope()
  document.title = 'TraceGuard has stopped'
  get('main').replaceChildren(el('h1', {}, 'TraceGuard has stopped.'), el('p', { class: 'why' }, 'You can close this tab. To check another project, open TraceGuard again.'))
  focusTop()
})
get('main').append(el('h1', { class: 'quiet' }, 'Reading your settings…'))

if (!token) {
  get('main').replaceChildren(el('h1', {}, WORDS.noKey), el('p', { class: 'why' }, 'It holds a key for this session, so nobody else can open the report.'))
  get('scope').textContent = ''
  ;(get('rescan') as HTMLButtonElement).disabled = true
} else {
  if (inApp) keepOpen()
  if (!inApp) await load('/api/report', 'GET')
  else if (!sessionStorage.getItem(PROJECT)) await start(false)
  // Refreshed: show the same project again.
  else await reopen(sessionStorage.getItem(PROJECT)!)
  setInterval(async () => {
    if (stopped) return
    try {
      if ((await (inApp ? tell('here') : call('/api/alive'))).status === 401) stop(WORDS.old)
    } catch {
      stop()
    }
  }, 2000)
}

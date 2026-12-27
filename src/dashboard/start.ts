import type { AgentId } from '../model.ts'
import { el, get } from './dom.ts'
import { joinWords } from '../words.ts'

export interface Listed {
  platform: string
  hidden: number
  unread: string[]
  projects: { id: string; name: string; path: string; agents: AgentId[] }[]
}
/** What to open: a project from the list, or a pasted path. */
export type Pick = { id: string } | { path: string }

const NAMES: Record<AgentId, string> = { 'claude-code': 'Claude Code', codex: 'Codex', 'antigravity-cli': 'Antigravity CLI' }
const HELP: Record<string, [example: string, how: string]> = {
  win32: ['C:\\Users\\you\\code\\my-project', 'In File Explorer, right-click the folder and choose "Copy as path".'],
  darwin: ['/Users/you/code/my-project', 'In Finder, right-click the folder, hold Option and choose "Copy … as Pathname".'],
}
const OTHER: [string, string] = ['/home/you/code/my-project', 'Many file managers let you copy the path from the address bar.']
const looksLikePath = (text: string) => /^["']?([\\/~]|[a-z]:)/i.test(text)

/** Draws the start screen. `pick` returns what went wrong, or null when the report is showing. */
export function drawStart(listed: Listed, pick: (what: Pick) => Promise<string | null>, say: (text: string) => void): HTMLElement[] {
  const { projects, hidden, unread, platform } = listed
  const some = projects.length > 0
  const [example, how] = HELP[platform] ?? OTHER

  const error = el('p', { id: 'path-error', class: 'wrong', role: 'alert', hidden: true })
  const hint = el('p', { id: 'path-hint', class: 'quiet hint' }, how)
  const input = el('input', { id: 'path', type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: some ? `${projects[0]!.name}, or ${example}` : example, 'aria-describedby': 'path-hint' })
  const go = el('button', { type: 'submit', class: 'go' }, 'Check folder')
  const list = el('div', { id: 'projects' })
  const title = el('h2', {})

  const wrong = (text: string | null) => {
    error.hidden = text === null
    hint.hidden = text !== null
    error.textContent = text
    if (text === null) input.removeAttribute('aria-invalid')
    else input.setAttribute('aria-invalid', 'true')
    input.setAttribute('aria-describedby', text === null ? 'path-hint' : 'path-error')
  }
  const matches = () => {
    const text = input.value.trim().toLowerCase()
    if (text === '' || looksLikePath(text)) return projects
    return projects.filter((p) => text.split(/\s+/).every((w) => `${p.name} ${p.path}`.toLowerCase().includes(w)))
  }
  const open = async (what: Pick) => {
    const controls = [go, ...list.querySelectorAll('button')]
    controls.forEach((b) => (b.disabled = true))
    const problem = await pick(what)
    controls.forEach((b) => (b.disabled = false))
    if (problem === null) return
    wrong(problem)
    input.focus()
  }
  const show = () => {
    const found = matches()
    title.textContent = found.length === 0 ? 'Nothing matches' : `${found.length} ${found.length === 1 ? 'project' : 'projects'}`
    list.replaceChildren(...found.map((p) =>
      el('button', { type: 'button', class: 'project', click: () => open({ id: p.id }) },
        el('span', { class: 'name' }, p.name), el('span', { class: 'who' }, joinWords(p.agents.map((a) => NAMES[a]))), el('code', {}, p.path))))
    if (found.length === 0) list.append(el('p', { class: 'quiet' }, 'Clear the box to see every project, or paste a full folder path.'))
  }
  input.addEventListener('input', () => {
    wrong(null)
    if (!some) return
    const before = title.textContent
    show()
    if (title.textContent !== before) say(title.textContent!)
  })
  const form = el('form', {
    class: 'pick',
    submit: (e) => {
      e.preventDefault()
      const text = input.value.trim()
      const found = matches()
      if (looksLikePath(text) || !some) return void open({ path: text })
      if (text === '') wrong('Pick a project below, or paste a folder path first.')
      else if (found.length === 1) return void open({ id: found[0]!.id })
      else wrong(found.length === 0 ? 'No project matches. To check another folder, paste its full path.' : 'More than one project matches. Pick one below.')
      input.focus()
    },
  }, el('label', { for: 'path' }, some ? 'Find a project, or paste a folder path' : 'Paste a folder path'), el('div', { class: 'box' }, input, go), error, hint)

  if (some) show()
  const out: HTMLElement[] = [el('h1', { tabindex: '-1' }, some ? 'Which project do you want to check?' : 'No projects found.')]
  if (!some) out.push(el('p', { class: 'why' }, 'TraceGuard looked in the settings of Claude Code and Codex. You can still check any folder by pasting its path.'))
  out.push(form)
  const notes = [
    unread.length > 0 && el('p', { class: 'quiet hint' }, `TraceGuard couldn't read ${joinWords(unread)}, so some projects may be missing.`),
    hidden > 0 && el('p', { class: 'quiet hint' }, hidden === 1 ? "1 project isn't listed, because its path looks like it holds a secret." : `${hidden} projects aren't listed, because their paths look like they hold a secret.`),
  ].filter((n) => n !== false)
  if (some) out.push(el('section', {}, title, list, ...notes))
  else out.push(...notes)
  out.push(el('p', { class: 'foot' }, el('a', { href: '/licences.txt', target: '_blank', rel: 'noopener', class: 'link' }, 'Licences')))
  return out
}

/** Shows only the header parts this screen needs. */
export function header(parts: { report: boolean }) {
  for (const id of ['tabs', 'rescan']) get(id).hidden = !parts.report
  get('back').hidden = !parts.report
  get('quit').hidden = false
}

// What the double-click version adds to the dashboard server: listing and picking projects.
import * as path from 'node:path'
import { normal, type ScanContext } from './context.ts'
import { TAB_STATES, type Lifetime, type TabState } from './lifetime.ts'
import { findProjects } from './projects.ts'
import type { Reader } from './reader.ts'
import { scan, scanTimeline, scanUsed } from './scan.ts'

export type AppBase = Omit<ScanContext, 'project'>
export interface AppAnswer {
  status: number
  value: unknown
  /** Runs once the answer has been sent. */
  after?: () => void
}
export interface App {
  /** Answers a request that already passed the token, Host and Origin checks. Null means there is no such address. */
  respond(route: string, body: string): AppAnswer | null
}

export function makeApp(base: AppBase, life: Lifetime): App {
  // The page only ever sees these ids. Each belongs to one folder for as long as the app runs.
  const folders = new Map<string, string>()
  const idOf = (folder: string): string => {
    const key = normal({ ...base, project: folder }, folder)
    for (const [id, known] of folders) if (normal({ ...base, project: known }, known) === key) return id
    const id = `p${folders.size + 1}`
    folders.set(id, folder)
    return id
  }

  const refuse = (error: string) => ({ status: 400, value: { error } })
  const parse = (body: string): Record<string, unknown> | null => {
    try {
      return JSON.parse(body)
    } catch {
      // Handled as an empty request. The parser's message could repeat what was sent.
      return null
    }
  }

  const at = (body: string, answer: (folder: string) => unknown): AppAnswer => {
    const asked = parse(body)
    const known = typeof asked?.id === 'string' ? folders.get(asked.id) : undefined
    if (typeof asked?.id === 'string' && known === undefined) return refuse('TraceGuard no longer knows that project. Pick it from the list again.')
    const picked = known ?? (typeof asked?.path === 'string' ? tidy(asked.path, base.home) : '')
    const problem = folderProblem(picked, base.reader)
    if (problem) return refuse(problem)
    const folder = path.resolve(picked)
    return { status: 200, value: answer(folder) }
  }
  const open = (body: string, look: typeof scan = scan) => at(body, (folder) => ({ id: idOf(folder), report: look({ ...base, project: folder }) }))

  return {
    respond(route, body) {
      if (route === 'GET /api/projects') {
        const { projects, hidden, unread } = findProjects(base)
        return { status: 200, value: { platform: base.platform, hidden, unread, projects: projects.map((p) => ({ id: idOf(p.folder), name: p.name, path: p.path, agents: p.agents })) } }
      }
      if (route === 'POST /api/tab') {
        const tab = parse(body)
        if (typeof tab?.id !== 'string' || tab.id.length > 64 || !TAB_STATES.includes(tab.state)) return refuse('Not a tab.')
        life.tab(tab.id, tab.state as TabState)
        return { status: 200, value: { ok: true } }
      }
      if (route === 'POST /api/quit') return { status: 200, value: { ok: true }, after: () => life.stop() }
      if (route === 'POST /api/open') return open(body)
      if (route === 'POST /api/used') return open(body, scanUsed)
      if (route === 'POST /api/timeline') return at(body, (folder) => scanTimeline({ ...base, project: folder }))
      return null
    },
  }
}

/** Windows adds quotes when a path is copied, and people type ~ for their own folder. */
function tidy(pasted: string, home: string): string {
  const text = pasted.trim().replace(/^(["'])(.*)\1$/s, '$2').trim()
  return /^~(?=[\\/]|$)/.test(text) ? path.join(home, text.slice(1)) : text
}

/** Says in plain words why a folder can't be used, without repeating it. Null when it can. */
function folderProblem(folder: string, reader: Reader): string | null {
  if (folder === '') return 'Paste a folder path first.'
  // Even checking whether such a folder exists would contact the other computer.
  if (/^[\\/]{2}/.test(folder)) return "TraceGuard can't check a folder on another computer. Pick one on this computer."
  if (!path.isAbsolute(folder)) return 'Paste the full path, from the drive or the top folder down.'
  if (reader.isFolder(folder)) return null
  const there = reader.exists(folder)
  if (there === null && !folder.includes('\0')) return "TraceGuard isn't allowed to open that folder."
  return there ? 'That is a file, not a folder. Paste the path of the folder it is in.' : "That folder doesn't exist. Check the path and try again."
}

// Reads which tools Claude Code used in past sessions. Only runs when someone asks for it.
// Messages, replies and results are never passed on. Commands and paths go straight to the
// caller, which turns them into counts.
import * as path from 'node:path'
import { isInside, normal, type ScanContext } from '../context.ts'

/** One thing an agent did. This is raw text from a session, so it must never be kept or shown. */
export type Use =
  /** `search` looks through everything below the path. `astray` means its pattern may lead elsewhere. */
  | { kind: 'read' | 'write'; path: string; search?: boolean; astray?: boolean }
  | { kind: 'command'; tool: 'Bash' | 'PowerShell'; text: string }
  | { kind: 'site'; domain: string }
  | { kind: 'search' }
  | { kind: 'mcp'; name: string }

export interface SessionCount {
  sessions: number
  /** Session files or folders that could not be read. */
  unreadable: number
  /** Lines or tool calls that TraceGuard doesn't know, or that have no clear answer. */
  unknown: number
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null)

/** Reading more than this would freeze the page. */
const MOST_TEXT = 512 * 1024 * 1024
/** In milliseconds. Whatever is in the files, reading them ends soon after this. */
const MOST_TIME = 20_000
/** No real path is longer. */
const LONGEST_PATH = 4096
/** A file with this many broken lines is not a session. */
const MOST_BROKEN = 1000
const AN_HOUR = 60 * 60 * 1000

/** Claude Code names a project's folder after its path, with a dash for everything but letters and numbers. */
export const sessionFolder = (project: string) => project.replace(/[^A-Za-z0-9]/g, '-')

/**
 * `onUse` gets `sure: false` for a call that may not have run.
 * `blind` means something could not be understood at all, so any access could be missing from the answer.
 */
export function readClaudeSessions(ctx: ScanContext, since: Date, now: Date, onUse: (use: Use, at: Date, sure: boolean) => void, mostTime = MOST_TIME): SessionCount & { blind: boolean } {
  const count = { sessions: 0, unreadable: 0, unknown: 0, blind: false }
  const unreadable = () => (count.unreadable++, (count.blind = true), false)
  const strange = () => (count.unknown++, (count.blind = true))
  let left = MOST_TEXT
  const stopAt = performance.now() + mostTime
  const late = () => performance.now() >= stopAt
  const config = ctx.env.CLAUDE_CONFIG_DIR ? path.resolve(ctx.home, ctx.env.CLAUDE_CONFIG_DIR) : path.join(ctx.home, '.claude')
  const all = path.join(config, 'projects')
  const wanted = normal(ctx, sessionFolder(ctx.project))
  for (const name of list(all).filter((n) => normal(ctx, n) === wanted)) {
    const folder = path.join(all, name)
    if (!staysIn(folder, all)) {
      unreadable()
      continue
    }
    for (const file of list(folder).filter((f) => f.endsWith('.jsonl'))) {
      const main = readFile(path.join(folder, file), folder)
      // Helper agents keep their own files.
      const helpers = path.join(folder, file.slice(0, -'.jsonl'.length), 'subagents')
      const linked = ctx.reader.exists(helpers) !== false && !staysIn(helpers, folder)
      if (linked) unreadable()
      const results = (linked ? [] : list(helpers)).filter((f) => f.endsWith('.jsonl')).map((f) => readFile(path.join(helpers, f), folder))
      if ([main, ...results].includes(true)) count.sessions++
    }
  }
  return count

  function list(folder: string): string[] {
    const names = ctx.reader.list(folder)
    if (names === null) unreadable()
    return names ?? []
  }

  /** A link could lead to another project's sessions. */
  function staysIn(file: string, folder: string): boolean {
    const [real, parent] = [ctx.reader.real(file), ctx.reader.real(folder)]
    return real !== null && parent !== null && isInside(ctx, real, parent)
  }

  /** True when the file has something from this project in the period. */
  function readFile(file: string, folder: string): boolean {
    if (!staysIn(file, folder)) return unreadable()
    const changed = ctx.reader.changed(file)
    if (changed !== null && changed < since.getTime()) return false
    if (left <= 0 || late()) return unreadable()
    const read = ctx.reader.readSession(file)
    if (read.status !== 'ok') return unreadable()
    left -= Buffer.byteLength(read.text)
    if (left < 0) return unreadable()

    // Two projects can share a folder name, so the first path inside decides, before anything is counted.
    let start: string | null = null
    let talked = false
    for (const { value } of entries(read.text)) {
      if (!value) continue
      talked = true
      if ((start = text(value.cwd))) break
    }
    if (!talked) {
      // Some files hold no conversation. One that is all broken lines is a different matter.
      for (const { broken } of entries(read.text)) if (broken) strange()
      return false
    }
    if (!start) return strange(), false
    if (normal(ctx, start) !== normal(ctx, ctx.project)) return false

    const waiting = new Map<string, { use: Use | null; at: Date }>()
    /** Calls that were too old or already counted as unclear, so an answer to them is no surprise. */
    const passed = new Set<string>()
    const repeated = new Set<string>()
    let active = false
    for (const { value, broken } of entries(read.text)) {
      if (late()) {
        unreadable()
        break
      }
      if (broken) strange()
      if (!value) continue
      const at = new Date(text(value.timestamp) ?? NaN)
      // A time that hasn't come yet can't be trusted.
      if (Number.isNaN(at.getTime()) || at.getTime() > now.getTime() + AN_HOUR) {
        strange()
        continue
      }
      const early = at < since
      if (!early) active = true
      const byAgent = value.type === 'assistant'
      const parts = isObject(value.message) ? value.message.content : undefined
      // Your own messages can be plain text.
      if (!Array.isArray(parts)) {
        if (!early && (byAgent || typeof parts !== 'string')) strange()
        continue
      }
      if (early) {
        // Too old to count, but an answer to it can come later.
        for (const part of parts) if (isObject(part) && part.type === 'tool_use' && typeof part.id === 'string') passed.add(part.id)
        continue
      }
      for (const part of parts) {
        const type = isObject(part) ? text(part.type) : null
        if (!isObject(part) || !type || !(byAgent ? AGENT_PARTS : USER_PARTS).has(type)) strange()
        else if (type === 'tool_use') {
          const id = text(part.id)
          const name = text(part.name)
          const use = name ? useOf(name, isObject(part.input) ? part.input : {}, text(value.cwd) ?? ctx.project) : undefined
          const same = id ? waiting.get(id) : undefined
          // Two calls with one id: nobody can say which one the answer is for.
          if (id && (same || passed.has(id))) {
            strange()
            repeated.add(id)
            waiting.delete(id)
            if (same?.use) onUse(same.use, same.at, false)
          }
          if (!id || use === undefined) {
            strange()
            if (id) passed.add(id)
          } else waiting.set(id, { use, at })
        } else if (type === 'tool_result') {
          const id = text(part.tool_use_id)
          const call = id ? waiting.get(id) : undefined
          if (!id || !call) {
            if (!id || !passed.has(id)) strange()
            continue
          }
          waiting.delete(id)
          if (!call.use) continue
          const given = value.permissionDecision
          const decision = isObject(given) ? given.decision : given === undefined || given === null ? null : given
          if (decision === 'reject') continue
          // A call that failed may never have started.
          const sure = !repeated.has(id) && (decision === 'accept' || decision === null) && (part.is_error === false || part.is_error === undefined || part.is_error === null)
          if (!sure) count.unknown++
          onUse(call.use, call.at, sure)
        }
      }
    }
    // No answer was saved, so it may not have run.
    for (const { use, at } of waiting.values()) if (use) count.unknown++, onUse(use, at, false)
    return active
  }
}

/** The lines of a session that are part of the conversation, one at a time. */
function* entries(all: string): Generator<{ value?: Json; broken?: true }> {
  let broken = 0
  for (let from = 0; from < all.length; ) {
    const stop = all.indexOf('\n', from)
    const to = stop === -1 ? all.length : stop
    const line = all.slice(from, to)
    from = to + 1
    if (line.trim() === '') continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      yield { broken: true }
      if (++broken >= MOST_BROKEN) return
      continue
    }
    if (!isObject(value)) yield { broken: true }
    else if (value.type === 'assistant' || value.type === 'user') yield { value }
    // Something with a message that isn't a known repeat of one could be a new kind of conversation.
    else if (isObject(value.message) && value.type !== 'api-request-blob') yield { broken: true }
  }
}

const AGENT_PARTS = new Set(['text', 'thinking', 'redacted_thinking', 'tool_use'])
const USER_PARTS = new Set(['text', 'image', 'document', 'tool_result'])

const READS: Record<string, string> = { Read: 'file_path', NotebookRead: 'notebook_path', Glob: 'path', Grep: 'path', LS: 'path' }
const WRITES: Record<string, string> = { Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }
/** Tools that need none of the access in the report. Helpers they start have their own files. */
const NO_ACCESS = new Set([
  'Agent', 'AskUserQuestion', 'BashOutput', 'CronCreate', 'CronDelete', 'CronList', 'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'ExitWorktree', 'KillBash', 'KillShell',
  'ListAgents', 'PushNotification', 'ReportFindings', 'ScheduleWakeup', 'SendMessage', 'Skill', 'SlashCommand',
  'StructuredOutput', 'Task', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop', 'TaskUpdate', 'TodoRead', 'TodoWrite', 'ToolSearch', 'Workflow',
])

/** Null for tools that need no access. Undefined for an unknown tool, or a known one in an unknown shape. */
function useOf(name: string, input: Json, cwd: string): Use | null | undefined {
  const file = Object.hasOwn(READS, name) ? READS[name]! : Object.hasOwn(WRITES, name) ? WRITES[name]! : null
  if (file) {
    const given = text(input[file])
    // Searches look in the current folder unless they name another.
    if ((!given && file !== 'path') || (given ?? '').length > LONGEST_PATH) return undefined
    const at = path.resolve(cwd, given ?? '.')
    if (file !== 'path') return { kind: Object.hasOwn(READS, name) ? 'read' : 'write', path: at }
    // Only a Glob's pattern is a path. In Grep that is "glob".
    const pattern = text(name === 'Glob' ? input.pattern : input.glob) ?? ''
    return { kind: 'read', path: at, search: true, astray: /(^|[\\/{,])\.\.([\\/]|$)|^[\\/~]|^[a-z]:/i.test(pattern) }
  }
  if (name === 'Bash' || name === 'PowerShell') {
    const command = text(input.command)
    return command ? { kind: 'command', tool: name, text: command } : undefined
  }
  if (name === 'WebSearch') return { kind: 'search' }
  if (name === 'WebFetch') {
    try {
      return { kind: 'site', domain: new URL(text(input.url) ?? '').hostname.toLowerCase() }
    } catch {
      return undefined
    }
  }
  if (name === 'ReadMcpResourceTool' || name === 'ListMcpResourcesTool' || name === 'ReadMcpResourceDirTool') {
    const server = text(input.server)
    return server ? { kind: 'mcp', name: `mcp__${server.replace(/[^\w-]/g, '_')}__` } : undefined
  }
  if (name.startsWith('mcp__')) return { kind: 'mcp', name }
  return NO_ACCESS.has(name) ? null : undefined
}

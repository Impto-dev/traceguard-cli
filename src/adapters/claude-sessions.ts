// Reads which tools Claude Code used in past sessions. Only runs when someone asks for it.
// Messages, replies and results are never passed on. Commands and paths go straight to the
// caller, which turns them into counts.
import * as path from 'node:path'
import { isInside, normal, type ScanContext } from '../context.ts'
import type { Line } from '../reader.ts'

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

/** Characters of calls to remember from one file while waiting for their answers. No real session comes close. */
const MOST_HELD = 64 * 1024 * 1024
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
    if (late()) return unreadable()
    const read = ctx.reader.readSession(file)
    if (read.status !== 'ok') return unreadable()

    // Two projects can share a folder name, so the first path inside decides, before anything is counted.
    let start: string | null = null
    let talked = false
    let bad = 0
    for (const { value, broken, lost } of entries(read.lines())) {
      if (lost || late()) return unreadable()
      if (broken) bad++
      if (!value) continue
      talked = true
      if ((start = text(value.cwd))) break
    }
    if (!talked) {
      // Some files hold no conversation. One that is all broken lines is a different matter.
      while (bad-- > 0) strange()
      return false
    }
    if (!start) return strange(), false
    if (normal(ctx, start) !== normal(ctx, ctx.project)) return false

    const waiting = new Map<string, { uses: Use[]; at: Date; doubt: boolean }>()
    /** Calls that were too old or already counted as unclear, so an answer to them is no surprise. */
    const passed = new Set<string>()
    const repeated = new Set<string>()
    let active = false
    let held = 0
    for (const { value, broken, lost } of entries(read.lines())) {
      if (lost || held > MOST_HELD || late()) {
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
        for (const part of parts) if (isObject(part) && part.type === 'tool_use' && typeof part.id === 'string') passed.add(part.id), (held += part.id.length)
        continue
      }
      for (const part of parts) {
        const type = isObject(part) ? text(part.type) : null
        if (!isObject(part) || !type || !(byAgent ? AGENT_PARTS : USER_PARTS).has(type)) strange()
        else if (type === 'tool_use') {
          const id = text(part.id)
          const name = text(part.name)
          const uses = name ? usesOf(name, isObject(part.input) ? part.input : {}, text(value.cwd) ?? ctx.project) : undefined
          for (const u of uses ?? []) held += u.kind === 'command' ? u.text.length : u.kind === 'read' || u.kind === 'write' ? u.path.length : 0
          held += id?.length ?? 0
          const same = id ? waiting.get(id) : undefined
          // Two calls with one id: nobody can say which one the answer is for.
          if (id && (same || passed.has(id))) {
            strange()
            repeated.add(id)
            waiting.delete(id)
            for (const use of same?.uses ?? []) onUse(use, same!.at, false)
          }
          if (!id || !uses) {
            strange()
            if (id) passed.add(id)
          } else waiting.set(id, { uses, at, doubt: name === 'SendUserFile' })
        } else if (type === 'tool_result') {
          const id = text(part.tool_use_id)
          const call = id ? waiting.get(id) : undefined
          if (!id || !call) {
            if (!id || !passed.has(id)) strange()
            continue
          }
          waiting.delete(id)
          if (call.uses.length === 0) continue
          const given = value.permissionDecision
          const decision = isObject(given) ? given.decision : given === undefined || given === null ? null : given
          if (decision === 'reject') continue
          // A call that failed may never have started.
          const sure = !repeated.has(id) && (decision === 'accept' || decision === null) && (part.is_error === false || part.is_error === undefined || part.is_error === null)
          if (!sure) count.unknown++
          // Claude Code doesn't say which rule lets it send a file, so that proves nothing about one.
          for (const use of call.uses) onUse(use, call.at, sure && !call.doubt)
        }
      }
    }
    // No answer was saved, so it may not have run.
    for (const { uses, at } of waiting.values()) {
      if (uses.length) count.unknown++
      for (const use of uses) onUse(use, at, false)
    }
    return active
  }
}

/** Every line of a session. One that isn't part of the conversation gives an empty answer, so the caller can still stop there. */
function* entries(lines: Iterable<Line>): Generator<{ value?: Json; broken?: true; lost?: true }> {
  let broken = 0
  for (const line of lines) {
    if (typeof line !== 'string') {
      yield line.bad === 'lost' ? { lost: true } : { broken: true }
      if (++broken >= MOST_BROKEN) return
      continue
    }
    if (line.trim() === '') {
      yield {}
      continue
    }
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
    else yield {}
  }
}

const AGENT_PARTS = new Set(['text', 'thinking', 'redacted_thinking', 'tool_use'])
const USER_PARTS = new Set(['text', 'image', 'document', 'tool_result'])

const READS: Record<string, string> = { Read: 'file_path', NotebookRead: 'notebook_path', Glob: 'path', Grep: 'path', LS: 'path' }
const WRITES: Record<string, string> = { Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }
/** Tools that need none of the access in the report. Helpers they start have their own files. */
const NO_ACCESS = new Set([
  'Agent', 'AskUserQuestion', 'BashOutput', 'CronCreate', 'CronDelete', 'CronList', 'EndConversation', 'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'ExitWorktree', 'KillBash', 'KillShell',
  'ListAgents', 'ListConnectors', 'ListPlugins', 'ListSkills', 'MarkChapter', 'PushNotification', 'ReadNotifications', 'ReportFindings', 'ScheduleWakeup',
  'SearchMcpRegistry', 'SearchPlugins', 'SearchSkills', 'SendMessage', 'Skill', 'SlashCommand', 'StructuredOutput', 'SubagentHandback', 'SuggestConnectors', 'SuggestPluginInstall', 'SuggestSkills', 'Task', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop', 'TaskUpdate', 'TodoRead', 'TodoWrite', 'ToolSearch', 'WaitForMcpServers', 'Workflow',
])

/** Empty for tools that need no access. Undefined for an unknown tool, or a known one in an unknown shape. */
function usesOf(name: string, input: Json, cwd: string): Use[] | undefined {
  if (NO_ACCESS.has(name)) return []
  if (name === 'SendUserFile') {
    const files = Array.isArray(input.files) ? input.files.map(text) : []
    if (files.length === 0 || !files.every((f) => f !== null && f.length <= LONGEST_PATH)) return undefined
    return files.map((f) => ({ kind: 'read', path: path.resolve(cwd, f!) }))
  }
  const use = useOf(name, input, cwd)
  return use && [use]
}

function useOf(name: string, input: Json, cwd: string): Use | undefined {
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
  // Monitor runs its command in Bash, under the rules for Bash.
  if (name === 'Bash' || name === 'PowerShell' || name === 'Monitor') {
    const command = text(input.command)
    return command ? { kind: 'command', tool: name === 'PowerShell' ? name : 'Bash', text: command } : undefined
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
  return name.startsWith('mcp__') ? { kind: 'mcp', name } : undefined
}

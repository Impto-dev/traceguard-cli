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
  /** Null when it may have run any command. */
  | { kind: 'command'; tool: 'Bash' | 'PowerShell'; text: string | null }
  | { kind: 'site'; domain: string }
  | { kind: 'search' }
  | { kind: 'mcp'; name: string }

interface Call {
  uses: Use[]
  at: Date
  /** It worked, but that doesn't prove each of these happened. */
  doubt: boolean
}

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
/** What remembering anything costs, however short it is. */
const ENTRY = 100
/** A line this long is checked before it is parsed. */
const LONG_LINE = 1024 * 1024
/** Lists, objects and commas in one line. Each costs far more memory than it takes in the file. */
const MOST_PARTS = 500_000
/** More files than this in one call is not real. */
const MOST_FILES = 1000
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

    const waiting = new Map<string, Call>()
    /** Calls that were too old or already counted as unclear, so an answer to them is no surprise. */
    const passed = new Set<string>()
    const repeated = new Set<string>()
    let ours = false
    let active = false
    let held = 0
    let stopped = false
    /** Checked before every step that a file could repeat without end. */
    const stop = () => {
      if (!stopped && (held > MOST_HELD || late())) {
        stopped = true
        unreadable()
      }
      return stopped
    }
    const hold = (...kept: (string | null)[]) => {
      for (const k of kept) held += (k?.length ?? 0) + ENTRY
    }
    const report = ({ uses, at, doubt }: Call, sure: boolean) => {
      for (const use of uses) {
        if (stop()) return
        onUse(use, at, sure && !doubt)
      }
    }
    // The file is opened once, so what is checked here is what gets counted.
    for (const { value, broken, lost } of entries(read.lines())) {
      if (lost) {
        stopped = true
        unreadable()
      }
      if (stop()) break
      if (broken) strange()
      if (!value) continue
      if (!ours) {
        // Two projects can share a folder name, so the first path inside decides, before anything is counted.
        const start = text(value.cwd)
        if (!start || start.length > LONGEST_PATH) return strange(), false
        if (normal(ctx, start) !== normal(ctx, ctx.project)) return false
        ours = true
      }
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
        for (const part of parts) {
          if (stop()) break
          if (isObject(part) && part.type === 'tool_use' && typeof part.id === 'string') passed.add(part.id), hold(part.id)
        }
        continue
      }
      for (const part of parts) {
        if (stop()) break
        const type = isObject(part) ? text(part.type) : null
        if (!isObject(part) || !type || !(byAgent ? AGENT_PARTS : USER_PARTS).has(type)) strange()
        else if (type === 'tool_use') {
          const id = text(part.id)
          const name = text(part.name)
          const input = isObject(part.input) ? part.input : {}
          const cwd = text(value.cwd) ?? ctx.project
          const uses = name && cwd.length <= LONGEST_PATH ? usesOf(name, input, cwd) : undefined
          hold(id, ...(uses ?? []).flatMap((u) => Object.values(u).filter((v) => typeof v === 'string')))
          const same = id ? waiting.get(id) : undefined
          // Two calls with one id: nobody can say which one the answer is for.
          if (id && (same || passed.has(id))) {
            strange()
            repeated.add(id)
            waiting.delete(id)
            if (same) report(same, false)
          }
          if (!id || !uses) {
            strange()
            if (id) passed.add(id)
          } else waiting.set(id, { uses, at, doubt: UNCLEAR.has(name!) || input.run_in_background === true })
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
          report(call, sure)
        }
      }
    }
    // No answer was saved, so it may not have run.
    for (const call of waiting.values()) {
      if (stop()) break
      if (call.uses.length) count.unknown++
      report(call, false)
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
      if (line.length > LONG_LINE && tooManyParts(line)) throw new SyntaxError()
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

/** Text can hold any number of brackets, so only those outside it count. */
function tooManyParts(line: string): boolean {
  let parts = 0
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i)
    if (c === 34) {
      // To the end of the text. A quote after an odd number of backslashes is still inside.
      for (let end = i; ; ) {
        end = line.indexOf('"', end + 1)
        if (end === -1) return false
        let slashes = 0
        while (line.charCodeAt(end - 1 - slashes) === 92) slashes++
        if (slashes % 2 === 0) {
          i = end
          break
        }
      }
    } else if ((c === 44 || c === 91 || c === 123) && ++parts > MOST_PARTS) return true
  }
  return false
}

const AGENT_PARTS = new Set(['text', 'thinking', 'redacted_thinking', 'tool_use'])
const USER_PARTS = new Set(['text', 'image', 'document', 'tool_result'])

const READS: Record<string, string> = { Read: 'file_path', NotebookRead: 'notebook_path', Glob: 'path', Grep: 'path', LS: 'path' }
const WRITES: Record<string, string> = { Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }
/** Tools that need none of the access in the report. Helpers they start have their own files. */
const NO_ACCESS = new Set([
  'Agent', 'AskUserQuestion', 'BashOutput', 'CronCreate', 'CronDelete', 'CronList', 'EndConversation', 'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'ExitWorktree', 'KillBash', 'KillShell',
  'ListAgents', 'ListConnectors', 'ListPlugins', 'ListSkills', 'MarkChapter', 'PushNotification', 'ReadNotifications', 'ReportFindings', 'ScheduleWakeup',
  'SearchMcpRegistry', 'SearchPlugins', 'SearchSkills', 'SendMessage', 'StructuredOutput', 'SubagentHandback', 'SuggestConnectors', 'SuggestPluginInstall', 'SuggestSkills', 'Task', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop', 'TaskUpdate', 'TodoRead', 'TodoWrite', 'ToolSearch', 'WaitForMcpServers', 'Workflow', 'propose_skills',
])

/**
 * An answer from these doesn't prove what happened. A skill's own commands are never saved. Monitor answers when its
 * command starts, not when it ends. Claude Code doesn't say which rule lets it send a file.
 */
const UNCLEAR = new Set(['Monitor', 'SendUserFile', 'Skill', 'SlashCommand'])

/** Empty for tools that need no access. Undefined for an unknown tool, or a known one in an unknown shape. */
function usesOf(name: string, input: Json, cwd: string): Use[] | undefined {
  if (NO_ACCESS.has(name)) return []
  if (name === 'SendUserFile') {
    const files = Array.isArray(input.files) && input.files.length <= MOST_FILES ? input.files.map(text) : []
    if (files.length === 0 || !files.every((f) => f !== null && f.length <= LONGEST_PATH)) return undefined
    return files.map((f) => ({ kind: 'read', path: path.resolve(cwd, f!) }))
  }
  if (name === 'Skill' || name === 'SlashCommand') {
    const [part] = (text(input.skill) ?? text(input.command))?.slice(0, LONGEST_PATH).replace(/^\//, '').split(/\s/) ?? []
    if (!part) return undefined
    // A part of a text keeps all of it in memory, so make a copy.
    const skill = Buffer.from(part).toString()
    // "docs:pdf" can come from a plugin or from an MCP server called docs.
    const server = skill.startsWith('mcp__') ? skill : skill.includes(':') ? `mcp__${skill.split(':')[0]}__` : null
    // A skill can run commands that a rule allows, in either shell.
    const any = (['Bash', 'PowerShell'] as const).map((tool): Use => ({ kind: 'command', tool, text: null }))
    return server ? [...any, { kind: 'mcp', name: server }] : any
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

/** Every tool that usesOf understands. scripts/check-tools.mjs compares it with Claude Code's own list. */
export const KNOWN_TOOLS: ReadonlySet<string> = new Set([
  ...NO_ACCESS, ...UNCLEAR, ...Object.keys(READS), ...Object.keys(WRITES),
  'Bash', 'ListMcpResourcesTool', 'PowerShell', 'ReadMcpResourceDirTool', 'ReadMcpResourceTool', 'WebFetch', 'WebSearch',
])

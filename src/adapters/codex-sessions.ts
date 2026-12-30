// Reads what Codex did in past sessions. The format is from Codex's own source, checked with 0.180.
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isInside, isWindows, normal, type ScanContext } from '../context.ts'
import { AN_HOUR, ENTRY, isObject, LONGEST_PATH, MOST_BROKEN, MOST_HELD, MOST_TIME, parseLine, text, type Json, type SessionCount, type Use } from '../sessions.ts'

/** Year, month and day. */
const DEEPEST = 3
/** More files than this in one edit is not real. */
const MOST_FILES = 1000

export const codexHome = (ctx: ScanContext) => (ctx.env.CODEX_HOME ? path.resolve(ctx.project, ctx.env.CODEX_HOME) : path.join(ctx.home, '.codex'))

/** Items that need none of the access in the report. Codex keeps what a helper did in the helper's own file. */
const NO_ACCESS = new Set([
  'UserMessage', 'AgentMessage', 'Reasoning', 'Plan', 'HookPrompt', 'FunctionCallOutput', 'CollabAgentToolCall', 'SubAgentActivity',
  'ContextCompaction', 'EnteredReviewMode', 'ExitedReviewMode', 'ImageGeneration',
  // A tool that the app around Codex adds. No setting here gives it.
  'DynamicToolCall',
])
const EXTENSIONS: Record<string, 'search' | 'none'> = { 'web.search': 'search', 'image_gen.generation': 'none', 'clock.sleep': 'none' }

type Answer = { uses: Use[]; sure: boolean } | 'refused' | 'unclear'

export function readCodexSessions(ctx: ScanContext, since: Date, now: Date, onUse: (use: Use, at: Date, sure: boolean) => void, mostTime = MOST_TIME): SessionCount {
  const count = { sessions: 0, unreadable: 0, unknown: 0, blind: false }
  const unreadable = () => (count.unreadable++, (count.blind = true), false)
  const strange = () => (count.unknown++, (count.blind = true))
  const stopAt = performance.now() + mostTime
  const late = () => performance.now() >= stopAt
  let held = 0
  let stopped = false
  const stop = () => {
    if (!stopped && (held > MOST_HELD || late())) {
      stopped = true
      unreadable()
    }
    return stopped
  }
  const hold = (...kept: string[]) => {
    for (const k of kept) held += k.length + ENTRY
  }
  /** A helper belongs to the session that started it. */
  const sessions = new Set<string>()
  /** Codex can copy an item to another file, when a session is forked or taken back a step. */
  const done = new Set<string>()

  const home = codexHome(ctx)
  // Archived sessions move to a folder of their own.
  for (const name of ['sessions', 'archived_sessions']) walk(path.join(home, name), home, 0)
  count.sessions = sessions.size
  return count

  function walk(folder: string, parent: string, depth: number): void {
    if (stop()) return
    if (ctx.reader.exists(folder) === false) return
    if (!staysIn(folder, parent)) return void unreadable()
    const names = ctx.reader.list(folder)
    if (names === null) return void unreadable()
    for (const name of names) {
      if (stop()) return
      const at = path.join(folder, name)
      if (/^rollout-.*\.jsonl(\.zst)?$/i.test(name)) readFile(at, folder)
      else if (depth < DEEPEST && /^\d+$/.test(name)) walk(at, folder, depth + 1)
    }
  }

  /** A link could lead to something else. */
  function staysIn(file: string, folder: string): boolean {
    const [real, parent] = [ctx.reader.real(file), ctx.reader.real(folder)]
    return real !== null && parent !== null && isInside(ctx, real, parent)
  }

  function readFile(file: string, folder: string): void {
    const changed = ctx.reader.changed(file)
    if (changed !== null && changed < since.getTime()) return
    if (!staysIn(file, folder)) return void unreadable()
    const read = ctx.reader.readSession(file)
    // Codex may have just moved or packed it.
    if (read.status !== 'ok') return void unreadable()

    let thread: string | null = null
    let session = ''
    /** Lines before this one were copied from the session it was forked from. */
    let first = 0
    let broken = 0
    /** Calls without an answer yet, and scripts that still run. The value says if they matter. */
    const open = new Map<string, { script: boolean; cell: string | null; counts: boolean }>()
    const running = new Map<string, boolean>()
    const turns = new Set<string>()

    for (const line of read.lines()) {
      if (typeof line !== 'string' && line.bad === 'lost') {
        unreadable()
        return
      }
      if (stop()) return
      if (line === '') continue
      const value = typeof line === 'string' ? parseLine(line) : undefined
      const body = isObject(value) && isObject(value.payload) ? value.payload : null
      if (!isObject(value) || !body) {
        strange()
        // Every project shares these folders, so a file that starts with something else could be this project's.
        if (thread === null || ++broken >= MOST_BROKEN) return
        continue
      }
      if (thread === null) {
        const cwd = text(body.cwd)
        const id = text(body.id)
        if (value.type !== 'session_meta' || !cwd || !id || cwd.length > LONGEST_PATH || id.length > LONGEST_PATH) return void strange()
        if (normal(ctx, cwd) !== normal(ctx, ctx.project)) return
        thread = id
        session = text(body.session_id) ?? id
        first = Math.max(...[body.subagent_history_start_ordinal, body.forked_from_ordinal_exclusive].map((n) => (typeof n === 'number' ? n : 0)))
        // The older format leaves commands out.
        if (body.history_mode !== 'paginated') return void strange()
        continue
      }
      if (typeof value.ordinal === 'number' && value.ordinal < first) continue
      const at = new Date(text(value.timestamp) ?? NaN)
      // A time that hasn't come yet can't be trusted.
      if (Number.isNaN(at.getTime()) || at.getTime() > now.getTime() + AN_HOUR) {
        strange()
        continue
      }
      const counts = at >= since
      if (value.type === 'response_item') follow(body, counts)
      else if (value.type === 'event_msg') {
        const turn = text(body.turn_id)
        if ((body.type === 'task_started' || body.type === 'turn_started') && turn && counts) turns.add(turn), hold(turn)
        else if ((body.type === 'task_complete' || body.type === 'turn_complete' || body.type === 'turn_aborted') && turn) turns.delete(turn)
        // Nothing else in the file names a command that ran.
        if (body.type !== 'item_completed') continue
        // Copied from another session, which has its own file.
        if (text(body.thread_id) !== null && body.thread_id !== thread) continue
        if (!counts) continue
        note(body.item, at)
      }
      if (counts && !sessions.has(session)) sessions.add(session), hold(session)
    }
    if (thread === null) return
    // A command that was cut off leaves no trace, but the call or turn around it has no end.
    for (const { counts } of open.values()) if (counts) strange()
    for (const counts of running.values()) if (counts) strange()
    if (turns.size) strange()

    function follow(part: Json, counts: boolean): void {
      const id = text(part.call_id)
      if (part.type === 'custom_tool_call' || part.type === 'function_call') {
        if (!id) return void (counts && strange())
        const cell = part.name === 'wait' ? cellOf(part.arguments) : null
        open.set(id, { script: part.name === 'exec' || part.name === 'wait', cell, counts })
        hold(id, cell ?? '')
      } else if (part.type === 'custom_tool_call_output' || part.type === 'function_call_output') {
        const call = id ? open.get(id) : undefined
        // An answer to a call from before the fork.
        if (!id || !call) return
        open.delete(id)
        if (!call.script) return
        const says = /^Script (completed|failed|running with cell ID (\S{1,64}))/.exec(statusOf(part.output))
        if (says?.[2]) running.set(says[2], call.counts), hold(says[2])
        else {
          if (call.cell) running.delete(call.cell)
          // It was stopped, or the answer is new to TraceGuard.
          if (!says && call.counts) strange()
        }
      }
    }
  }

  function note(item: unknown, at: Date): void {
    if (!isObject(item)) return void strange()
    const id = text(item.id)
    if (id) {
      if (done.has(id)) return
      done.add(id)
      hold(id)
    }
    const answer = answerOf(ctx, item)
    if (answer === 'unclear') return void strange()
    if (answer === 'refused' || answer.uses.length === 0) return
    if (!answer.sure) count.unknown++
    for (const use of answer.uses) {
      if (stop()) return
      onUse(use, at, answer.sure)
    }
  }
}

/** The script that a "wait" call waits for. */
function cellOf(given: unknown): string | null {
  const value = typeof given === 'string' ? parseLine(given) : given
  return isObject(value) ? text(value.cell_id) : null
}

/** Only the first words, which say how the script ended. What it printed comes after. */
function statusOf(output: unknown): string {
  const start = Array.isArray(output) && isObject(output[0]) ? output[0].text : output
  return (text(start) ?? '').slice(0, 200)
}

function answerOf(ctx: ScanContext, item: Json): Answer {
  const type = text(item.type) ?? ''
  if (NO_ACCESS.has(type)) return { uses: [], sure: true }
  if (type === 'Extension') {
    const kind = text(item.kind) ?? ''
    const known = Object.hasOwn(EXTENSIONS, kind) ? EXTENSIONS[kind] : null
    return !known ? 'unclear' : { uses: known === 'search' ? [{ kind: 'search' }] : [], sure: true }
  }
  if (type === 'WebSearch') return { uses: [{ kind: 'search' }], sure: true }
  if (item.status === 'declined') return 'refused'
  const worked = item.status === 'completed'
  if (type === 'ImageView') {
    const at = pathOf(ctx, item.path)
    return at ? { uses: [{ kind: 'read', path: at }], sure: true } : 'unclear'
  }
  if (type === 'McpToolCall') {
    const [server, tool] = [text(item.server), text(item.tool)]
    return server && tool ? { uses: [{ kind: 'mcp', name: `mcp__${server}__${tool}` }], sure: worked } : 'unclear'
  }
  if (type === 'FileChange') {
    if (!isObject(item.changes)) return 'unclear'
    const changes = Object.entries(item.changes)
    if (changes.length > MOST_FILES) return 'unclear'
    const paths = changes.flatMap(([from, how]) => [from, ...(isObject(how) && how.move_path ? [how.move_path] : [])]).map((p) => pathOf(ctx, p))
    return paths.every((p) => p !== null) ? { uses: paths.map((p) => ({ kind: 'write', path: p! })), sure: worked } : 'unclear'
  }
  if (type === 'CommandExecution') {
    // You typed this one yourself.
    if (item.source === 'user_shell') return { uses: [], sure: true }
    const uses = commandOf(item.command)
    return { uses, sure: worked && item.exit_code === 0 && item.source !== 'unified_exec_interaction' && uses.length === 1 }
  }
  return 'unclear'
}

/** Codex hands every command to a shell: the shell, its options, then one line. */
function commandOf(given: unknown): Use[] {
  const parts = Array.isArray(given) ? given : []
  const line = text(parts.at(-1))
  const shell = /([^\\/]*?)(\.exe)?$/i.exec(text(parts[0])?.slice(-200) ?? '')?.[1]?.toLowerCase() ?? ''
  const flag = text(parts.at(-2))?.toLowerCase()
  if (line && parts.length >= 3 && parts.length <= 6) {
    if (/^(powershell|pwsh)$/.test(shell) && (flag === '-command' || flag === '-c')) return [{ kind: 'command', tool: 'PowerShell', text: line }]
    if (/^(bash|zsh|sh)$/.test(shell) && (flag === '-lc' || flag === '-c')) return [{ kind: 'command', tool: 'Bash', text: line }]
  }
  // Another shell, or none. It ran something, but these rules can't say what.
  return [{ kind: 'command', tool: 'Bash', text: null }, { kind: 'command', tool: 'PowerShell', text: null }]
}

/** Codex writes some paths as file:// addresses. */
function pathOf(ctx: ScanContext, given: unknown): string | null {
  const from = text(given)
  if (!from || from.length > LONGEST_PATH) return null
  if (!from.startsWith('file:')) return path.isAbsolute(from) ? from : null
  try {
    return fileURLToPath(from, { windows: isWindows(ctx) })
  } catch {
    return null
  }
}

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
  'ContextCompaction', 'EnteredReviewMode', 'ExitedReviewMode',
  // A tool that the app around Codex adds. No setting here gives it.
  'DynamicToolCall',
])
/** Calls that Codex doesn't make an item for, and that need none of the access in the report. */
const NO_ITEM = /^(wait|update_plan|tool_search|(create|get|update)_goal|request_user_input(_async)?|send_message_to_user(_async)?)$/

/** Older kinds of calls, and the item that Codex should have made for each. Sessions brought over from an old format can lack it. */
const OLDER: Record<string, RegExp> = { local_shell_call: /^CommandExecution$/, web_search_call: /^(WebSearch|web\.search)$/, image_generation_call: /^(ImageGeneration|image_gen\.generation)$/ }

/** Calls that start a command. */
const RUNS = /^(exec_command|shell|shell_command|local_shell|write_stdin)$/

/**
 * How many commands a script starts. Null unless it is so plain that this is certain. Codex often keeps code for later
 * and runs it with eval, or puts calls in a loop, and then the script doesn't say.
 */
function commandsIn(script: string): number | null {
  const count = (what: RegExp) => script.match(what)?.length ?? 0
  if (/\b(for|while|do|function|eval|load|Function|import|globalThis|ALL_TOOLS)\b|=>|\.\s*(map|from|call|apply|bind)\b/.test(script)) return null
  // A method inside an object or a class can run many times too.
  if (/\b(?!(?:if|catch|switch)\b)\w+\s*\([^()]*\)\s*\{/.test(script)) return null
  // Every tool has to be called by its name, on the spot.
  if (count(/\btools\b/g) !== count(/\btools\.\w+\(/g)) return null
  const commands = count(/\btools\.exec_command\(/g)
  const typed = count(/\btools\.write_stdin\(/g)
  // Text typed into a running program can be a command too. Without text it only looks at what was printed.
  if (count(/exec_command/g) !== commands || count(/write_stdin/g) !== typed || typed !== count(/\bchars["']?\s*:\s*(""|'')\s*[,}]/g) || typed !== count(/\bchars\b/g)) return null
  return commands
}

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
  for (const name of ['sessions', 'archived_sessions']) walk(path.join(home, name), home, name, 0)
  count.sessions = sessions.size
  return count

  function walk(folder: string, parent: string, own: string, depth: number): void {
    if (stop()) return
    if (ctx.reader.exists(folder) === false) return
    // A link in place of a folder could show another one's files as sessions.
    const [real, above] = [ctx.reader.real(folder), ctx.reader.real(parent)]
    if (real === null || above === null || normal(ctx, real) !== normal(ctx, path.join(above, own))) return void unreadable()
    const names = ctx.reader.list(folder)
    if (names === null) return void unreadable()
    for (const name of names) {
      if (stop()) return
      const at = path.join(folder, name)
      if (/^rollout-.*\.jsonl(\.zst)?$/i.test(name)) readFile(at, folder)
      else if (depth < DEEPEST && /^\d+$/.test(name)) walk(at, folder, name, depth + 1)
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
    /** Codex numbers every line, so a missing one shows. */
    let next = 0
    let missing = false
    /** Codex saves a command when it ends. One that still runs, or never got to its end, has to be noticed another way. */
    let lost: Date | null = null
    const asked = new Map<string, number>()
    const ran = new Map<string, number>()
    const items = new Set<string>()
    const older = new Map<string, number>()
    const kinds = new Map<string, number>()
    const direct = new Map<string, { at: Date; runs: boolean }>()
    let turnNow = ''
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
      if (value.ordinal !== next) missing = true
      next = (typeof value.ordinal === 'number' ? value.ordinal : next) + 1
      if (thread === null) {
        const cwd = text(body.cwd)
        const id = text(body.id)
        if (value.type !== 'session_meta' || !cwd || !id || cwd.length > LONGEST_PATH || id.length > LONGEST_PATH) return void strange()
        if (normal(ctx, cwd) !== normal(ctx, ctx.project)) return
        thread = id
        session = text(body.session_id) ?? id
        first = Math.max(...[body.subagent_history_start_ordinal, body.forked_from_ordinal_exclusive].map((n) => (typeof n === 'number' ? n : 0)))
        // The older format leaves commands out. With a history base, the start is in another file that may be gone.
        if (body.history_mode !== 'paginated' || body.history_base) return void strange()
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
      if (value.type === 'response_item') follow(body, counts, at)
      else if (value.type === 'event_msg') {
        const turn = text(body.turn_id)
        if (body.type === 'task_started' || body.type === 'turn_started') turnNow = turn ?? ''
        if ((body.type === 'task_started' || body.type === 'turn_started') && turn && counts) turns.add(turn), hold(turn)
        else if ((body.type === 'task_complete' || body.type === 'turn_complete' || body.type === 'turn_aborted') && turn) turns.delete(turn)
        // Nothing else in the file names a command that ran.
        if (body.type !== 'item_completed') continue
        // Copied from another session, which has its own file.
        if (text(body.thread_id) !== null && body.thread_id !== thread) continue
        const item = isObject(body.item) ? body.item : null
        const id = text(item?.id)
        if (id) items.add(id), hold(id)
        const kind = text(item?.kind) ?? text(item?.type) ?? ''
        for (const [call, made] of Object.entries(OLDER)) if (made.test(kind)) kinds.set(call, (kinds.get(call) ?? 0) + 1)
        // One with the id of a direct call says nothing about the scripts.
        if (item?.type === 'CommandExecution' && !(id && direct.has(id))) ran.set(turn ?? '', (ran.get(turn ?? '') ?? 0) + 1)
        if (counts) note(body.item, at, thread)
      }
      if (counts && !sessions.has(session)) sessions.add(session), hold(session)
    }
    // An empty file, one with lines taken out, or a copy that ends before its own part starts.
    if (thread === null || missing || next < first) return void strange()
    // A command that was cut off leaves no trace, but the call or turn around it has no end.
    for (const { counts } of open.values()) if (counts) strange()
    for (const counts of running.values()) if (counts) strange()
    if (turns.size) strange()
    for (const [call, n] of older) if ((kinds.get(call) ?? 0) < n) strange()
    for (const [turn, n] of asked) if ((ran.get(turn) ?? 0) < n) lost ??= now
    for (const [id, { at, runs }] of direct) {
      if (items.has(id)) continue
      if (runs) lost ??= at
      // It could have been anything.
      else strange()
    }
    if (lost) {
      count.unknown++
      for (const use of ANY_COMMAND) onUse(use, lost, false)
    }

    /** Works out how many commands a call should leave behind. */
    function expect(part: Json, id: string, at: Date): void {
      const name = text(part.name) ?? ''
      const space = text(part.namespace) ?? ''
      if (name === 'exec') {
        const n = commandsIn(text(part.input) ?? '')
        if (n === null) lost ??= at
        else if (n) asked.set(turnNow, (asked.get(turnNow) ?? 0) + n), hold(turnNow)
      } else if (name === 'write_stdin') lost ??= at
      else if (!NO_ITEM.test(name) && space !== 'collaboration') direct.set(id, { at, runs: RUNS.test(name) }), hold(id)
    }

    function follow(part: Json, counts: boolean, at: Date): void {
      const id = text(part.call_id)
      const kind = text(part.type) ?? ''
      if (Object.hasOwn(OLDER, kind) && counts) older.set(kind, (older.get(kind) ?? 0) + 1)
      if (part.type === 'custom_tool_call' || part.type === 'function_call') {
        if (!id) return void (counts && strange())
        const cell = part.name === 'wait' ? cellOf(part.arguments) : null
        open.set(id, { script: part.name === 'exec' || part.name === 'wait', cell, counts })
        hold(id, cell ?? '')
        if (counts) expect(part, id, at)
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

  function note(item: unknown, at: Date, thread: string): void {
    if (!isObject(item)) return void strange()
    const id = text(item.id)
    if (id) {
      const key = `${thread} ${id}`
      if (done.has(key)) return
      done.add(key)
      hold(key)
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
    if (item.kind === 'web.search') return { uses: [{ kind: 'search' }], sure: true }
    if (item.kind === 'clock.sleep') return { uses: [], sure: true }
    return item.kind === 'image_gen.generation' ? pictureOf(ctx, item.inputImages, item.savedPath) : 'unclear'
  }
  if (type === 'ImageGeneration') return pictureOf(ctx, undefined, item.saved_path)
  if (type === 'WebSearch') return { uses: [{ kind: 'search' }], sure: true }
  // An edit can be turned down after part of it was made.
  if (item.status === 'declined' && type !== 'FileChange') return 'refused'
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
    // Without any path, nobody can say which file was touched before it stopped.
    if (changes.length === 0 || changes.length > MOST_FILES) return 'unclear'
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

/** A picture can be made from files and saved to one. The session doesn't say if a setting had a part in that. */
function pictureOf(ctx: ScanContext, from: unknown, to: unknown): Answer {
  const given = from === undefined || from === null ? [] : from
  if (!Array.isArray(given) || given.length > MOST_FILES) return 'unclear'
  const reads = given.map((g) => pathOf(ctx, isObject(g) ? g.path : g))
  const save = to === undefined || to === null ? undefined : pathOf(ctx, to)
  if (save === null || reads.includes(null)) return 'unclear'
  return { uses: [...reads.map((p): Use => ({ kind: 'read', path: p! })), ...(save ? [{ kind: 'write' as const, path: save }] : [])], sure: false }
}

const ANY_COMMAND: Use[] = [{ kind: 'command', tool: 'Bash', text: null }, { kind: 'command', tool: 'PowerShell', text: null }]

/** Codex hands every command to a shell: the shell, its options, then one line. */
function commandOf(given: unknown): Use[] {
  const parts = Array.isArray(given) ? given : []
  const argv = parts.filter((p) => typeof p === 'string')
  const line = text(parts.at(-1))
  const shell = /([^\\/]*?)(\.exe)?$/i.exec(text(parts[0])?.slice(-200) ?? '')?.[1]?.toLowerCase() ?? ''
  const flag = text(parts.at(-2))?.toLowerCase()
  if (line && parts.length >= 3 && parts.length <= 6) {
    if (/^(powershell|pwsh)$/.test(shell) && (flag === '-command' || flag === '-c')) return [{ kind: 'command', tool: 'PowerShell', text: line, argv }]
    if (/^(bash|zsh|sh)$/.test(shell) && (flag === '-lc' || flag === '-c')) return [{ kind: 'command', tool: 'Bash', text: line, argv }]
  }
  // Another shell, or none. It ran something, but these rules can't say what.
  return ANY_COMMAND.map((use) => ({ ...use, argv }) as Use)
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

// Reads which tools Claude Code used in past sessions. Only runs when someone asks for it.
// Messages, replies and results are dropped as each line is read. Commands and paths go
// straight to the caller, which turns them into counts.
import * as path from 'node:path'
import { normal, type ScanContext } from '../context.ts'

/** One thing an agent did. This is raw text from a session, so it must never be kept or shown. */
export type Use =
  | { kind: 'read' | 'write'; path: string }
  | { kind: 'command'; tool: 'Bash' | 'PowerShell'; text: string }
  | { kind: 'site'; domain: string }
  | { kind: 'search' }
  | { kind: 'mcp'; name: string }

export interface SessionCount {
  sessions: number
  /** Session files that could not be opened. */
  unreadable: number
  /** Lines or tool calls in a shape TraceGuard doesn't know. */
  unknown: number
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null)

/** Claude Code names a project's folder after its path, with a dash for everything but letters and numbers. */
export const sessionFolder = (project: string) => project.replace(/[^A-Za-z0-9]/g, '-')

export function readClaudeSessions(ctx: ScanContext, since: Date, onUse: (use: Use, at: Date) => void): SessionCount {
  const count: SessionCount = { sessions: 0, unreadable: 0, unknown: 0 }
  const config = ctx.env.CLAUDE_CONFIG_DIR ? path.resolve(ctx.home, ctx.env.CLAUDE_CONFIG_DIR) : path.join(ctx.home, '.claude')
  const all = path.join(config, 'projects')
  const wanted = normal(ctx, sessionFolder(ctx.project))
  for (const name of (ctx.reader.list(all) ?? []).filter((n) => normal(ctx, n) === wanted)) {
    const folder = path.join(all, name)
    const files = ctx.reader.list(folder)
    if (files === null) count.unreadable++
    for (const file of (files ?? []).filter((f) => f.endsWith('.jsonl'))) {
      const main = readFile(path.join(folder, file))
      // Helper agents keep their own files.
      const helpers = path.join(folder, file.slice(0, -'.jsonl'.length), 'subagents')
      const results = (ctx.reader.list(helpers) ?? []).filter((f) => f.endsWith('.jsonl')).map((f) => readFile(path.join(helpers, f)))
      if ([main, ...results].includes(true)) count.sessions++
    }
  }
  return count

  /** True when the file has something from this project in the period. */
  function readFile(file: string): boolean {
    const changed = ctx.reader.changed(file)
    if (changed !== null && changed < since.getTime()) return false
    const read = ctx.reader.read(file)
    if (read.status !== 'ok') return count.unreadable++, false
    const lines = read.text.split('\n')
    const waiting = new Map<string, { use: Use | null; at: Date }>()
    let ours: boolean | null = null
    let active = false
    for (const [i, line] of lines.entries()) {
      if (line.trim() === '') continue
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        // The last line of a session that is still open can be half written.
        if (i < lines.length - 1) count.unknown++
        continue
      }
      if (!isObject(value) || (value.type !== 'assistant' && value.type !== 'user')) continue
      const cwd = text(value.cwd)
      // Two projects can share a folder name, so the first path inside decides.
      if (ours === null && cwd) ours = normal(ctx, cwd) === normal(ctx, ctx.project)
      if (ours === false) return false
      const at = new Date(text(value.timestamp) ?? NaN)
      if (Number.isNaN(at.getTime())) {
        count.unknown++
        continue
      }
      if (at < since) continue
      active = true
      const parts = isObject(value.message) ? value.message.content : undefined
      if (!Array.isArray(parts)) continue
      for (const part of parts) {
        if (!isObject(part)) continue
        if (value.type === 'assistant' && part.type === 'tool_use') {
          const id = text(part.id)
          const name = text(part.name)
          const use = name ? useOf(name, isObject(part.input) ? part.input : {}, cwd ?? ctx.project) : undefined
          if (!id || use === undefined) count.unknown++
          else waiting.set(id, { use, at })
        } else if (value.type === 'user' && part.type === 'tool_result') {
          const id = text(part.tool_use_id)
          const call = id ? waiting.get(id) : undefined
          if (!id || !call) continue
          waiting.delete(id)
          if (!call.use) continue
          const decision = isObject(value.permissionDecision) ? value.permissionDecision.decision : undefined
          if (decision === 'accept' || (decision === undefined && part.is_error !== true)) onUse(call.use, call.at)
          // Without a decision, a failed call could have been refused.
          else if (decision === undefined) count.unknown++
        }
      }
    }
    // No answer was saved, so it may not have run.
    count.unknown += [...waiting.values()].filter((w) => w.use).length
    return active
  }
}

const READS: Record<string, string> = { Read: 'file_path', NotebookRead: 'notebook_path', Glob: 'path', Grep: 'path', LS: 'path' }
const WRITES: Record<string, string> = { Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }

/** Null for tools that need no access. Undefined when a known tool has an unknown shape. */
function useOf(name: string, input: Json, cwd: string): Use | null | undefined {
  const file = Object.hasOwn(READS, name) ? READS[name]! : Object.hasOwn(WRITES, name) ? WRITES[name]! : null
  if (file) {
    const given = text(input[file])
    // Searches look in the current folder unless they name another.
    if (!given && file !== 'path') return undefined
    return { kind: Object.hasOwn(READS, name) ? 'read' : 'write', path: path.resolve(cwd, given ?? '.') }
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
  return name.startsWith('mcp__') ? { kind: 'mcp', name } : null
}

// What the readers of past sessions share. They only run when someone asks.
// Messages, replies and results are never passed on. Commands and paths go straight to the
// caller, which turns them into counts.
import type { ScanContext } from './context.ts'

/** One thing an agent did. This is raw text from a session, so it must never be kept or shown. */
export type Use =
  /** `search` looks through everything below the path. `astray` means its pattern may lead elsewhere. */
  | { kind: 'read' | 'write'; path: string; search?: boolean; astray?: boolean }
  /** The text is null when it may have run any command. `argv` is the program and its arguments, where the session has them. */
  | { kind: 'command'; tool: 'Bash' | 'PowerShell'; text: string | null; argv?: string[] }
  | { kind: 'site'; domain: string }
  | { kind: 'search' }
  | { kind: 'mcp'; name: string }

export interface SessionCount {
  sessions: number
  /** Session files or folders that could not be read. */
  unreadable: number
  /** Lines or tool calls that TraceGuard doesn't know, or that have no clear answer. */
  unknown: number
  /** Something could not be understood at all, so any access could be missing from the answer. */
  blind: boolean
}

/** `sure` is false for something that may not have happened. A helper has the session of the agent that started it. */
export type OnUse = (use: Use, at: Date, sure: boolean, session: string) => void
/** Something the agent asked for and didn't get. */
export type OnRefused = (use: Use, at: Date, session: string) => void
export type ReadSessions = (ctx: ScanContext, since: Date, now: Date, onUse: OnUse, mostTime?: number, onRefused?: OnRefused) => SessionCount

export type Json = Record<string, unknown>
export const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
export const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null)

/** In milliseconds. Whatever is in the files, reading them ends soon after this. */
export const MOST_TIME = 20_000
/** Characters of calls to remember from one file while waiting for their answers. No real session comes close. */
export const MOST_HELD = 64 * 1024 * 1024
/** What remembering anything costs, however short it is. */
export const ENTRY = 100
/** No real path is longer. */
export const LONGEST_PATH = 4096
/** A file with this many broken lines is not a session. */
export const MOST_BROKEN = 1000
export const AN_HOUR = 60 * 60 * 1000
/** A line this long is checked before it is parsed. */
const LONG_LINE = 1024 * 1024
/** Lists, objects and commas in one line. Each costs far more memory than it takes in the file. */
const MOST_PARTS = 500_000

/** Undefined when the line is broken, or would take too much memory. */
export function parseLine(line: string): unknown {
  if (line.length > LONG_LINE && tooManyParts(line)) return undefined
  try {
    return JSON.parse(line)
  } catch {
    return undefined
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

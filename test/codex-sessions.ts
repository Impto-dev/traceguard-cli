// Made-up Codex sessions, in the shape Codex 0.180 saves them. "zebra" marks private text that must never be shown.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdCompressSync } from 'node:zlib'
import { daysAgo } from './sessions.ts'

export type Item = Record<string, unknown> & { type: string }
export interface Shape {
  /** Facts for the first line. */
  meta?: object
  days?: number
  now?: Date
  /** Leaves the last turn without an end. */
  cut?: boolean
  /** What the script around each item says at its end. */
  says?: string
  /** The thread each item is marked with. */
  thread?: string
}
let next = 0

export const command = (line: string, more: object = {}): Item => ({ type: 'CommandExecution', process_id: '1', command: ['C:\\WINDOWS\\powershell.exe', '-Command', line], cwd: pathToFileURL(process.cwd()).href, parsed_cmd: [{ type: 'unknown', cmd: line }], source: 'unified_exec_startup', status: 'completed', aggregated_output: 'zebra output', exit_code: 0, ...more })
export const bash = (line: string, more: object = {}): Item => command(line, { command: ['/bin/bash', '-lc', line], ...more })
export const change = (path: string, more: object = {}): Item => ({ type: 'FileChange', changes: { [path]: { type: 'update', unified_diff: 'zebra', move_path: null } }, status: 'completed', stdout: 'zebra', stderr: '', ...more })
export const mcp = (server: string, tool: string, more: object = {}): Item => ({ type: 'McpToolCall', server, tool, arguments: { text: 'zebra' }, status: 'completed', result: { content: [{ type: 'text', text: 'zebra' }] }, ...more })
export const search: Item = { type: 'Extension', kind: 'web.search', query: 'zebra', action: { type: 'search', query: 'zebra' }, results: [{ url: 'https://zebra.example.com' }] }

/** One session. Every item gets the call around it, the way Codex saves it. */
export function codexLines(cwd: string, items: Item[], { meta = {}, days = 1, now = new Date(), cut = false, says = 'Script completed', thread }: Shape = {}): string {
  const id = `thread-${next++}`
  let ordinal = 0
  const line = (type: string, payload: object) => JSON.stringify({ timestamp: daysAgo(days, now), ordinal: ordinal++, type, payload })
  const out = [
    line('session_meta', { session_id: id, id, cwd, originator: 'codex_exec', cli_version: '0.180.0', source: 'exec', history_mode: 'paginated', base_instructions: { text: 'private zebra' }, ...meta }),
    line('event_msg', { type: 'task_started', turn_id: `${id}-turn` }),
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'private question zebra' }] }),
    line('event_msg', { type: 'item_completed', thread_id: id, item: { type: 'UserMessage', id: `${id}-m`, content: [{ type: 'text', text: 'private question zebra' }] } }),
  ]
  for (const item of items) {
    const call = `call-${next++}`
    out.push(line('response_item', { type: 'custom_tool_call', call_id: call, name: 'exec', input: item.type === 'CommandExecution' ? 'await tools.exec_command({ cmd: "zebra" })' : 'zebra()' }))
    out.push(line('event_msg', { type: 'item_completed', thread_id: thread ?? id, turn_id: `${id}-turn`, item: { id: `item-${next++}`, ...item } }))
    out.push(line('response_item', { type: 'custom_tool_call_output', call_id: call, output: [{ type: 'input_text', text: `${says}\nWall time 0.1 seconds\nOutput:\n` }, { type: 'input_text', text: 'zebra' }] }))
  }
  if (!cut) out.push(line('event_msg', { type: 'task_complete', turn_id: `${id}-turn` }))
  return `${out.join('\n')}\n`
}

/** Numbers the lines again, after a test added or moved some. */
export const renumber = (text: string) => text.split('\n').filter(Boolean).map((l, i) => `${JSON.stringify({ ...JSON.parse(l), ordinal: i })}\n`).join('')

export const DAY = 'sessions/2030/03/30'
export function saveCodex(home: string, name: string, text: string | Buffer, changed = new Date(), folder = DAY): string {
  const file = join(home, '.codex', folder, `rollout-${name}.jsonl${typeof text === 'string' ? '' : '.zst'}`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  utimesSync(file, changed, changed)
  return file
}
export const packed = (text: string) => zstdCompressSync(text)

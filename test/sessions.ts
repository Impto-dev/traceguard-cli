// Made-up Claude Code sessions. "zebra" marks private text that must never be shown.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { sessionFolder } from '../src/adapters/claude-sessions.ts'

export const daysAgo = (days: number, now = new Date()) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()

export interface Call { name: string; input: object; days?: number; decision?: string | null; error?: boolean; answered?: boolean }
let next = 0
/** Lines as Claude Code saves them, with things around the calls that must be ignored. */
export function sessionLines(cwd: string, calls: Call[], now = new Date()): string {
  const ago = (days: number) => daysAgo(days, now)
  const out: unknown[] = [{ type: 'mode', mode: 'default' }, { type: 'user', cwd, timestamp: ago(1), message: { content: 'private question zebra' } }]
  for (const { name, input, days = 1, decision = 'accept', error, answered = true } of calls) {
    const id = `toolu_${next++}`
    const part = { type: 'tool_use', id, name, input }
    out.push({ type: 'api-request-blob', body: { content: [part] } })
    out.push({ type: 'assistant', cwd, timestamp: ago(days), message: { content: [{ type: 'text', text: 'private reply zebra' }, part] } })
    if (answered) out.push({ type: 'user', cwd, timestamp: ago(days), ...(decision ? { permissionDecision: { decision, reason: 'zebra' } } : {}), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'private output zebra', ...(error ? { is_error: true } : {}) }] } })
  }
  return `${out.map((o) => JSON.stringify(o)).join('\n')}\n`
}

export function saveSession({ home, project }: { home: string; project: string }, name: string, text: string, changed = new Date()): string {
  const file = join(home, '.claude', 'projects', sessionFolder(project), name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  utimesSync(file, changed, changed)
  return file
}

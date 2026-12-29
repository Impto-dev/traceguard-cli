// Words shared by the terminal report and the page.
import { TEMP_FOLDER, type Grant } from './model.ts'

export const joinWords = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)
export const GUESS = 'This access is a best guess. No setting says it for certain.'
export const place = (s: { file: string; line: number | null }) => (s.line === null ? s.file : `${s.file}, line ${s.line}`)

/** Access that no path or command names. */
export const LABELS: Record<string, string> = {
  'file:read:Project files': 'Read project files',
  'file:write:Project files': 'Edit project files',
  'file:read:Files outside the project': 'Read files outside the project',
  'file:write:Files outside the project': 'Edit files outside the project',
  [`file:read:${TEMP_FOLDER}`]: 'Read the Windows temp folder',
  [`file:write:${TEMP_FOLDER}`]: 'Edit the Windows temp folder',
  'command:run:Any shell command': 'Any shell command',
  'network:send:Any website': 'Any website',
  'network:read:Web search': 'Web search',
}
const VERBS: Record<Grant['kind'], string> = { file: 'Read', secret: 'Read', command: 'Run', network: 'Reach', mcp: 'MCP server' }
export const nameOf = (g: Grant) => LABELS[`${g.kind}:${g.action}:${g.target}`] ?? `${g.action === 'write' ? 'Edit' : VERBS[g.kind]} ${g.target}`

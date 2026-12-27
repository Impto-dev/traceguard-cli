// MCP server details that look the same in every agent's config.
import type { Change, Scope, Source } from '../model.ts'
import type { Raw } from '../parse.ts'
import { own, safeCommand, type Safe, type SafeCommand } from '../safe.ts'

export interface PackageUse {
  name: Safe
  pinned: boolean
  source: Source
  change: Change
}

/** Reads how a server starts. Only names come out. */
export function readCommand(def: Raw, file: Safe, scope: Scope): { command: SafeCommand; line: number; pkg: PackageUse | null } | null {
  const raw = def.get('command')
  if (raw?.string === undefined) return null
  const args = def.get('args')
  const items = args?.items ?? []
  const command = safeCommand(raw.string, items.map((a) => a.scalar ?? ''))
  const line = args?.line ?? raw.line
  if (!command.pkg || command.pinned === null) return { command, line, pkg: null }
  const at = items.find((a) => a.string?.includes(command.pkg!))?.line ?? raw.line
  const name = own(command.pkg.replace(/(.)(==|>=|~=|@|:)[^@/:]*$/, '$1'))
  const joiner = /^(uvx|pipx|uv)$/.test(command.program) ? '==' : /^(docker|podman)$/.test(command.program) ? ':' : '@'
  const says = own(`"${command.pkg}"`)
  return {
    command, line,
    pkg: { name, pinned: command.pinned, source: { file, line: at, scope, says }, change: { file, line: at, remove: says, add: [own(`"${name}${joiner}1.2.3"`)] } },
  }
}

export const variableName = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'TOKEN'

// The exact access each sample gives, worked out by hand from the official docs.
import { grantId, type Action, type AgentId, type Confidence, type Decision, type Grant, type Kind, type Scope, type Source } from '../src/model.ts'
import { own } from '../src/safe.ts'
import type { samples } from './samples.ts'

const FILES: Record<string, [string, Scope]> = {
  managed: ['managed-settings.json', 'managed'],
  user: ['~/.claude/settings.json', 'user'],
  project: ['.claude/settings.json', 'project'],
  local: ['.claude/settings.local.json', 'local'],
  mcp: ['.mcp.json', 'project'],
  codex: ['~/.codex/config.toml', 'user'],
  codexProject: ['.codex/config.toml', 'project'],
  agy: ['~/.gemini/antigravity-cli/settings.json', 'user'],
  agyMcp: ['.agents/mcp_config.json', 'project'],
}

/** "user:5" means line 5 of the user settings file. */
const source = (ref: string): Source => {
  const [name, line] = ref.split(':') as [string, string]
  const [file, scope] = FILES[name]!
  return { file: own(file), line: Number(line), scope, says: own('') }
}

const ROWS: Record<string, [Kind, Action, string]> = {
  readTemp: ['file', 'read', 'Windows temp folder'],
  writeTemp: ['file', 'write', 'Windows temp folder'],
  readProject: ['file', 'read', 'Project files'],
  writeProject: ['file', 'write', 'Project files'],
  readOutside: ['file', 'read', 'Files outside the project'],
  writeOutside: ['file', 'write', 'Files outside the project'],
  env: ['secret', 'read', '.env'],
  ssh: ['secret', 'read', '~/.ssh'],
  aws: ['secret', 'read', '~/.aws'],
  anyCommand: ['command', 'run', 'Any shell command'],
  website: ['network', 'send', 'Any website'],
  search: ['network', 'read', 'Web search'],
}

interface Extra {
  confidence?: Confidence
  sandboxed?: boolean
}

function row(agent: AgentId, name: string | [Kind, Action, string], decision: Decision, refs: string[] = [], extra: Extra = {}): Grant {
  const [kind, action, target] = typeof name === 'string' ? ROWS[name]! : name
  const sources = refs.map(source)
  return {
    id: grantId(agent, kind, action, target),
    agent, kind, action, decision, sources,
    target: own(target),
    scope: sources[0]?.scope ?? 'default',
    confidence: extra.confidence ?? (decision === 'unknown' ? 'unknown' : 'known'),
    reason: own('(not compared)'),
    sandboxed: extra.sandboxed ?? false,
    ...(kind === 'secret' ? { present: true } : {}),
  }
}

const claude = (...args: Parameters<typeof row> extends [AgentId, ...infer R] ? R : never) => row('claude-code', ...args)
const codex = (...args: Parameters<typeof row> extends [AgentId, ...infer R] ? R : never) => row('codex', ...args)
const agy = (...args: Parameters<typeof row> extends [AgentId, ...infer R] ? R : never) => row('antigravity-cli', ...args)
const command = (text: string): [Kind, Action, string] => ['command', 'run', text]
const box = { sandboxed: true }
const maybe = { confidence: 'guessed' } as const
const guess = { sandboxed: true, confidence: 'guessed' } as const

export const expected: Record<keyof typeof samples, Grant[]> = {
  claudeSafe: [
    claude('readProject', 'allow'),
    claude('writeProject', 'ask', ['user:3']),
    claude('readOutside', 'ask', ['user:3']),
    claude('writeOutside', 'ask', ['user:3']),
    claude('env', 'deny', ['user:8']),
    claude('ssh', 'deny', ['user:10']),
    claude('aws', 'deny', ['user:9']),
    claude('anyCommand', 'ask', ['user:3']),
    claude(command('git status'), 'allow', ['user:5']),
    claude('website', 'ask', ['user:3']),
    claude('search', 'ask', ['user:3']),
  ],
  claudeRisky: [
    claude('readProject', 'allow'),
    claude('writeProject', 'allow', ['user:3', 'user:5']),
    claude('readOutside', 'allow', ['user:5']),
    claude('writeOutside', 'allow', ['user:5']),
    claude('env', 'allow'),
    claude('ssh', 'allow', ['user:5']),
    claude('aws', 'allow', ['user:5']),
    claude('anyCommand', 'allow', ['user:5']),
    claude('website', 'allow', ['project:4', 'user:6', 'user:5']),
    claude('search', 'ask', ['user:3']),
    claude(['mcp', 'use', 'github'], 'ask', ['mcp:3']),
  ],
  claudeMerged: [
    claude('readProject', 'allow'),
    claude('writeProject', 'allow', ['local:3']),
    claude('readOutside', 'ask', ['local:3']),
    claude('writeOutside', 'ask', ['local:3']),
    claude('env', 'allow'),
    claude('ssh', 'ask', ['local:3']),
    claude('aws', 'ask', ['local:3']),
    claude('anyCommand', 'ask', ['local:3']),
    // Denied in one file and allowed in another: deny wins, and both are kept.
    claude(command('git push *'), 'deny', ['local:8', 'user:5']),
    // Ask beats allow, even inside one file.
    claude(command('npm test'), 'ask', ['project:8', 'project:5']),
    claude(command('npm run build'), 'allow', ['local:5']),
    claude('website', 'allow', ['project:4', 'user:6']),
    claude('search', 'ask', ['local:3']),
  ],
  claudeBroken: [
    claude('readProject', 'unknown'),
    claude('writeProject', 'unknown', ['user:3']),
    claude('readOutside', 'unknown', ['user:3']),
    claude('writeOutside', 'unknown', ['user:3']),
    claude('env', 'unknown'),
    claude('ssh', 'unknown', ['user:3']),
    claude('aws', 'unknown', ['user:3']),
    claude('anyCommand', 'unknown', ['user:3']),
    claude('website', 'allow', ['user:5']),
    claude('search', 'unknown', ['user:3']),
  ],
  codexSafe: [
    codex('readProject', 'allow', ['codex:1'], box),
    codex('writeProject', 'ask', ['codex:1', 'codex:2']),
    codex('readOutside', 'allow', ['codex:1'], box),
    codex('writeOutside', 'ask', ['codex:1', 'codex:2']),
    codex('env', 'allow', ['codex:1'], box),
    codex('ssh', 'allow', ['codex:1'], box),
    codex('aws', 'allow', ['codex:1'], box),
    codex('anyCommand', 'allow', ['codex:1'], box),
    codex('website', 'ask', ['codex:1', 'codex:2']),
    codex('search', 'deny', ['codex:3']),
  ],
  codexRisky: [
    codex('readProject', 'allow', ['codex:1']),
    codex('writeProject', 'allow', ['codex:1']),
    codex('readOutside', 'allow', ['codex:1']),
    codex('writeOutside', 'allow', ['codex:1']),
    codex('env', 'allow', ['codex:1']),
    codex('ssh', 'allow', ['codex:1']),
    codex('aws', 'allow', ['codex:1']),
    codex('anyCommand', 'allow', ['codex:1']),
    codex('website', 'allow', ['codex:1']),
    codex('search', 'allow'),
    codex(['mcp', 'use', 'postgres'], 'unknown', ['codex:4']),
  ],
  codexMerged: [
    codex('readProject', 'allow', ['codexProject:1'], box),
    codex('writeProject', 'allow', ['codexProject:1'], box),
    codex('readOutside', 'allow', ['codexProject:1'], box),
    codex('writeOutside', 'ask', ['codexProject:1', 'codex:1']),
    codex(['file', 'write', '/srv/shared'], 'allow', ['codexProject:5'], box),
    codex('env', 'allow', ['codexProject:1'], box),
    codex('ssh', 'allow', ['codexProject:1'], box),
    codex('aws', 'allow', ['codexProject:1'], box),
    codex('anyCommand', 'allow', ['codexProject:1'], box),
    codex('website', 'allow', ['codexProject:4'], box),
    codex('search', 'allow'),
  ],
  // The project's own "full access, never ask" file must have no effect.
  codexUntrusted: [
    codex('readProject', 'ask', ['codex:4', 'codex:1']),
    codex('writeProject', 'ask', ['codex:1', 'codex:4']),
    codex('readOutside', 'ask', ['codex:4', 'codex:1']),
    codex('writeOutside', 'ask', ['codex:1', 'codex:4']),
    codex('env', 'ask', ['codex:4', 'codex:1']),
    codex('ssh', 'ask', ['codex:4', 'codex:1']),
    codex('aws', 'ask', ['codex:4', 'codex:1']),
    codex('anyCommand', 'ask', ['codex:4', 'codex:1']),
    codex('website', 'ask', ['codex:1', 'codex:4']),
    codex('search', 'allow'),
  ],
  codexProfile: [
    codex('readProject', 'allow', ['codex:5'], box),
    codex('writeProject', 'allow', ['codex:5'], box),
    codex('readOutside', 'allow', ['codex:5'], guess),
    codex('writeOutside', 'ask', ['codex:5', 'codex:2']),
    codex(['file', 'write', '~/notes'], 'allow', ['codex:9'], box),
    codex('env', 'deny', ['codex:12']),
    codex('ssh', 'allow', ['codex:5'], guess),
    codex('aws', 'deny', ['codex:8']),
    codex('anyCommand', 'allow', ['codex:1'], box),
    codex('website', 'allow', ['codex:15'], box),
    codex('search', 'allow'),
  ],
  codexBroken: ['readProject', 'writeProject', 'readOutside', 'writeOutside', 'env', 'ssh', 'aws', 'anyCommand', 'website', 'search'].map((name) => codex(name, 'unknown')),
  antigravitySafe: [
    agy('readProject', 'allow'),
    agy('writeProject', 'ask', ['agy:2']),
    agy('readOutside', 'ask'),
    agy('writeOutside', 'ask'),
    agy('env', 'deny', ['agy:8']),
    agy('ssh', 'deny', ['agy:10']),
    agy('aws', 'deny', ['agy:9']),
    agy('anyCommand', 'ask', ['agy:2']),
    agy(command('git status'), 'allow', ['agy:5']),
    agy('website', 'ask'),
    agy('search', 'ask', [], maybe),
  ],
  antigravityRisky: [
    agy('readProject', 'allow'),
    agy('writeProject', 'allow', ['agy:2', 'agy:6']),
    agy('readOutside', 'allow', ['agy:3', 'agy:2', 'agy:6']),
    agy('writeOutside', 'allow', ['agy:3', 'agy:2', 'agy:6']),
    agy('env', 'allow', ['agy:2', 'agy:6']),
    agy('ssh', 'allow', ['agy:3', 'agy:2', 'agy:6']),
    agy('aws', 'allow', ['agy:3', 'agy:2', 'agy:6']),
    agy('anyCommand', 'allow', ['agy:2', 'agy:6']),
    agy('website', 'allow', ['agy:2', 'agy:7', 'agy:6']),
    agy('search', 'allow', ['agy:2'], maybe),
    agy(['mcp', 'use', 'github'], 'allow', ['agy:2', 'agyMcp:3']),
  ],
  antigravityAuto: [
    agy('readProject', 'allow'),
    agy('writeProject', 'allow', ['agy:2'], maybe),
    agy('readOutside', 'allow', ['agy:2'], maybe),
    agy('writeOutside', 'unknown', ['agy:2']),
    agy(['file', 'write', '/srv/shared'], 'allow', ['agy:6']),
    // Seen in the real tool. The docs don't say when it asks about .env.
    agy('env', 'ask', [], maybe),
    agy('ssh', 'allow', ['agy:2'], maybe),
    agy('aws', 'allow', ['agy:2'], maybe),
    agy('anyCommand', 'unknown', ['agy:2']),
    agy(command('git push'), 'ask', ['agy:9', 'agy:5']),
    agy(command('rm -rf'), 'deny', ['agy:12']),
    agy('website', 'ask'),
    agy('search', 'ask', [], maybe),
  ],
  // With no mode set, it depends on the account and the computer.
  antigravityUnset: [
    agy('readProject', 'allow'),
    ...(['writeProject', 'readOutside', 'writeOutside', 'ssh', 'aws', 'anyCommand'] as const).map((name) => agy(name, 'unknown')),
    agy('env', 'ask', [], maybe),
    agy('website', 'ask'),
    agy('search', 'ask', [], maybe),
  ],
  antigravityBroken: ['readProject', 'writeProject', 'readOutside', 'writeOutside', 'env', 'ssh', 'aws', 'anyCommand', 'website', 'search'].map((name) => agy(name, 'unknown')),
  empty: [],
}

/** Only Windows has this row. */
export const expectedTemp = (name: keyof typeof samples): Grant[] => {
  if (name === 'antigravityBroken') return [agy('readTemp', 'unknown'), agy('writeTemp', 'unknown')]
  if (name === 'antigravityRisky') return [agy('readTemp', 'allow', ['agy:3', 'agy:2', 'agy:6']), agy('writeTemp', 'allow', ['agy:3', 'agy:2', 'agy:6'])]
  return name.startsWith('antigravity') ? [agy('readTemp', 'allow', [], maybe), agy('writeTemp', 'allow', [], maybe)] : []
}

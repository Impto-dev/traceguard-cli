// The common shape every adapter produces, so all agents can be compared.
import type { Safe } from './safe.ts'

export const SCHEMA_VERSION = 1

export const AGENTS = ['claude-code', 'codex', 'antigravity-cli'] as const
export const KINDS = ['file', 'secret', 'command', 'network', 'mcp'] as const
export const ACTIONS = ['read', 'write', 'run', 'send', 'use'] as const
/** "unknown" is shown as "Can't tell". */
export const DECISIONS = ['allow', 'ask', 'deny', 'unknown'] as const
/** "default" means no file says so: it is how the agent behaves out of the box. */
export const SCOPES = ['managed', 'system', 'user', 'local', 'project', 'default'] as const
export const CONFIDENCES = ['known', 'guessed', 'unknown'] as const

export type AgentId = (typeof AGENTS)[number]
export type Kind = (typeof KINDS)[number]
export type Action = (typeof ACTIONS)[number]
export type Decision = (typeof DECISIONS)[number]
export type Scope = (typeof SCOPES)[number]
export type Confidence = (typeof CONFIDENCES)[number]

export interface Source {
  file: Safe
  /** Null when the source is the whole file. */
  line: number | null
  scope: Scope
  /** The setting, with any secret hidden. */
  says: Safe
}

export interface Grant {
  id: string
  agent: AgentId
  kind: Kind
  /** What can be touched, in plain words or as the pattern from the config. */
  target: Safe
  action: Action
  decision: Decision
  /** Where the deciding setting lives. */
  scope: Scope
  /** Every setting that has a say, deciding ones first. */
  sources: Source[]
  confidence: Confidence
  /** One sentence explaining the decision. */
  reason: Safe
  /** True when it only works inside the agent's sandbox. */
  sandboxed: boolean
  /** For secrets: whether the file is there. Null means it couldn't be checked. */
  present?: boolean | null
}

export interface Change {
  file: Safe
  line: number | null
  /** The line to take out. */
  remove: Safe | null
  /** The lines to put in. */
  add: Safe[]
  /** Where new lines go, when there is nothing to replace. */
  where?: Safe
}

export interface Fix {
  title: Safe
  /** One or two sentences, including what the fix won't stop. */
  text: Safe
  changes: Change[]
}

export interface Finding {
  id: string
  rule: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
  level: 'high' | 'medium'
  agent: AgentId
  title: Safe
  reason: Safe
  sources: Source[]
  fix: Fix
  /** True when part of it was worked out from defaults, not read from a setting. */
  guessed: boolean
  /** Grants that this finding turns red. */
  grants: string[]
}

/** A file, or part of one, that couldn't be understood. */
export interface Problem {
  agent: AgentId
  file: Safe
  line: number | null
  why: Safe
}

export interface AgentSummary {
  id: AgentId
  name: Safe
  found: boolean
  lookedIn: Safe[]
}

/** The sentence at the top: before + phrases + after. Each phrase opens a finding. */
export interface Headline {
  agent: AgentId
  before: Safe
  phrases: { text: Safe; finding: string }[]
  after: Safe
  why: Safe
}

/** One allowed thing, and whether past sessions show it being used. */
export interface UsedRow {
  grant: string
  /** "not-seen" is only about the sessions that were read. It never means unused. */
  answer: 'used' | 'not-seen' | 'unknown'
  times: number
  last: string | null
  fix: Fix | null
}

/** What one agent did in past sessions of this project. Counts only. */
export interface Used {
  agent: AgentId
  days: number
  sessions: number
  unreadable: number
  unknown: number
  commands: number
  /** The only programs its commands started. Empty when that isn't certain. */
  programs: Safe[]
  rows: UsedRow[]
}

// --- The timeline: what an agent did in each past session. Never part of a report. ---
export type StepKind = 'read' | 'write' | 'command' | 'online' | 'mcp'
export interface Step {
  /** When, as an ISO date. */
  at: string
  kind: StepKind
  what: Safe
  /** "unclear" failed, was cut off, or has no clear answer. */
  outcome: 'done' | 'unclear' | 'refused'
  outside?: true
  secret?: true
  /** It reached another computer, as far as its words show. */
  sends?: true
  /** One command that opened a secret file and then reached another computer. */
  both?: true
  /** It ran, but its answer doesn't prove that each part of it did. */
  doubt?: true
}
export interface Session {
  agent: AgentId
  start: string
  end: string
  counts: Record<StepKind, number>
  /** How often something was refused. */
  refused: number
  steps: Step[]
  /** Steps that were counted but not kept. */
  left: number
  /** Something ran that the session doesn't name. */
  gaps: boolean
}
export interface Timeline {
  days: number
  sessions: Session[]
  /** Sessions that are too old to be among the newest. */
  older: number
  /** Something could not be read or understood, so steps can be missing. */
  blind: boolean
}

export interface Report {
  schemaVersion: typeof SCHEMA_VERSION
  tool: { name: 'traceguard-cli'; version: string }
  scannedAt: string
  project: Safe
  agents: AgentSummary[]
  headline: Headline | null
  findings: Finding[]
  grants: Grant[]
  problems: Problem[]
  /** What a scan of files can never see. */
  cannotSee: { agent: AgentId; text: Safe }[]
  /** Only there when someone asked to read past sessions. */
  used?: Used[]
}

/** Its own row, because Antigravity CLI treats it as open. */
export const TEMP_FOLDER = 'Windows temp folder'

export const grantId = (agent: AgentId, kind: Kind, action: Action, target: string) => `${agent}:${kind}:${action}:${target}`

/** Lists what is wrong with a grant. Empty means it fits the model. */
export function grantProblems(value: unknown): string[] {
  const out: string[] = []
  const g = value as Partial<Record<keyof Grant, unknown>>
  const oneOf = (field: keyof Grant, allowed: readonly string[]) => {
    if (!allowed.includes(g[field] as string)) out.push(`${field} is ${JSON.stringify(g[field])}`)
  }
  if (typeof value !== 'object' || value === null) return ['not an object']
  oneOf('agent', AGENTS)
  oneOf('kind', KINDS)
  oneOf('action', ACTIONS)
  oneOf('decision', DECISIONS)
  oneOf('scope', SCOPES)
  oneOf('confidence', CONFIDENCES)
  for (const field of ['target', 'reason'] as const) if (typeof g[field] !== 'string' || g[field] === '') out.push(`${field} is missing`)
  if (typeof g.sandboxed !== 'boolean') out.push('sandboxed is missing')
  if (g.id !== grantId(g.agent as AgentId, g.kind as Kind, g.action as Action, g.target as string)) out.push('id does not match')
  if (!Array.isArray(g.sources)) return [...out, 'sources is missing']
  for (const s of g.sources as Partial<Source>[]) {
    if (typeof s.file !== 'string' || s.file === '') out.push('a source has no file')
    if (s.line !== null && !(Number.isInteger(s.line) && s.line! > 0)) out.push('a source has a bad line')
    if (typeof s.says !== 'string') out.push('a source says nothing')
    if (!SCOPES.includes(s.scope as Scope)) out.push('a source has a bad scope')
  }
  if (g.scope !== 'default' && g.sources.length === 0) out.push('a setting is claimed but no source is given')
  if (g.decision === 'unknown' && g.confidence !== 'unknown') out.push('an unknown decision must have unknown confidence')
  return out
}

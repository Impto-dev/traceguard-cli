import type { ScanContext } from '../context.ts'
import type { AgentId, AgentSummary, Change, Fix, Grant, Problem, Source } from '../model.ts'
import type { Safe, SecretType } from '../safe.ts'
import type { ReadSessions, Use } from '../sessions.ts'
import type { PackageUse } from './servers.ts'

/** An MCP server found in a config file. */
export interface ServerFact {
  name: Safe
  grant: string
  /** False when it is switched off or blocked. */
  active: boolean
  source: Source
  /** The package it downloads, and whether its version is fixed. */
  pkg: PackageUse | null
  secrets: { type: SecretType; where: Safe; source: Source; changes: Change[] }[]
  /** Set when the agent has no documented way to name an environment variable instead. */
  secretFix?: { title: Safe; text: Safe }
}

/** Access given by a file that came with the project. */
export interface ProjectFact {
  sources: Source[]
  /** Leaves out lines that also limit the agent, because removing those could give it more. */
  changes: Change[]
  /** False when the agent ignores the file until the project is trusted. */
  active: boolean
}

/** What the risk rules need besides grants. */
export interface AgentFacts {
  servers: ServerFact[]
  project: ProjectFact | null
  /** Set when nothing asks and nothing is boxed in. */
  unattended: Source[] | null
}

/** Each agent has its own config, so each adapter writes its own fixes. */
export interface AgentFixes {
  anyCommand(): Fix
  website(): Fix
  secret(target: Safe): Fix
  writeOutside(): Fix
  unattended(): Fix
}

/** Lets past sessions be compared with the grants, using the agent's own rules. */
export interface Usage {
  /** Reads what this agent did in this project. Call it only when someone asks. */
  read: ReadSessions
  /** The grants that one use falls under, by id. "maybe" when the session doesn't settle it. */
  match(use: Use): [string, true | 'maybe'][]
  /** A fix that takes one unused grant away. Null when no single rule gives it. */
  remove(grant: string): Fix | null
  /** A fix that allows only these programs. Null when no rule allows every command. */
  narrow(programs: { Bash: Safe[]; PowerShell: Safe[] }): Fix | null
}

export interface AgentScan {
  summary: AgentSummary
  grants: Grant[]
  facts: AgentFacts
  fixes: AgentFixes
  problems: Problem[]
  cannotSee: Safe[]
  /** Missing when TraceGuard can't read this agent's sessions. */
  usage?: Usage
}

/** To support another tool, write one of these. */
export interface Adapter {
  id: AgentId
  scan(ctx: ScanContext): AgentScan
}

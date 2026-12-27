import type { ScanContext } from '../context.ts'
import type { AgentId, AgentSummary, Change, Fix, Grant, Problem, Source } from '../model.ts'
import type { Safe, SecretType } from '../safe.ts'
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

export interface AgentScan {
  summary: AgentSummary
  grants: Grant[]
  facts: AgentFacts
  fixes: AgentFixes
  problems: Problem[]
  cannotSee: Safe[]
}

/** To support another tool, write one of these. */
export interface Adapter {
  id: AgentId
  scan(ctx: ScanContext): AgentScan
}

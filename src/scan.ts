import { antigravity } from './adapters/antigravity.ts'
import { claude } from './adapters/claude.ts'
import { codex } from './adapters/codex.ts'
import { secretPlaces } from './adapters/secrets.ts'
import type { Adapter, AgentScan } from './adapters/types.ts'
import { showFull, type ScanContext } from './context.ts'
import { makeHeadline } from './headline.ts'
import { SCHEMA_VERSION, type Finding, type Report, type Timeline } from './model.ts'
import { findRisks } from './rules.ts'
import { timelineOf } from './timeline.ts'
import { addUsed } from './used.ts'
import { VERSION } from './version.ts'

/** Add a new tool here. */
const ADAPTERS: Adapter[] = [claude, codex, antigravity]

/** Reads the config files and works out the report. Writes nothing and starts nothing. */
export function scan(ctx: ScanContext, now = new Date()): Report {
  return reportOf(ctx, ADAPTERS.map((a) => a.scan(ctx)), now)
}

/** The same report, plus what past sessions used. Session files are only opened here and below. */
export function scanUsed(ctx: ScanContext, now = new Date()): Report {
  const scans = ADAPTERS.map((a) => a.scan(ctx))
  return addUsed(ctx, reportOf(ctx, scans, now), scans, now)
}

/** What the agents did in each past session. */
export function scanTimeline(ctx: ScanContext, now = new Date()): Timeline {
  return timelineOf(ctx, ADAPTERS.map((a) => a.scan(ctx)), now)
}

function reportOf(ctx: ScanContext, scans: AgentScan[], now: Date): Report {
  const found = scans.filter((s) => s.summary.found)
  const findings = found.flatMap(findRisks).sort((a, b) => rank(a) - rank(b))
  const agents = scans.map((s) => s.summary)
  const phrases = new Map(secretPlaces(ctx).map((p) => [p.target as string, p.phrase]))
  return {
    schemaVersion: SCHEMA_VERSION,
    tool: { name: 'traceguard-cli', version: VERSION },
    scannedAt: now.toISOString(),
    project: showFull(ctx, ctx.project),
    agents,
    headline: makeHeadline(agents.filter((a) => a.found), findings, phrases),
    findings,
    grants: found.flatMap((s) => s.grants),
    problems: scans.flatMap((s) => s.problems),
    cannotSee: found.flatMap((s) => s.cannotSee.map((text) => ({ agent: s.summary.id, text }))),
  }
}

const rank = (f: Finding) => f.rule

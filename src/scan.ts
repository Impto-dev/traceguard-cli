import { antigravity } from './adapters/antigravity.ts'
import { claude } from './adapters/claude.ts'
import { codex } from './adapters/codex.ts'
import { secretPlaces } from './adapters/secrets.ts'
import type { Adapter } from './adapters/types.ts'
import { showFull, type ScanContext } from './context.ts'
import { makeHeadline } from './headline.ts'
import { SCHEMA_VERSION, type Finding, type Report } from './model.ts'
import { findRisks } from './rules.ts'
import { VERSION } from './version.ts'

/** Add a new tool here. */
const ADAPTERS: Adapter[] = [claude, codex, antigravity]

/** Reads the config files and works out the report. Writes nothing and starts nothing. */
export function scan(ctx: ScanContext, now = new Date()): Report {
  const scans = ADAPTERS.map((a) => a.scan(ctx))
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

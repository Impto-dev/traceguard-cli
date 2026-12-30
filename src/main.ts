import * as path from 'node:path'
import { parseArgs } from 'node:util'
import { compareText, readSaved } from './changes-text.ts'
import { compare } from './changes.ts'
import type { ScanContext } from './context.ts'
import type { Report, Timeline } from './model.ts'
import { Reader } from './reader.ts'
import { scan, scanTimeline, scanUsed } from './scan.ts'
import { textReport } from './terminal.ts'
import { usedText } from './used-text.ts'
import { VERSION } from './version.ts'

/** Everything the command needs from the outside world, so tests can swap it. */
export interface World {
  args: string[]
  home: string
  cwd: string
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  system: ScanContext['system']
  terminal: boolean
  width: number
  out(text: string): void
  err(text: string): void
  /** Shows the dashboard and resolves when it stops. */
  dashboard(report: Report, rescan: () => Report, used: () => Report, timeline: () => Timeline): Promise<void>
}

const HELP = `traceguard-cli ${VERSION}
Shows what your AI coding agents can access. Read-only and local.

Usage: traceguard-cli scan [options]
       traceguard-cli compare <saved report> [--project <path>]

  scan              Show what your agents can access now.
  compare           Show what changed since a report you saved with scan --json.

  --no-open         Print the report only. The default when output isn't a terminal.
  --json            Print only JSON.
  --used            Also read past Claude Code and Codex sessions of this project,
                    and show what was used. Doesn't open the dashboard.
  --project <path>  The folder to scan. The default is the current folder.
  --help            Show this help.
  --version         Show the version.
`

/** Returns the exit code: 0 when the scan finishes, even with findings, and 1 when it can't. */
export async function main(world: World): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({
      args: world.args, allowPositionals: true,
      options: { 'no-open': { type: 'boolean' }, json: { type: 'boolean' }, used: { type: 'boolean' }, project: { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } },
    })
  } catch {
    // The parser's own message would repeat what was typed.
    world.err('TraceGuard does not know one of those options. Try: traceguard-cli --help\n')
    return 1
  }
  const { values, positionals } = parsed
  if (values.version) return world.out(`${VERSION}\n`), 0
  if (values.help || (positionals.length === 0 && world.args.length === 0)) return world.out(HELP), 0
  const [command, file, ...extra] = positionals
  if ((command !== 'scan' && command !== 'compare') || extra.length > 0 || (command === 'scan' && file !== undefined)) {
    world.err('The commands are scan and compare. Try: traceguard-cli --help\n')
    return 1
  }
  if (command === 'compare' && (file === undefined || values.json || values.used || values['no-open'])) {
    world.err('Compare needs one saved report, and its only option is --project. Try: traceguard-cli compare before.json\n')
    return 1
  }

  const reader = new Reader()
  const project = path.resolve(world.cwd, values.project ?? '.')
  if (!reader.isFolder(project)) {
    world.err("TraceGuard can't scan that project: the folder doesn't exist or can't be opened.\n")
    return 1
  }
  const { CLAUDE_CONFIG_DIR, CODEX_HOME, APPDATA, TEMP } = world.env
  const context: ScanContext = { home: world.home, project, platform: world.platform, env: { CLAUDE_CONFIG_DIR, CODEX_HOME, APPDATA, TEMP }, system: world.system, reader }
  const run = () => scan(context)
  const look = { colour: world.terminal && !world.env.NO_COLOR, width: world.width }
  if (command === 'compare') {
    const saved = readSaved(reader, path.resolve(world.cwd, file!))
    if (typeof saved === 'string') return world.err(`${saved}\n`), 1
    const now = run()
    if (saved.project !== now.project) {
      world.err('That report is about another folder. Use --project to choose the folder it came from.\n')
      return 1
    }
    world.out(compareText(compare(saved, now), look))
    return 0
  }
  const report = values.used ? scanUsed(context) : run()
  if (values.json) {
    // Plain ASCII, because Windows PowerShell garbles other letters when it saves the output.
    world.out(`${JSON.stringify(report, null, 2).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`)
    return 0
  }
  world.out(textReport(report, look))
  if (values.used) return world.out(`\n${usedText(report, look)}`), 0
  if (world.terminal && !values['no-open']) await world.dashboard(report, run, () => scanUsed(context), () => scanTimeline(context))
  return 0
}

/** Describes a crash by its position in the code only. The message could quote a config file. */
export function crashText(error: unknown): string {
  const frames = error instanceof Error ? (error.stack ?? '').split('\n').filter((l) => /^\s+at .*:\d+:\d+\)?$/.test(l)).slice(0, 5) : []
  return `TraceGuard stopped because of a bug in it. Your files were not changed.\n${frames.join('\n')}\n`
}

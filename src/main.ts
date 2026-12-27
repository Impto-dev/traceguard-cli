import * as path from 'node:path'
import { parseArgs } from 'node:util'
import type { ScanContext } from './context.ts'
import type { Report } from './model.ts'
import { Reader } from './reader.ts'
import { scan } from './scan.ts'
import { textReport } from './terminal.ts'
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
  dashboard(report: Report, rescan: () => Report): Promise<void>
}

const HELP = `traceguard-cli ${VERSION}
Shows what your AI coding agents can access. Read-only and local.

Usage: traceguard-cli scan [options]

  --no-open         Print the report only. The default when output isn't a terminal.
  --json            Print only JSON.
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
      options: { 'no-open': { type: 'boolean' }, json: { type: 'boolean' }, project: { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } },
    })
  } catch {
    // The parser's own message would repeat what was typed.
    world.err('TraceGuard does not know one of those options. Try: traceguard-cli --help\n')
    return 1
  }
  const { values, positionals } = parsed
  if (values.version) return world.out(`${VERSION}\n`), 0
  if (values.help || (positionals.length === 0 && world.args.length === 0)) return world.out(HELP), 0
  if (positionals.length !== 1 || positionals[0] !== 'scan') {
    world.err('The only command is scan. Try: traceguard-cli scan\n')
    return 1
  }

  const reader = new Reader()
  const project = path.resolve(world.cwd, values.project ?? '.')
  if (!reader.isFolder(project)) {
    world.err("TraceGuard can't scan that project: the folder doesn't exist or can't be opened.\n")
    return 1
  }
  const { CLAUDE_CONFIG_DIR, CODEX_HOME, APPDATA } = world.env
  const context: ScanContext = { home: world.home, project, platform: world.platform, env: { CLAUDE_CONFIG_DIR, CODEX_HOME, APPDATA }, system: world.system, reader }
  const run = () => scan(context)
  const report = run()
  if (values.json) {
    world.out(`${JSON.stringify(report, null, 2)}\n`)
    return 0
  }
  world.out(textReport(report, { colour: world.terminal && !world.env.NO_COLOR, width: world.width }))
  if (world.terminal && !values['no-open']) await world.dashboard(report, run)
  return 0
}

/** Describes a crash by its position in the code only. The message could quote a config file. */
export function crashText(error: unknown): string {
  const frames = error instanceof Error ? (error.stack ?? '').split('\n').filter((l) => /^\s+at .*:\d+:\d+\)?$/.test(l)).slice(0, 5) : []
  return `TraceGuard stopped because of a bug in it. Your files were not changed.\n${frames.join('\n')}\n`
}

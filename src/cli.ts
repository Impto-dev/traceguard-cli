#!/usr/bin/env node
import { homedir } from 'node:os'
import { openBrowser } from './browser.ts'
import { crashText, main } from './main.ts'
import type { Report } from './model.ts'
import { startServer } from './server.ts'

async function showDashboard(report: Report, rescan: () => Report): Promise<void> {
  const server = await startServer({ report, rescan })
  process.stdout.write(`\nDashboard: ${server.url}\nPress Ctrl+C to stop.\n`)
  openBrowser(server.url, process.platform, process.env)
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
  await server.close()
  process.stdout.write('\nTraceGuard has stopped.\n')
}

const windows = process.platform === 'win32'
const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
const programData = process.env.ProgramData ?? 'C:\\ProgramData'

try {
  process.exitCode = await main({
    args: process.argv.slice(2),
    home: homedir(),
    cwd: process.cwd(),
    platform: process.platform,
    env: process.env,
    system: {
      claude: windows ? `${programFiles}\\ClaudeCode` : process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code',
      codex: windows ? `${programData}\\OpenAI\\Codex` : '/etc/codex',
    },
    terminal: process.stdout.isTTY === true,
    width: process.stdout.columns ?? 80,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    dashboard: showDashboard,
  })
} catch (error) {
  process.stderr.write(crashText(error))
  process.exitCode = 1
}

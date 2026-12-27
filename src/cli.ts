#!/usr/bin/env node
import { homedir } from 'node:os'
import { crashText, main } from './main.ts'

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
    dashboard: async () => {},
  })
} catch (error) {
  process.stderr.write(crashText(error))
  process.exitCode = 1
}

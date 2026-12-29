// Where the double-click version starts. It has no terminal, so it prints nothing by itself.
import { homedir } from 'node:os'
import { getAsset } from 'node:sea'
import { openBrowser } from './browser.ts'
import { Reader } from './reader.ts'
import { runApp } from './run-app.ts'
import { systemFolders } from './system.ts'

const { platform, env } = process
// For tests, and for computers where the browser doesn't open by itself.
const print = process.argv.includes('--print-link')
await runApp(
  { home: homedir(), platform, env: { CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR, CODEX_HOME: env.CODEX_HOME, APPDATA: env.APPDATA, TEMP: env.TEMP }, system: systemFolders(platform, env), reader: new Reader() },
  (url) => (print ? void process.stdout.write(`${url}\n`) : openBrowser(url, platform, env)),
  (name) => Buffer.from(getAsset(name)),
)
process.exit(0)

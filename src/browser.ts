import { spawn } from 'node:child_process'
import * as path from 'node:path'

/** How to open a page in the default browser. This is the only program TraceGuard starts. */
export function browserCommand(url: string, platform: NodeJS.Platform, env: Record<string, string | undefined>): [string, string[]] {
  // Full paths, so a project can't plant its own program with the same name.
  if (platform === 'win32') return [path.win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url]]
  if (platform === 'darwin') return ['/usr/bin/open', [url]]
  return ['/usr/bin/xdg-open', [url]]
}

export function openBrowser(url: string, platform: NodeJS.Platform, env: Record<string, string | undefined>): void {
  const [program, args] = browserCommand(url, platform, env)
  const child = spawn(program, args, { stdio: 'ignore', detached: true, shell: false })
  // The link is printed too, so failing to open it is fine.
  child.on('error', () => {})
  child.unref()
}

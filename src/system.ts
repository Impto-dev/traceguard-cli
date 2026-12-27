import type { ScanContext } from './context.ts'

/** Where organisations put managed settings on this computer. */
export function systemFolders(platform: NodeJS.Platform, env: Record<string, string | undefined>): ScanContext['system'] {
  const windows = platform === 'win32'
  return {
    claude: windows ? `${env.ProgramFiles ?? 'C:\\Program Files'}\\ClaudeCode` : platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code',
    codex: windows ? `${env.ProgramData ?? 'C:\\ProgramData'}\\OpenAI\\Codex` : '/etc/codex',
  }
}

// Compares the Claude Code tools TraceGuard knows with the ones on Claude Code's own page.
// Run it before a release: one tool it doesn't know turns every "Not seen" into "Can't tell".
// Only for maintainers. It goes online, so it isn't part of the package.
import { KNOWN_TOOLS } from '../src/adapters/claude-sessions.ts'

const PAGE = 'https://code.claude.com/docs/en/tools-reference.md'

/** Looked at, and left unknown on purpose: they can reach things that a session doesn't say enough about. */
const LEFT_OUT = {
  Artifact: 'publishes a file',
  CodeHost: 'posts to a code host',
  LSP: 'reads files through a language server',
  McpEvents: 'uses MCP servers',
  RemoteTrigger: 'changes tasks in the cloud',
  REPL: 'runs code',
  SendFeedback: 'sends a report',
  ShareOnboardingGuide: 'uploads a file',
}

/** The names in the first column of the page's list of tools. */
export function toolsOn(page) {
  const lines = page.split(/\r?\n/)
  const start = lines.findIndex((l) => /^\|\s*Tool\s*\|/.test(l))
  if (start === -1) return []
  const rest = lines.slice(start + 2)
  const end = rest.findIndex((l) => !l.startsWith('|'))
  return rest.slice(0, end === -1 ? undefined : end).flatMap((l) => /^\|\s*`(\w+)`/.exec(l)?.[1] ?? [])
}

export const newTools = (names) => names.filter((n) => !KNOWN_TOOLS.has(n) && !Object.hasOwn(LEFT_OUT, n))

if (import.meta.main ?? process.argv[1]?.endsWith('check-tools.mjs')) {
  const answer = await fetch(PAGE)
  const names = answer.ok ? toolsOn(await answer.text()) : []
  // The page has listed far more than this since 2025, so fewer means it changed shape.
  if (names.length < 20) {
    console.error(`Could not read the list of tools on ${PAGE}. Look at the page, then fix this script.`)
    process.exit(1)
  }
  const missing = newTools(names)
  if (missing.length) {
    console.error(`New on ${PAGE}: ${missing.join(', ')}\nFind out what each one can reach. Then add it to src/adapters/claude-sessions.ts, or to LEFT_OUT here with the reason.`)
    process.exit(1)
  }
  console.log(`All ${names.length} tools on the page are known or left out on purpose.`)
}

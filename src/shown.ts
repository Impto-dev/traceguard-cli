// Decides what the timeline may show of one thing an agent did. Text from a session can hold anything, so this
// shows less rather than more. Anything long, on several lines, or that could hold a secret is not shown.
import { knownIn } from './commands.ts'
import { isInside, normal, show, type ScanContext } from './context.ts'
import type { Step } from './model.ts'
import type { SecretPlace } from './adapters/secrets.ts'
import { isSecretFile } from './reader.ts'
import { HIDDEN, looksSecret, own, safeText, type Safe } from './safe.ts'
import type { Use } from './sessions.ts'

/** Longer text says little on a page, and takes long to check. */
const LONGEST = 500
/** How much of a command is looked at to see what it does. */
const LOOKED_AT = 4000

/** A token inside a longer word, or in small letters, which the usual check could take for a name. */
const TOKEN_INSIDE = /(gh[pousr]_|github_pat_|glpat-|xox[a-z]-|npm_|hf_|shpat_|dop_v1_|lin_api_)[a-z0-9_-]{8,}|(akia|asia)[0-9a-z]{12,}|aiza[\w-]{20,}|(sk|pk|rk)[-_](live|test|ant|proj)[-_][\w-]{8,}/i
/** Programs and words that take a password in ways of their own. */
const SIGNS_IN = /\b(login|log-in|signin|passwd|chpasswd|htpasswd|sshpass|keyring|vault|kinit|expect|askpass)\b|\s-p\s*["']?[^\s"'-]\S*.*@|\b(docker|podman|mysql\w*|mariadb\w*|psql|mongo\w*|7z|zip|unzip|sshpass)\b.*\s-{1,2}p(ass)?\w*[=\s]*\S/i

/** Text on one line and without anything that could be a secret, or null. Written in a new string, so nothing longer stays in memory. */
function plain(raw: string): Safe | null {
  if (raw.length > LONGEST) return null
  // A quote, a line break or an underscore can split or hide a token without changing it.
  const joined = raw.replace(/["'\\`^]|\s*\\\r?\n\s*/g, '')
  if (looksSecret(raw) || looksSecret(joined) || TOKEN_INSIDE.test(raw) || TOKEN_INSIDE.test(joined)) return null
  const text = safeText(raw)
  return text === HIDDEN ? null : own(Buffer.from(text).toString())
}
const NAME = own('(name not shown)')

/** Only the site of an address. The rest can be private. */
const sitesOnly = (text: string) => text
  .replace(/\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'/?#]+)[/?#][^\s"']*/gi, '$1/…')
  .replace(/(^|[\s"'=])((?:[\w-]{1,63}\.){1,8}[a-z]{2,24}(?::\d+)?)\/[^\s"']+/gi, '$1$2/…')

function shownCommand(text: string): Safe {
  const without = (why: string) => own(`(${[knownIn(text).join(', '), why].filter(Boolean).join(': ')})`)
  const line = text.trim()
  if (line.length > LONGEST) return without('long command, not shown')
  // More lines are often the content of a file or a script.
  if (/[\r\n]/.test(line) || line.includes('<<')) return without('several lines, not shown')
  if (SIGNS_IN.test(line)) return without('hidden, it may hold a secret')
  const shown = plain(line)
  if (!shown) return without('hidden, it may hold a secret')
  return own(sends(line) || /:\/\//.test(line) ? sitesOnly(shown) : shown)
}

// --- What a command does, as far as its words show ---
const OPENS = new Set(['cat', 'bat', 'less', 'more', 'head', 'tail', 'type', 'gc', 'get-content', 'source', '.', 'base64', 'xxd', 'strings', 'openssl'])
/** These open what comes first, and write what comes last. */
const COPIES = new Set(['cp', 'copy', 'copy-item', 'scp', 'mv', 'rsync'])
const SENDS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'invoke-webrequest', 'invoke-restmethod', 'iwr', 'irm', 'nc', 'ncat', 'netcat', 'scp', 'sftp', 'ftp', 'ssh', 'rsync'])
const HERE = /^(\w+:\/\/)?([^/@\s]*@)?(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal)([:/]|$)/i
const EXAMPLE = /\.(example|sample|template|dist|pub)$/i

export const isSecret = (file: string) => isSecretFile(file) && !EXAMPLE.test(file)

/** Each part of a line: the program, what it is given, and where a > sends its output left out. */
function parts(text: string): { program: string; given: string[] }[] {
  return text.slice(0, LOOKED_AT).split(/&&|\|\||[;|&\n(){}]/).map((part) => {
    const words = part.replace(/\d?>{1,2}\s*[^\s<]+/g, ' ').replace(/["'`]/g, '').split(/\s+/).filter(Boolean)
    const at = words.findIndex((w) => !/^[A-Za-z_]\w*=/.test(w) && w !== 'sudo')
    return { program: (words[at] ?? '').replace(/^.*[\\/](?=.)/, '').replace(/\.exe$/i, '').toLowerCase(), given: words.slice(at + 1).filter((w) => !w.startsWith('-')) }
  })
}
/** Where in the line it opens a secret file, or -1. */
const opensSecret = (text: string) => parts(text).findIndex(({ program, given }) => (OPENS.has(program) ? given : COPIES.has(program) ? given.slice(0, -1) : []).some(isSecret))
/** Where in the line it reaches another computer, or -1. The last place counts, because that is after more of the line. */
const sendsAt = (text: string) => parts(text).findLastIndex(({ program, given }) => {
  if (!SENDS.has(program)) return false
  const there = given.filter((g) => !HERE.test(g))
  return /^(scp|rsync)$/.test(program) ? there.some((g) => /^[^\\/]{2,}:/.test(g)) : there.some((g) => /:\/\/|\.[a-z]{2,}|@/i.test(g)) || (/^(ssh|sftp|ftp|nc|ncat|netcat)$/.test(program) && there.length > 0)
})
const sends = (text: string) => sendsAt(text) !== -1

export function shownStep(ctx: ScanContext, places: SecretPlace[], use: Use): Omit<Step, 'at' | 'outcome'> {
  if (use.kind === 'search') return { kind: 'online', what: own('Web search') }
  if (use.kind === 'site') return { kind: 'online', what: plain(use.domain) ?? NAME, sends: true }
  if (use.kind === 'mcp') return { kind: 'mcp', what: plain(use.name.slice(0, LONGEST + 1).replace(/^mcp__/, '').replace(/__/, ': ').replace(/: $/, '')) ?? NAME }
  if (use.kind === 'command') {
    if (use.text === null) return { kind: 'command', what: own('(a command that the session does not name)') }
    const [opened, sent] = [opensSecret(use.text), sendsAt(use.text)]
    return {
      kind: 'command', what: shownCommand(use.text),
      ...(opened !== -1 ? { secret: true as const } : {}), ...(sent !== -1 ? { sends: true as const } : {}),
      ...(opened !== -1 && sent >= opened ? { both: true as const } : {}),
    }
  }
  const outside = !isInside(ctx, use.path, ctx.project)
  // A search looks at names, or at many files. It isn't the same as opening one.
  const secret = use.kind === 'read' && !use.search && !EXAMPLE.test(use.path) && (isSecret(use.path) || places.some((p) => p.files.some((f) => normal(ctx, f) === normal(ctx, use.path))))
  const what = use.path.length > LONGEST ? null : normal(ctx, use.path) === normal(ctx, ctx.project) ? own('The project folder') : plain(show(ctx, use.path))
  return { kind: use.kind, what: what && what !== HIDDEN ? what : NAME, ...(outside ? { outside: true as const } : {}), ...(secret ? { secret: true as const } : {}) }
}

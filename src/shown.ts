// Decides what the timeline may show of one thing an agent did. Text from a session can hold anything, and nobody can
// list every way to write a secret. So a command is taken apart, and only the parts known to be harmless are shown.
import { knownIn, splitCommand, type Shell } from './commands.ts'
import { isInside, normal, show, type ScanContext } from './context.ts'
import type { Step } from './model.ts'
import type { SecretPlace } from './adapters/secrets.ts'
import { isSecretFile } from './reader.ts'
import { HIDDEN, looksSecret, own, safeText, visible, type Safe } from './safe.ts'
import type { Use } from './sessions.ts'

/** Longer names say little on a page, and take long to check. */
const LONGEST = 500
const MOST_PARTS = 6
const MOST_WORDS = 12
const NAME = own('(name not shown)')
const MORE = '…'

/** A token inside a longer word, or in small letters, which the usual check could take for a name. */
const TOKEN_INSIDE = /(gh[pousr]_|github_pat_|glpat-|xox[a-z]-|npm_|hf_|shpat_|dop_v1_|lin_api_)[a-z0-9_-]{8,}|(akia|asia)[0-9a-z]{12,}|aiza[\w-]{20,}|(sk|pk|rk)[-_](live|test|ant|proj)[-_][\w-]{8,}/i
const clean = (text: string) => !looksSecret(text) && !TOKEN_INSIDE.test(text)

/** The name of a file, a site or a tool, or null. Written in a new string, so nothing longer stays in memory. */
function plain(raw: string): Safe | null {
  if (raw.length > LONGEST) return null
  // Marks that nobody sees could split a token, so they go before the check.
  const text = visible(raw)
  if (!clean(text) || !clean(text.replace(/["'\\`^]/g, ''))) return null
  const safe = safeText(text)
  return safe === HIDDEN ? null : own(Buffer.from(safe).toString())
}

// --- What a command may show ---
/** Programs whose arguments are file names, folders and simple words. */
const PLAIN = new Set(`git npm pnpm yarn bun ls dir cd pwd mkdir rmdir rm mv cp cat head tail wc touch tree stat file du df chmod
  tsc eslint prettier biome vite vitest jest webpack next turbo pytest ruff black mypy flake8 cargo rustc go gofmt dotnet gradle mvn make cmake
  get-childitem get-content get-item set-location get-location test-path new-item remove-item copy-item move-item rename-item resolve-path`.split(/\s+/))
/** These run a file. What comes after it is for that file, and could be anything. */
const RUNS_FILE = new Set(['node', 'python', 'python3', 'py', 'tsx', 'deno', 'npx', 'bunx', 'ruby', 'php', 'perl', 'bash', 'sh', 'pwsh', 'powershell'])
/** With one of these words near, a value could be a password. */
const NEAR_SECRET = /config|login|adduser|token|auth|pass|secret|credential|key|otp|sign|user|env|set$|^--?(p|b|u|m|c|e)$/i
/** Letters that only appear in file names, folders and simple words. No "=", which gives something a value. */
const SIMPLE = /^[\w@.,/\\:~*+-]{1,120}$/

/** The words of one part, with null for a word in quotes or one that isn't written out. */
function wordsOf(part: string): (string | null)[] {
  const words = part.replace(/\d?&?>{1,2}&?\s*("[^"]*"|'[^']*'|[^\s"'<]+)/g, ' ').match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []
  return words.map((w) => (/["'`$%^]/.test(w) ? null : w))
}
const nameOf = (word: string | null | undefined) => (word ?? '').replace(/^.*[\\/](?=.)/, '').replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase()

/** The program, what it is given, and nothing that was set before it. */
function take(part: string): { program: string; given: (string | null)[] } {
  const words = wordsOf(part)
  // KEY=value before a program, also with its value in quotes.
  let at = 0
  while (at < words.length && (words[at] === null || /^[A-Za-z_]\w*=/.test(words[at]!) || words[at] === 'sudo')) at++
  return { program: nameOf(words[at]), given: words.slice(at + 1) }
}

function shownPart(part: string): string {
  const { program, given } = take(part)
  const [known] = knownIn(program)
  if (SENDS.has(program)) {
    const sites = targets(program, given).map((t) => t.site).filter((s): s is Safe => s !== null)
    return [known ?? program, ...new Set(sites), MORE].slice(0, 4).join(' ')
  }
  if (!known && !PLAIN.has(program) && !RUNS_FILE.has(program)) return MORE
  const name = known ?? program
  if (!given.length) return name
  const fits = (w: string | null) => w !== null && SIMPLE.test(w) && !w.includes('://') && !/^[\w.-]+@|:[^\\/]*@/.test(w) && clean(w)
  if (RUNS_FILE.has(program)) return [name, fits(given[0]!) && !given[0]!.startsWith('-') ? given[0] : MORE, ...(given.length > 1 ? [MORE] : [])].join(' ').replace(/… …$/, MORE)
  if (!PLAIN.has(program) || given.some((w, i) => w !== null && NEAR_SECRET.test(w) && !/[./\\]/.test(w) && !(/^-m$/.test(w) && given[i + 1] === null) && !/^-[a-z]$/i.test(w))) return `${name} ${MORE}`
  const out: string[] = []
  for (const [i, w] of given.slice(0, MOST_WORDS).entries()) {
    // What follows a short option can be its value, and only a file or folder is clear enough to show.
    const value = i > 0 && /^-[a-z]$/i.test(given[i - 1] ?? '') && !/^-/.test(w ?? '-') && !/[./\\]/.test(w ?? '')
    const word = fits(w) && !value ? w! : MORE
    if (word !== MORE || out.at(-1) !== MORE) out.push(word)
  }
  if (given.length > MOST_WORDS && out.at(-1) !== MORE) out.push(MORE)
  return [name, ...out].join(' ')
}

function shownCommand(text: string, shell: Shell): Safe {
  const parts = splitCommand(text, shell)
  if (!parts?.length) {
    const names = knownIn(text).join(', ')
    return own(names ? `(${names}, and more that is not shown)` : '(command not shown)')
  }
  const out: string[] = []
  for (const p of parts) {
    const one = shownPart(p.text)
    if (out.at(-1) !== one) out.push(one)
    if (out.length > MOST_PARTS) break
  }
  const line = [...out.slice(0, MOST_PARTS), ...(out.length > MOST_PARTS && out[MOST_PARTS - 1] !== MORE ? [MORE] : [])].join('; ')
  // The parts are harmless on their own. This is for what they could spell together.
  return line === MORE || !clean(line) ? own('(command not shown)') : own(Buffer.from(line).toString())
}

// --- What a command does, as far as its words show ---
const OPENS = new Set(['cat', 'bat', 'less', 'more', 'head', 'tail', 'type', 'gc', 'get-content', 'source', '.', 'base64', 'xxd', 'strings', 'openssl'])
/** These open what comes first, and write what comes last. */
const COPIES = new Set(['cp', 'copy', 'copy-item', 'scp', 'mv', 'rsync'])
const SENDS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'invoke-webrequest', 'invoke-restmethod', 'iwr', 'irm', 'nc', 'ncat', 'netcat', 'scp', 'sftp', 'ftp', 'ssh', 'rsync'])
const HERE = /^(localhost|.*\.localhost|127(\.\d+){3}|0\.0\.0\.0|\[?::1?\]?|host\.docker\.internal)$/i
const EXAMPLE = /\.(example|sample|template|dist|pub)$/i
/** Options that take no value, so what follows one can be an address. */
const ALONE = /^(-[sSfLkIvgiOJ#]+|--(silent|show-error|fail|location|insecure|head|verbose|include|compressed|remote-name|quiet|no-verbose))$/

export const isSecret = (file: string) => isSecretFile(file) && !EXAMPLE.test(file)

/** Where a sending program goes. The site is null when it can't be shown. */
function targets(program: string, given: (string | null)[]): { site: Safe | null; here: boolean }[] {
  const bare = given.map((g) => g)
  const site = (host: string) => ({ site: /^[\w.-]{1,253}$/.test(host) ? plain(host) : null, here: HERE.test(host) })
  if (/^(ssh|sftp|ftp|nc|ncat|netcat)$/.test(program)) {
    const first = bare.find((g, i) => g === null || (!g.startsWith('-') && !/^-[a-z]$/i.test(bare[i - 1] ?? '')))
    return first === undefined ? [] : [site((first ?? '').replace(/^.*@/, '').replace(/:.*$/, ''))]
  }
  if (/^(scp|rsync)$/.test(program)) return bare.flatMap((g) => /^(?:[^@/\\\s]*@)?([^:/\\\s]{2,}):/.exec(g ?? '')?.[1] ?? []).map(site)
  const out: ReturnType<typeof site>[] = []
  for (const [i, g] of bare.entries()) {
    if (g === null) continue
    const address = /^(?:--url=)?([a-z][a-z0-9+.-]*:\/\/\S+)$/i.exec(g)?.[1]
    const before = bare[i - 1]
    const host = /^((?:[\w-]+\.)+[a-z]{2,}|localhost|\d+(?:\.\d+){3})(?::\d+)?(?:[/?#].*)?$/i.exec(g)?.[1]
    // An address given to an option such as --proxy, or a file such as -o x.json, isn't where it goes.
    const free = i === 0 || before === null || !before!.startsWith('-') || ALONE.test(before!) || before === '--url'
    if (address && free) try {
      out.push(site(new URL(address).hostname))
    } catch {
      out.push({ site: null, here: false })
    }
    else if (host && free) out.push(site(host))
  }
  return out
}

/** What a command opens and sends. `doubt` means its answer doesn't prove that both of them ran and worked. */
function doing(text: string, shell: Shell): { opened: boolean; sent: boolean; both: boolean; doubt: boolean } {
  const split = splitCommand(text, shell)
  // Too complicated to split, so this only has a rough look at the start.
  const parts = split ?? text.slice(0, 4000).split(/&&|\|\||[;|&\n(){}]/).map((t) => ({ text: t, sure: false }))
  let [opened, sent, both, doubt] = [false, false, false, !split || text.includes('||')]
  for (const part of parts) {
    // Quotes only matter for what is shown.
    const { program, given } = take(split ? part.text.replace(/(["'])([^"'$`]*)\1/g, (all, _, inside: string) => (/\s/.test(inside) ? all : inside)) : part.text.replace(/["'`]/g, ''))
    const names = given.filter((g): g is string => g !== null && !g.startsWith('-'))
    const opens = (OPENS.has(program) ? names : COPIES.has(program) ? names.slice(0, -1) : []).some(isSecret)
    const sends = SENDS.has(program) && targets(program, given).some((t) => !t.here)
    if ((opens || sends) && !part.sure) doubt = true
    opened ||= opens
    sent ||= sends
    // Only what comes after opening it can carry it.
    both ||= sends && opened
  }
  return { opened, sent, both, doubt: doubt && (opened || sent) }
}

export function shownStep(ctx: ScanContext, places: SecretPlace[], use: Use): Omit<Step, 'at' | 'outcome'> {
  if (use.kind === 'search') return { kind: 'online', what: own('Web search') }
  if (use.kind === 'site') return { kind: 'online', what: plain(use.domain) ?? NAME, ...(HERE.test(use.domain) ? {} : { sends: true as const }) }
  if (use.kind === 'mcp') {
    const name = use.name.length > LONGEST ? null : plain(use.name.replace(/^mcp__/, '').replace(/__/, ': ').replace(/: $/, ''))
    return { kind: 'mcp', what: name ?? NAME }
  }
  if (use.kind === 'command') {
    if (use.text === null) return { kind: 'command', what: own('(a command that the session does not name)') }
    const { opened, sent, both, doubt } = doing(use.text, use.tool)
    return {
      kind: 'command', what: shownCommand(use.text, use.tool), ...(opened ? { secret: true as const } : {}), ...(sent ? { sends: true as const } : {}),
      ...(both ? { both: true as const } : {}), ...(doubt ? { doubt: true as const } : {}),
    }
  }
  const outside = !isInside(ctx, use.path, ctx.project)
  // A search looks at names, or at many files. It isn't the same as opening one.
  const secret = use.kind === 'read' && !use.search && !EXAMPLE.test(use.path) && (isSecret(use.path) || places.some((p) => p.files.some((f) => normal(ctx, f) === normal(ctx, use.path))))
  const what = use.path.length > LONGEST ? null : normal(ctx, use.path) === normal(ctx, ctx.project) ? own('The project folder') : plain(show(ctx, visible(use.path)))
  return { kind: use.kind, what: what && what !== HIDDEN ? what : NAME, ...(outside ? { outside: true as const } : {}), ...(secret ? { secret: true as const } : {}) }
}

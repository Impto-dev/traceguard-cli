// Turns raw config text into text that is safe to keep. Everything that leaves a
// parsed file goes through here first, so no other module ever holds a secret.

declare const safeBrand: unique symbol
/** Text that has been checked for secrets and stripped of control characters. */
export type Safe = string & { readonly [safeBrand]: true }

export const HIDDEN = '(hidden)' as Safe

/** Marks text written by TraceGuard itself as safe. Never pass config text here. */
export const own = (text: string): Safe => text as Safe

// Control characters, bidirectional overrides, zero-width characters and other
// invisible marks that could disguise text in a terminal or on the page.
const INVISIBLE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/gu

/** Removes anything that could move the cursor, change colours or hide text. */
export const visible = (text: string) => text.replace(INVISIBLE, '')

export function clean(text: string): string {
  const out = text.replace(INVISIBLE, '')
  return out.length > 300 ? `${out.slice(0, 299)}…` : out
}

const TOKEN_SHAPES = [
  /\b(sk|pk|rk)[-_][A-Za-z0-9_-]{8,}/,
  /\bgh[pousr]_[A-Za-z0-9]{8,}/,
  /\bgithub_pat_\w{8,}/,
  /\bglpat-[\w-]{8,}/,
  /\bxox[a-z]-[\w-]{6,}/,
  /\b(AKIA|ASIA)[0-9A-Z]{10,}/,
  /\bAIza[\w-]{10,}/,
  /\bya29\.[\w-]{6,}/,
  /\beyJ[\w-]{6,}\.[\w-]+/,
  /\b(npm|hf|shpat|figd|ntn|secret|dop_v1|lin_api)_[A-Za-z0-9]{8,}/,
  /\bpypi-[\w-]{8,}/,
  /\bSG\.[\w-]{6,}/,
  /-----BEGIN/,
]

/** Long IDs. They could be secrets, so they stay hidden, but on their own they prove nothing. */
const ID_SHAPES = [
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  /\b[0-9a-f]{32,}\b/i,
]

const SECRET_WORD =
  'pass(?:word|wd|phrase|code)?|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|auth(?!or)\\w*|bearer|credentials?|cookie|session[-_]?(?:id|key)|signature'

const SECRET_SYNTAX = [
  // password=..., "token": ..., api_key:...
  new RegExp(`(?:${SECRET_WORD})\\w*["']?\\s*[=:]\\s*["']?[^\\s*"')]`, 'i'),
  // --password value, --api-key=value, -token value
  new RegExp(`(?:^|\\s)--?[\\w-]*(?:${SECRET_WORD}|key)[\\w-]*[=\\s]\\s*["']?[^\\s*"'-]`, 'i'),
  /\b(bearer|basic)\s+[^\s*]/i,
  // NAME=value before or inside a command. Environment values are always hidden.
  /(?:^|[\s;&|("'])[A-Za-z_]\w*=[^\s*)]/,
  /\$env:\w+\s*=/i,
  // user:password@host, and query strings
  /:\/\/[^/\s@]+@/,
  /:\/\/\S*[?#][^\s*]/,
  // curl -u name:password, headers, and database clients that take -pPASSWORD
  /(?:^|\s)(?:-u|--user)[=\s]*\S+:\S/,
  /(?:^|\s)(?:-H|--header)[=\s]*["']?[^\s"':]+:\s*\S/,
  /\b(mysql\w*|mariadb\w*|sshpass|7z)\b.*\s-p\S/,
  /\bredis-cli\b.*\s-a\s*\S/,
]

function looksRandom(text: string): boolean {
  for (const part of text.split(/[^A-Za-z0-9+=]+/)) {
    if (part.length < 16) continue
    const digits = part.replace(/\D/g, '').length
    const letters = part.replace(/[^A-Za-z]/g, '').length
    if (digits >= 2 && letters >= 2) return true
    let flips = 0
    for (let i = 1; i < part.length; i++) {
      if (/[a-z]/.test(part[i - 1]!) !== /[a-z]/.test(part[i]!)) flips++
    }
    if (part.length >= 20 && flips / part.length > 0.4) return true
  }
  return false
}

/** Checks for the shape of a token only, not for syntax such as name=value. */
const looksLikeToken = (text: string) => TOKEN_SHAPES.some((r) => r.test(text)) || ID_SHAPES.some((r) => r.test(text)) || looksRandom(text)

/** Sure enough to report. Ordinary words such as "sk-learn-examples" have no digits, and real tokens nearly always do. */
const isToken = (text: string) =>
  TOKEN_SHAPES.some((r) => {
    const found = r.exec(text)?.[0]
    return found !== undefined && (/\d/.test(found) || /^(AKIA|ASIA|AIza|ya29|eyJ|SG\.|---)/.test(found))
  })

export function looksSecret(text: string): boolean {
  const t = text.replace(INVISIBLE, '')
  return looksLikeToken(t) || SECRET_SYNTAX.some((r) => r.test(t))
}

/** Free text such as a path or a name. Hidden completely if any part looks secret. */
export const safeText = (raw: string): Safe => (looksSecret(raw) ? HIDDEN : own(clean(raw)))

export interface SafeRule {
  tool: Safe
  /** What is inside the brackets. Null for a bare tool name. */
  spec: Safe | null
  /** The rule as it can be shown. */
  text: Safe
  hidden: boolean
}

/** A permission rule such as `Bash(git push *)`. Null if it isn't one. */
export function safeRule(raw: string): SafeRule | null {
  const m = /^\s*([^()\s]{1,200})\s*(?:\(([\s\S]*)\))?\s*$/.exec(raw)
  if (!m) return null
  const tool = safeText(m[1]!)
  if (m[2] === undefined) return { tool, spec: null, text: tool, hidden: tool === HIDDEN }
  const spec = safeText(m[2])
  const hidden = tool === HIDDEN || spec === HIDDEN
  return { tool, spec, text: own(`${tool}(${hidden ? 'hidden: looks like a secret' : spec})`), hidden }
}

/** True when a value is only a reference such as ${TOKEN} or $TOKEN. */
export function isReference(value: string): boolean {
  const rest = value
    .replace(/\$\{[A-Za-z_]\w*(?::-([^}]*))?\}/g, (_, fallback?: string) => fallback ?? '')
    .replace(/^\$[A-Za-z_]\w*$/, '')
    .replace(/^(bearer|basic|token)\s*$/i, '')
  return rest.trim() === ''
}

const PLACEHOLDER = /^(<.*>|\[.*\]|\{\{.*\}\}|your[-_ ].*|.*[-_]here|x{3,}|\*{3,}|change[-_ ]?me|todo|example)$/i
const TRIVIAL = /^(true|false|yes|no|on|off|none|null|\d{1,6})$/i
const SECRET_NAME =
  /(token|secret|passw|passphrase|pwd|credential|authorization|cookie|api[-_]?key|access[-_]?key|private[-_]?key|[-_]key$|^key$|[-_]pat$|[-_]auth$|^auth$|^x-.*key)/i

export type SecretType = 'token' | 'password' | 'API key' | 'connection string' | 'secret'

/** Works out whether a named value is a written-out secret. Returns only its type. */
export function secretType(name: string, value: string): SecretType | null {
  const v = value.trim()
  if (v === '' || isReference(v) || PLACEHOLDER.test(v) || TRIVIAL.test(v)) return null
  if (/:\/\/[^/\s@]*:[^/\s@]+@/.test(v)) return 'connection string'
  const named = SECRET_NAME.test(name)
  if (!named && !isToken(v) && !/^bearer\s/i.test(v)) return null
  if (/pass|pwd/i.test(name)) return 'password'
  if (/api[-_]?key|[-_]key$|^key$/i.test(name)) return 'API key'
  if (/secret|credential|cookie/i.test(name)) return 'secret'
  return 'token'
}

export interface SafeUrl {
  /** Scheme and host only. Paths can carry tokens too. */
  host: Safe
  secret: SecretType | null
}

export function safeUrl(raw: string): SafeUrl {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { host: /^\$\{?\w+/.test(raw) ? own('(set by an environment variable)') : own('(address not shown)'), secret: null }
  }
  let secret: SecretType | null = null
  if (url.password !== '' && !isReference(decode(url.password))) secret = 'password'
  for (const [name, value] of url.searchParams) secret ??= secretType(name, value)
  if (isToken(url.pathname)) secret ??= 'token'
  const host = `${url.protocol}//${url.host}`
  return { host: looksSecret(host) ? own(`${clean(url.protocol)}//(hidden)`) : own(clean(host)), secret }
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

export interface SafeCommand {
  /** The program's name, without its folder. */
  program: Safe
  /** The package it downloads, when that can be read with certainty. */
  pkg: Safe | null
  /** False when a new version could be downloaded without anyone choosing it. */
  pinned: boolean | null
  /** Names of flags. Never their values. */
  flags: Safe[]
  secret: SecretType | null
}

const RUNNERS: Record<string, 'npm' | 'python' | 'docker'> = {
  npx: 'npm', bunx: 'npm', pnpx: 'npm', uvx: 'python', pipx: 'python', docker: 'docker', podman: 'docker',
}
const PROGRAMS = new Set([
  ...Object.keys(RUNNERS), 'npm', 'pnpm', 'yarn', 'bun', 'node', 'deno', 'python', 'python3', 'uv', 'cmd', 'powershell', 'pwsh', 'bash', 'sh', 'go', 'cargo', 'java', 'ruby', 'php', 'dotnet',
])
const NO_VALUE_FLAGS = new Set(['-y', '--yes', '-q', '--quiet', '--prefer-online', '--prefer-offline', '--offline', '--bun', '--no-cache', '--isolated', '--refresh', '-i', '-t', '-it', '-d', '--rm', '--init', '--interactive', '--tty', '--privileged'])
const VALUE_FLAGS = new Set(['-e', '--env', '--env-file', '-v', '--volume', '--mount', '--name', '--network', '--net', '-p', '--publish', '-w', '--workdir', '-u', '--user', '--python', '--with', '--index-url', '--platform', '--pull', '--add-host', '--entrypoint', '-l', '--label'])

const baseName = (path: string) => path.split(/[\\/]/).pop()!.replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase()

/** Describes how an MCP server starts, keeping only names. */
export function safeCommand(command: string, rawArgs: readonly string[]): SafeCommand {
  // Some configs put the whole command line in one string.
  const words = [...(/\s/.test(command) && !/[\\/]/.test(command) ? command.split(/\s+/) : [command]), ...rawArgs]
  let secret: SecretType | null = null
  const flags: Safe[] = []
  words.slice(1).forEach((word, i) => {
    const m = /^--?[A-Za-z][\w-]*/.exec(word)
    if (m) {
      // A single dash can have its value stuck on, as in -pPASSWORD.
      const name = word.startsWith('--') ? m[0] : m[0].slice(0, 2)
      if (!looksSecret(name) && !flags.includes(own(name))) flags.push(own(clean(name)))
      const inline = /^--?[\w-]+=([\s\S]*)$/.exec(word)?.[1]
      const next = words[i + 2]
      const value = inline ?? (next !== undefined && !next.startsWith('-') ? next : '')
      secret ??= secretType(m[0].replace(/^-+/, ''), value)
      // docker -e NAME=value
      const pair = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(value)
      if (pair) secret ??= secretType(pair[1]!, pair[2]!)
    } else {
      secret ??= secretType('', word)
      const pair = /^([A-Za-z_][\w-]*)=([\s\S]*)$/.exec(word)
      if (pair) secret ??= secretType(pair[1]!, pair[2]!)
      if (/^https?:/i.test(word)) secret ??= safeUrl(word).secret
    }
  })

  let rest = words
  if (baseName(rest[0]!) === 'cmd' && /^\/[ck]$/i.test(rest[1] ?? '')) rest = rest.slice(2)
  const name = baseName(rest[0] ?? '')
  const program = PROGRAMS.has(name) ? own(name) : /^[\w.+-]{1,40}$/.test(name) ? safeText(name) : own('a program')

  let runner = RUNNERS[name]
  let args = rest.slice(1)
  const sub = args[0]
  if (!runner && ((name === 'pnpm' || name === 'yarn') && sub === 'dlx' || name === 'npm' && (sub === 'exec' || sub === 'x') || name === 'bun' && sub === 'x')) {
    runner = 'npm'
    args = args.slice(1)
  } else if (name === 'uv' && sub === 'tool' && args[1] === 'run') {
    runner = 'python'
    args = args.slice(2)
  } else if ((runner === 'docker' || name === 'pipx') && sub === 'run') {
    args = args.slice(1)
  } else if (runner === 'docker' || name === 'pipx') {
    runner = undefined
  }
  const pkg = runner ? findPackage(runner, args) : null
  return { program, pkg: pkg?.name ?? null, pinned: runner ? (pkg?.pinned ?? null) : null, flags, secret }
}

function findPackage(runner: 'npm' | 'python' | 'docker', args: readonly string[]): { name: Safe; pinned: boolean } | null {
  let found: string | undefined
  for (let i = 0; i < args.length && found === undefined; i++) {
    const a = args[i]!
    const named = /^(?:--package|--from|--spec)=(.+)$/.exec(a)
    if (named) found = named[1]
    else if (a === '--package' || a === '--from' || a === '--spec' || (runner === 'npm' && a === '-p')) found = args[i + 1]
    else if (a === '--' || NO_VALUE_FLAGS.has(a)) continue
    else if (runner !== 'npm' && VALUE_FLAGS.has(a)) i++
    else if (runner !== 'npm' && [...VALUE_FLAGS].some((f) => a.startsWith(`${f}=`))) continue
    // An unknown flag might take a value, and that value might be a secret.
    else if (a.startsWith('-')) return null
    else found = a
  }
  if (found === undefined) return null
  const shape = {
    npm: /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:@[\w.^~*<>=|+-]+)?$/i,
    python: /^[a-z0-9][\w.-]*(?:\[[\w,-]+\])?(?:(?:==|@|>=|~=)[\w.*+-]+)?$/i,
    docker: /^[a-z0-9][\w.:-]*(?:\/[\w.-]+)*(?::[\w.-]+)?(?:@sha256:[0-9a-f]{64})?$/i,
  }[runner]
  if (!shape.test(found)) return null
  if (runner === 'docker' && found.includes('@sha256:')) {
    const image = safeText(found.split('@')[0]!)
    return image === HIDDEN ? null : { name: image, pinned: true }
  }
  if (looksLikeToken(found)) return null
  const version = {
    npm: /.@([^@]+)$/.exec(found)?.[1],
    python: /(?:==|@)(.+)$/.exec(found)?.[1],
    docker: /:([^:/]+)$/.exec(found)?.[1],
  }[runner]
  const pinned = version !== undefined && (runner === 'docker' ? version !== 'latest' : /^v?\d+\.\d+\.\d+[\w.+-]*$|^\d+(\.\d+)+$/.test(version))
  return { name: own(clean(found)), pinned }
}

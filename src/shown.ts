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
/** The usual check starts at the start of a word, and an underscore doesn't end one. So it looks again after each. */
const clean = (text: string) => !looksSecret(text) && !TOKEN_INSIDE.test(text) && ![...text.matchAll(/_+(?=[a-z0-9])/gi)].some((m) => looksSecret(text.slice(m.index + m[0].length)))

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
/** Programs whose own words are safe to show, and only those. A branch, a message or a package never is. */
const SUBCOMMANDS: Record<string, Set<string>> = {
  git: new Set('add am apply bisect blame branch checkout cherry-pick clean clone commit diff fetch grep init log ls-files merge mv pull push rebase reflog remote reset restore revert rev-parse rm show stash status switch tag worktree'.split(' ')),
  cargo: new Set('add bench build check clean clippy doc fmt install publish run test update'.split(' ')),
  go: new Set('build clean doc fmt get install mod run test vet'.split(' ')),
  dotnet: new Set('add build clean format new pack publish restore run test'.split(' ')),
  pip: new Set('download freeze install list show uninstall'.split(' ')),
  docker: new Set('build compose images logs ps pull push rm rmi run start stop'.split(' ')),
  gh: new Set('api browse gist issue pr release repo run search workflow'.split(' ')),
}
const NPM = new Set('audit build ci dedupe exec init install i link list ls outdated pack prune publish rebuild remove run run-script start stop test t uninstall update version view why add dev lint'.split(' '))
for (const name of ['npm', 'pnpm', 'yarn', 'bun']) SUBCOMMANDS[name] = NPM
SUBCOMMANDS.pip3 = SUBCOMMANDS.pip!
/** Programs that only take files and folders. */
const FILES = new Set(`ls dir cd pwd mkdir rmdir rm mv cp cat head tail wc touch tree stat du
  get-childitem get-content get-item set-location get-location test-path new-item remove-item copy-item move-item resolve-path`.split(/\s+/))
/** Short options of those programs that take a value. */
const TAKES_VALUE: Record<string, RegExp> = { head: /[nc]$/, tail: /[ncs]$/, stat: /[cft]$/, touch: /[dtrA]$/, cp: /[tS]$/, mv: /[tS]$/, mkdir: /m$/, ls: /[IwT]$/, tree: /[LPIoHT]$/, du: /[dBtX]$/ }
/** Options in PowerShell that are followed by a file name, or by nothing. */
const FILE_OPTION = /^-(path|literalpath|destination|recurse|force|file|directory|name)$/i
/** These run a file. What comes after it is for that file, and could be anything. */
const RUNS_FILE = new Set(['node', 'python', 'python3', 'py', 'tsx', 'deno', 'ruby', 'php', 'perl', 'bash', 'sh', 'pwsh', 'powershell'])
/** The name of a file or folder, with no letters that mean something to a shell, and no site or account in front. */
const isFileName = (w: string) => /^[\w.,/\\~+*-]{1,120}$|^[a-z]:[\w.,/\\~+*-]{0,120}$/i.test(w) && clean(w)
const nameOf = (word: string | undefined) => (word ?? '').replace(/^.*[\\/](?=.)/, '').replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase()

/** The program and what it is given. Leaves out where output goes, and values that were set before the program. */
function take(part: string): { program: string; given: string[] } {
  const words = part.replace(/\d?&?>{1,2}&?\s*("[^"]*"|'[^']*'|[^\s"'<]+)/g, ' ').match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []
  let at = 0
  while (at < words.length && (/^[A-Za-z_]\w*=/.test(words[at]!) || words[at] === 'sudo')) at++
  return { program: nameOf(words[at]), given: words.slice(at + 1).map((w) => w.replace(/["']/g, '')) }
}

function shownPart(part: string, shell: Shell): string {
  const { program, given } = take(part)
  const known = knownIn(program)[0] as string | undefined
  const rest = (n: number) => (given.length > n ? ` ${MORE}` : '')
  if (SENDS.has(program)) {
    const sites = targets(program, given).map((t) => t.site).filter((s): s is Safe => s !== null)
    return [known ?? program, ...[...new Set(sites)].slice(0, 2), MORE].join(' ')
  }
  // A quote can hold a sentence, and anything could be escaped in it.
  const simple = !/["'`$%^]/.test(part)
  if (Object.hasOwn(SUBCOMMANDS, program)) {
    const [first, second] = given
    if (!first || !SUBCOMMANDS[program]!.has(first)) return `${program}${rest(0)}`
    // The name of a script in package.json.
    if (/^run(-script)?$/.test(first) && SUBCOMMANDS[program] === NPM && simple && second && /^[a-z][\w:-]{0,40}$/i.test(second) && clean(second)) return `${program} ${first} ${second}${rest(2)}`
    return `${program} ${first}${rest(1)}`
  }
  if (RUNS_FILE.has(program)) return simple && given[0] && /\.\w{1,4}$/.test(given[0]) && isFileName(given[0]) && !given[0].startsWith('-') ? `${program} ${given[0]}${rest(1)}` : `${program}${rest(0)}`
  if (!FILES.has(program)) return known ? `${known}${rest(0)}` : MORE
  const out: string[] = [known ?? program]
  for (const [i, w] of (simple ? given : []).slice(0, MOST_WORDS).entries()) {
    // Any other option could have a value after it, and that could be anything. PowerShell also takes the start of an option's name.
    const option = w.startsWith('-') && !/^-\d+$/.test(w)
    if (!isFileName(w) || (option && !FILE_OPTION.test(w) && (shell === 'PowerShell' || !/^-[a-z]{1,4}$/i.test(w)))) return [...out, MORE].join(' ')
    out.push(w)
    if (option && !FILE_OPTION.test(w) && TAKES_VALUE[program]?.test(w) && i + 1 < given.length) return [...out, MORE].join(' ')
  }
  if (out.length - 1 < given.length) out.push(MORE)
  return out.join(' ')
}

function shownCommand(text: string, shell: Shell): Safe {
  // A word can go on after a line break, and then its two halves would each look harmless.
  const parts = /[\\`^]\r?\n/.test(text) ? null : splitCommand(text, shell)
  if (!parts?.length) {
    const names = knownIn(text).join(', ')
    return own(names ? `(${names}, and more that is not shown)` : '(command not shown)')
  }
  const out: string[] = []
  for (const p of parts) {
    const one = shownPart(p.text, shell)
    if (out.at(-1) !== one) out.push(one)
    if (out.length > MOST_PARTS) break
  }
  const line = [...out.slice(0, MOST_PARTS), ...(out.length > MOST_PARTS && out[MOST_PARTS - 1] !== MORE ? [MORE] : [])].join('; ')
  // Each word is harmless on its own. This is for what they could spell together.
  return line === MORE || !clean(line) || TOKEN_INSIDE.test(line.replace(/[ ;…]/g, '')) ? own('(command not shown)') : own(Buffer.from(line).toString())
}

// --- What a command does, as far as its words show ---
const OPENS = new Set(['cat', 'bat', 'less', 'more', 'head', 'tail', 'type', 'gc', 'get-content', 'source', '.', 'base64', 'xxd', 'strings', 'openssl'])
/** These open what comes first, and write what comes last. */
const COPIES = new Set(['cp', 'copy', 'copy-item', 'scp', 'mv', 'rsync'])
const SENDS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'invoke-webrequest', 'invoke-restmethod', 'iwr', 'irm', 'nc', 'ncat', 'netcat', 'scp', 'sftp', 'ftp', 'ssh', 'rsync'])
const HERE = /^(localhost|.*\.localhost|127(\.\d+){3}|0\.0\.0\.0|\[?::1?\]?|host\.docker\.internal)$/i
const EXAMPLE = /\.(example|sample|template|dist|pub)$/i
/** Options of each sending program that take no value, so what follows one can be where it goes. */
const ALONE: Record<string, RegExp> = {
  curl: /^(-[sSfLkIvgiOJN#4-6]+|--(silent|show-error|fail|fail-with-body|fail-early|location|location-trusted|insecure|head|get|verbose|include|compressed|remote-name|remote-name-all|remote-header-name|no-buffer|globoff|ipv[46]|http[\d.]+|http2-prior-knowledge|tlsv1[\d.]*|ssl-reqd|basic|digest|ntlm|negotiate|anyauth|create-dirs|progress-bar|no-progress-meter|path-as-is|parallel|retry-all-errors|retry-connrefused|tcp-nodelay|url))$/,
  wget: /^(-(q|v|c|r|N|nv|nc|np|S|4|6)|--(quiet|verbose|no-verbose|continue|recursive|spider|no-check-certificate))$/,
}
/** Options whose value can be an address that is not where it goes. */
const OTHER_ADDRESS = /^(-[xeoOHAdFTubcKU]|--(proxy|preproxy|referer|referrer|output|output-document|header|user-agent|data[\w-]*|form|cookie[\w-]*|config|cacert|cert|key|user|post-data|body-data))$/
/** The same in PowerShell, where capital letters don't matter. */
const OTHER_POWERSHELL = /^-(proxy|headers|body|outfile|infile|referer|useragent|contenttype|method|form)$/i
/** Short options of curl that take a value. */
const CURL_VALUE = /[xeoHAdFTubcKUXmwCEPQrtyYzD]/
/** Does the next word belong to this option? In curl short ones can be written together, and a value can follow at once, as in -XPOST. */
function takesNext(program: string, option: string): boolean {
  if (!option.startsWith('-')) return false
  if (option.startsWith('--')) return (program === 'curl' || program === 'wget') && !option.includes('=') && !ALONE[program]!.test(option)
  if (program !== 'curl') return false
  const first = [...option.slice(1)].findIndex((c) => CURL_VALUE.test(c))
  return first !== -1 && first === option.length - 2
}
const SSH_VALUE: Record<string, RegExp> = { ssh: /^-[bBcDEeFIiJLlmOopQRSWw]$/, sftp: /^-[BbcDFiJloPRSsX]$/, nc: /^-[iIopqsTwXxVm]$/ }

export const isSecret = (file: string) => isSecretFile(file) && !EXAMPLE.test(file)

/** Where a sending program goes. The site is null when it can't be shown. */
function targets(program: string, given: string[]): { site: Safe | null; here: boolean }[] {
  const site = (host: string) => ({ site: /^[\w.-]{1,253}$/.test(host) ? plain(host) : null, here: HERE.test(host.replace(/\.$/, '')) })
  if (/^(ssh|sftp|ftp|nc|ncat|netcat)$/.test(program)) {
    const first = given.find((g, i) => !g.startsWith('-') && !(SSH_VALUE[program] ?? SSH_VALUE.nc!).test(given[i - 1] ?? ''))
    return first === undefined ? [] : [site(first.replace(/^.*@/, '').replace(/^([^:]*):[^:]*$/, '$1'))]
  }
  if (/^(scp|rsync)$/.test(program)) return given.flatMap((g) => /^(?:[^@/\\\s]*@)?([^:/\\\s]{2,}):/.exec(g)?.[1] ?? []).map(site)
  const out: ReturnType<typeof site>[] = []
  for (const [i, g] of given.entries()) {
    const before = given[i - 1] ?? ''
    const address = /^(?:--url=)?(?:https?|ftps?|sftp|wss?):\/\/(?:[^@/?#\s]*@)?(\[[\d:a-f]+\]|[^:/?#\s]+)/i.exec(g)?.[1]
    if (address) {
      // -O means something else in curl, where it takes no value.
      const value = program === 'curl' ? takesNext(program, before) : OTHER_ADDRESS.test(before) || OTHER_POWERSHELL.test(before) || takesNext(program, before)
      if (!value) out.push(site(address))
      continue
    }
    const host = /^((?:[\w-]+\.)+[a-z]{2,}|localhost|\d+(?:\.\d+){3})(?::\d+)?(?:[/?#].*)?$/i.exec(g)?.[1]
    if (host && (!before.startsWith('-') || ALONE[program]?.test(before))) out.push(site(host))
  }
  return out
}

/** What a command opens and sends. `doubt` means its answer doesn't prove that each part ran and worked. */
function doing(text: string, shell: Shell): { opened: boolean; sent: boolean; both: boolean; doubt: boolean } {
  const split = splitCommand(text, shell)
  // Too complicated to split, so this only has a rough look at the start.
  const parts = split?.map((p) => p.text) ?? text.slice(0, 4000).split(/&&|\|\||[;|&\n(){}]/)
  // Only a line joined by nothing but && fails when any part of it does. In the background nobody knows.
  const joins = text.replace(/"[^"]*"|'[^']*'/g, '').replace(/\d?>&\d?|&>/g, '').replace(/&&/g, '')
  let [opened, sent, both] = [false, false, false]
  for (const part of parts) {
    const { program, given } = take(part)
    const names = given.filter((g) => !g.startsWith('-'))
    const opens = (OPENS.has(program) ? names : COPIES.has(program) ? names.slice(0, -1) : []).some(isSecret)
    const sends = SENDS.has(program) && targets(program, given).some((t) => !t.here)
    opened ||= opens
    sent ||= sends
    // Only what comes after opening it can carry it.
    both ||= sends && opened
  }
  return { opened, sent, both, doubt: (opened || sent) && (!split || joins.includes('&') || (parts.length > 1 && (shell === 'PowerShell' || /[;|\n]/.test(joins.trim())))) }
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

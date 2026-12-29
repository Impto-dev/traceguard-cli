// How Antigravity CLI permission rules match, following antigravity.google/docs/permissions.
import * as path from 'node:path'
import { isWindows, normal, type ScanContext } from '../context.ts'
import type { List, Rule, RuleAction } from './antigravity-load.ts'
import { pathGlob } from './claude-rules.ts'

export type RuleSet = Record<List, Rule[]>
/** "maybe" means the docs don't settle it. */
export type Match = 'yes' | 'maybe' | 'no'

export const only = (set: RuleSet, list: List, ...actions: RuleAction[]) => set[list].filter((r) => actions.includes(r.action) && !r.hidden)

// --- Files ---
/** One spelling for a path. On Windows, Antigravity drops the drive letter. */
function pathKey(ctx: ScanContext, p: string): string {
  const slashes = p.replaceAll('\\', '/')
  const full = /^(\/|[a-z]:)/i.test(slashes) ? slashes : `${ctx.project.replaceAll('\\', '/')}/${slashes}`
  const key = normal(ctx, path.posix.normalize(full))
  return isWindows(ctx) ? key.replace(/^[a-z]:/, '') || '/' : key
}
const expand = (ctx: ScanContext, spec: string) => spec.replace(/^~(?=$|[\\/])/, () => ctx.home)
const under = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith('/') ? parent : `${parent}/`)

export const inFolder = (ctx: ScanContext, target: string, folder: string) => under(pathKey(ctx, target), pathKey(ctx, folder))

/** The path a rule names. */
export const ruleTarget = (ctx: ScanContext, spec: string) => pathKey(ctx, expand(ctx, spec).replace(/\*+/g, 'traceguard-sample'))

/** The docs only describe whole paths and "*". "~" and patterns such as "src/*" are not covered. */
export function matchPath(ctx: ScanContext, rule: Rule, target: string): Match {
  if (rule.spec === '*') return 'yes'
  const spec = expand(ctx, rule.spec)
  const key = pathKey(ctx, target)
  if (spec.includes('*')) return new RegExp(`^${pathGlob(pathKey(ctx, spec))}(?:/.*)?$`).test(key) ? 'maybe' : 'no'
  return !under(key, pathKey(ctx, spec)) ? 'no' : spec === rule.spec ? 'yes' : 'maybe'
}

/** "~/folder" and "/folder/*" matched nothing in the real tool (1.6.4 on Windows). Other patterns weren't tried. */
export const doesNothing = (rule: Rule) => rule.spec !== '*' && /^(~[^*]*|[^*]+[\\/]\*)$/.test(rule.spec)

// --- Commands ---
const SHELLS = 'bash|sh|zsh|dash|fish|cmd|powershell|pwsh|python3?|node|perl|ruby|eval|sudo|xargs'
const SENDERS = 'curl|wget|http|https|xh|nc|ncat|netcat|Invoke-WebRequest|Invoke-RestMethod|iwr|irm'
/** A pattern for the program followed by anything. */
const openPattern = (programs: string) => new RegExp(`^regex:\\^?(${programs})(\\.exe)?(\\s?\\.[*+]|\\(\\s?\\.[*+]\\)\\??)\\$?$`, 'i')
const SHELL_PATTERN = openPattern(SHELLS)
const SENDER_PATTERN = openPattern(SENDERS)
const SHELL_PREFIX = new RegExp(`^(${SHELLS})( -(c|lc|e))?$`, 'i')
const SENDER_PREFIX = new RegExp(`^(${SENDERS})( -{1,2}\\S+)*$`, 'i')
const ANYTHING = /^regex:\^?\(?\.[*+]\)?\$?$/

export const isEveryCommand = (rule: Rule) => rule.spec === '*' || ANYTHING.test(rule.spec)
/** Rules match by the first words, but in Windows shells only the whole line counts. */
export const isLauncher = (ctx: ScanContext, rule: Rule) => SHELL_PATTERN.test(rule.spec) || (!isWindows(ctx) && SHELL_PREFIX.test(rule.spec))
export const isSender = (ctx: ScanContext, rule: Rule) => SENDER_PATTERN.test(rule.spec) || (!isWindows(ctx) && SENDER_PREFIX.test(rule.spec))

/** The plain text a pattern starts with. Patterns are never run, because a bad one could hang the scan. */
function start(spec: string): string {
  if (!spec.startsWith('regex:')) return spec
  const body = spec.slice(6).replace(/^\^/, '')
  if (body.replace(/\([^()]*\)/g, '').includes('|')) return ''
  const plain = /^[\w\s/-]*/.exec(body)![0]
  return /^[?*{]/.test(body.slice(plain.length)) ? plain.slice(0, -1) : plain
}

/** Does a rule cover the command that another rule names? */
export function matchCommand(ctx: ScanContext, rule: Rule, command: string): Match {
  if (isEveryCommand(rule) || rule.spec === command) return 'yes'
  if (rule.spec.startsWith('regex:') || command.startsWith('regex:')) {
    const [a, b] = [start(rule.spec), start(command)]
    return a.startsWith(b) || b.startsWith(a) ? 'maybe' : 'no'
  }
  if (isWindows(ctx)) return 'no'
  const words = (text: string) => text.trim().split(/\s+/)
  return words(rule.spec).every((w, i) => words(command)[i] === w) ? 'yes' : 'no'
}

// --- Websites and MCP tools ---
/** A rule for a site covers the sites under it too. */
export const matchSite = (rule: Rule, site: string): Match => {
  const own = rule.spec.toLowerCase()
  return own === '*' || own === site || site.endsWith(`.${own}`) ? 'yes' : 'no'
}

/** Leave out the tool to ask about the whole server. */
export const matchTool = (rule: Rule, server: string, tool?: string): Match =>
  rule.spec === '*' || rule.spec === `${server}/*` || (tool !== undefined && rule.spec === `${server}/${tool}`) ? 'yes' : 'no'

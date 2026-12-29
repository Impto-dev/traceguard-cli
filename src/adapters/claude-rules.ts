// How Claude Code permission rules match, following code.claude.com/docs/en/permissions.
import * as path from 'node:path'
import { isWindows, normal, type ScanContext } from '../context.ts'
import type { Source } from '../model.ts'
import type { SafeRule } from '../safe.ts'

export type List = 'allow' | 'ask' | 'deny'

export interface RuleEntry extends SafeRule {
  source: Source
  /** The folder that a rule starting with a single slash is measured from. */
  anchor: string
}

export type RuleSet = Record<List, RuleEntry[]>

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const glob = (pattern: string) => new RegExp(`^${pattern.split('*').map(escape).join('.*')}$`)

/** The same test without a regular expression, which could take very long on a long command. */
function stars(pattern: string, text: string): boolean {
  const [first, ...rest] = pattern.split('*') as [string, ...string[]]
  const last = rest.pop()
  if (last === undefined) return text === first
  if (!text.startsWith(first)) return false
  let at = first.length
  for (const piece of rest) {
    const found = text.indexOf(piece, at)
    if (found === -1) return false
    at = found + piece.length
  }
  return text.length - last.length >= at && text.endsWith(last)
}

/** A path pattern as a regular expression: * stays in one folder, ** crosses them. */
export function pathGlob(text: string): string {
  let body = ''
  for (let i = 0; i < text.length; ) {
    if (text.startsWith('**/', i)) (body += '(?:.*/)?'), (i += 3)
    else if (text.startsWith('**', i)) (body += '.*'), (i += 2)
    else if (text[i] === '*') (body += '[^/]*'), i++
    else if (text[i] === '?') (body += '[^/]'), i++
    else body += escape(text[i++]!)
  }
  return body
}

/** Claude Code compares paths in POSIX form, so C:\x becomes /c/x. */
function posix(ctx: ScanContext, p: string): string {
  return normal(ctx, p).replace(/^([a-z]):(?=\/|$)/i, '/$1')
}

/** Turns a gitignore-style path rule into a test for absolute paths. */
function pathMatcher(ctx: ScanContext, spec: string, anchor: string, list: List): (target: string) => boolean {
  let text = spec.replaceAll('\\', '/')
  if (isWindows(ctx)) text = text.toLowerCase().replace(/^([a-z]):\//, '//$1/')
  let base: string
  let anyDepth = false
  if (text.startsWith('//')) [base, text] = ['', text.slice(2)]
  else if (text.startsWith('~/')) [base, text] = [posix(ctx, ctx.home), text.slice(2)]
  else if (text.startsWith('/')) [base, text] = [posix(ctx, anchor), text.slice(1)]
  else {
    base = posix(ctx, ctx.project)
    text = text.replace(/^(\.\/)+/, '')
    // A bare name matches at any depth. So does "folder/**", but only in ask and deny rules.
    anyDepth = !text.replace(/\/$/, '').includes('/') || (list !== 'allow' && /^[^/*]+\/\*\*$/.test(text))
  }
  text = text.replace(/\/$/, '')
  if (text === '' || text === '.') return (target) => posix(ctx, target).startsWith(`${base}/`)
  const regex = new RegExp(`^${escape(base)}/${anyDepth ? '(?:.*/)?' : ''}${pathGlob(text)}(?:/.*)?$`)
  return (target) => regex.test(posix(ctx, target))
}

/** Does this rule name the tool? Ask and deny rules may use wildcards in the name. */
const names = (entry: RuleEntry, tool: string, list: List) => entry.tool === tool || (list !== 'allow' && entry.tool.includes('*') && glob(entry.tool).test(tool))

/** Rules that cover every use of a tool. */
export function wholeTool(set: RuleSet, list: List, tool: string): RuleEntry[] {
  return set[list].filter((e) => names(e, tool, list) && (e.spec === null || e.spec === '*' || e.spec === ':*'))
}

/** Rules for a file tool that cover one absolute path. */
export function fileRules(ctx: ScanContext, set: RuleSet, list: List, tools: readonly string[], target: string, inWorkingFolder: boolean): RuleEntry[] {
  const hits: RuleEntry[] = []
  for (const entry of set[list]) {
    const tool = tools.find((t) => names(entry, t, list))
    if (!tool || entry.hidden) continue
    if (entry.spec === null) hits.push(entry)
    // Allowing Edit(*) covers the working folders only. The bare name covers everything.
    else if (entry.spec === '*' && list === 'allow') {
      if (inWorkingFolder) hits.push(entry)
    } else if (tool !== 'Read' && tool !== 'Edit') {
      // Path rules only work for Read and Edit. See ignoredPathRule.
    } else if (entry.spec.startsWith('!') && list !== 'allow') {
      // "!" takes paths back out of earlier relative rules in the same file.
      if (!pathMatcher(ctx, entry.spec.slice(1), entry.anchor, 'allow')(target)) continue
      for (let i = hits.length - 1; i >= 0; i--) {
        if (hits[i]!.source.file === entry.source.file && hits[i]!.spec !== null && !/^(~?\/)/.test(hits[i]!.spec!)) hits.splice(i, 1)
      }
    } else if (pathMatcher(ctx, entry.spec, entry.anchor, list)(target)) hits.push(entry)
  }
  return hits
}

/** A made-up path that a path rule would cover, used to work out what decides it. */
export function samplePath(ctx: ScanContext, spec: string, anchor: string): string {
  let text = spec.replaceAll('\\', '/').replace(/^!/, '')
  let base = ctx.project
  if (text.startsWith('//')) {
    text = text.slice(1)
    base = isWindows(ctx) && /^\/[a-z](\/|$)/i.test(text) ? `${text[1]}:/` : '/'
    if (base !== '/') text = text.slice(2)
  } else if (text.startsWith('~/')) [base, text] = [ctx.home, text.slice(2)]
  else if (text.startsWith('/')) [base, text] = [anchor, text.slice(1)]
  else if (isWindows(ctx) && /^[a-z]:\//i.test(text)) [base, text] = [text.slice(0, 3), text.slice(3)]
  const filled = text.replace(/\*\*?/g, 'traceguard-sample').replace(/^\/+/, '')
  return path.resolve(base, filled === '' ? 'traceguard-sample' : filled)
}

export const isIgnoredPathRule = (entry: RuleEntry) =>
  ['Write', 'NotebookEdit', 'MultiEdit', 'Glob', 'Grep'].includes(entry.tool) && entry.spec !== null && entry.spec !== '*'

/** "git push:*" and "git push *" mean the same. */
export const commandText = (spec: string) => spec.replace(/:\*$/, ' *')

export const LAUNCHERS = /^(bash|sh|zsh|dash|fish|cmd|powershell|pwsh|python3?|node|perl|ruby|eval|env|sudo|xargs)( -{1,2}\w+| \/c)? ?\*$/i

/** Allow rules that let any command run, including through a shell or an interpreter. */
export function anyCommandRules(set: RuleSet, tool: string): RuleEntry[] {
  return set.allow.filter((e) => e.tool === tool && !e.hidden && (e.spec === null || /^:?\*+$/.test(e.spec) || LAUNCHERS.test(commandText(e.spec))))
}

/** Ask and deny rules whose pattern covers everything another pattern does. */
export function commandRules(set: RuleSet, list: List, tool: string, text: string): RuleEntry[] {
  return set[list].filter((e) => {
    if (!names(e, tool, list) || e.hidden) return false
    if (e.spec === null) return list !== 'allow'
    const own = commandText(e.spec)
    if (own === text) return true
    if (list === 'allow') return false
    // A trailing " *" also matches the command with nothing after it.
    return glob(own).test(text) || (own.endsWith(' *') && !own.slice(0, -2).includes('*') && own.slice(0, -2) === text)
  })
}

/** Does this command rule cover one real command? */
export function coversCommand(spec: string, command: string): boolean {
  const own = commandText(spec)
  return stars(own, command) || (own.endsWith(' *') && !own.slice(0, -2).includes('*') && own.slice(0, -2) === command)
}

export function domainRules(set: RuleSet, list: List, domain: string): RuleEntry[] {
  return set[list].filter((e) => {
    if (!names(e, 'WebFetch', list)) return false
    if (e.spec === null) return list !== 'allow'
    const own = /^domain:(.+)$/.exec(e.spec)?.[1]?.toLowerCase()
    return own !== undefined && (own === domain || (list !== 'allow' && (own === '*' || (own.startsWith('*.') && domain.endsWith(own.slice(1))))))
  })
}

export const anySiteRules = (set: RuleSet, list: List) =>
  set[list].filter((e) => names(e, 'WebFetch', list) && (e.spec === null || e.spec === '*' || e.spec === 'domain:*'))

/** Rules for an MCP server as a whole, or for one of its tools. */
export function mcpRules(set: RuleSet, list: List, server: string, tool?: string): RuleEntry[] {
  const whole = [`mcp__${server}`, `mcp__${server}__*`]
  return set[list].filter((e) => {
    if (e.spec !== null) return false
    if (whole.includes(e.tool)) return true
    if (tool !== undefined && e.tool === `mcp__${server}__${tool}`) return true
    return list !== 'allow' && e.tool.includes('*') && glob(e.tool).test(`mcp__${server}__${tool ?? 'traceguard-sample'}`)
  })
}

// Reads prefix_rule(...) calls from Codex .rules files. The files are Starlark, a
// small Python-like language. TraceGuard never runs them, so anything cleverer than
// plain calls is reported as not understood.
import { MOST_TEXT, splitCommand, type Shell } from '../commands.ts'
import type { Source } from '../model.ts'
import { HIDDEN, looksSecret, own, safeText, type Safe } from '../safe.ts'
import type { Use } from '../sessions.ts'

export interface PrefixRule {
  /** Each step is a list of words that match there. Null when hidden. */
  pattern: string[][] | null
  text: Safe
  decision: 'allow' | 'prompt' | 'forbidden'
  /** Capital letters don't matter to it. */
  canonical: boolean
  source: Source
}

type Token = { kind: 'text' | 'name' | 'mark'; value: string; line: number }
type Value = { line: number; text?: string; list?: Value[] }

function tokens(text: string): Token[] {
  const out: Token[] = []
  let line = 1
  for (let i = 0; i < text.length; ) {
    const c = text[i]!
    if (c === '\n') line++, i++
    else if (/\s/.test(c)) i++
    else if (c === '#') while (i < text.length && text[i] !== '\n') i++
    else if (c === '"' || c === "'" || (c === 'r' && /["']/.test(text[i + 1] ?? ''))) {
      const raw = c === 'r'
      if (raw) i++
      const quote = text.startsWith(text[i]!.repeat(3), i) ? text[i]!.repeat(3) : text[i]!
      const start = line
      let value = ''
      for (i += quote.length; i < text.length && !text.startsWith(quote, i); i++) {
        if (text[i] === '\n') line++
        if (text[i] === '\\' && !raw) {
          i++
          value += { n: '\n', t: '\t', '\n': '' }[text[i]!] ?? text[i] ?? ''
        } else value += text[i]
      }
      i += quote.length
      out.push({ kind: 'text', value, line: start })
    } else if (/[A-Za-z_]/.test(c)) {
      const start = i
      while (i < text.length && /\w/.test(text[i]!)) i++
      out.push({ kind: 'name', value: text.slice(start, i), line })
    } else out.push({ kind: 'mark', value: c, line }), i++
  }
  return out
}

/** Returns the rules it understood, and the lines it didn't. */
export function parseRules(text: string, source: (line: number, says: Safe) => Source): { rules: PrefixRule[]; unclear: number[] } {
  const all = tokens(text)
  const rules: PrefixRule[] = []
  const unclear: number[] = []
  let i = 0
  const is = (value: string) => all[i]?.kind === 'mark' && all[i]!.value === value
  const value = (): Value | null => {
    const t = all[i]
    if (!t) return null
    if (t.kind === 'text') return i++, { line: t.line, text: t.value }
    if (t.kind === 'name' && /^(True|False|None)$/.test(t.value)) return i++, { line: t.line }
    if (!is('[')) return null
    i++
    const list: Value[] = []
    while (!is(']')) {
      const item = value()
      if (!item) return null
      list.push(item)
      if (is(',')) i++
      else if (!is(']')) return null
    }
    i++
    return { line: t.line, list }
  }
  const call = (): Map<string, Value> | null => {
    if (all[i]?.value !== 'prefix_rule' || all[i + 1]?.value !== '(') return null
    i += 2
    const fields = new Map<string, Value>()
    while (!is(')')) {
      const name = all[i++]
      if (name?.kind !== 'name' || !is('=')) return null
      i++
      const v = value()
      if (!v) return null
      fields.set(name.value, v)
      if (is(',')) i++
      else if (!is(')')) return null
    }
    i++
    return fields
  }

  while (i < all.length) {
    const { line } = all[i]!
    const fields = call()
    const steps = fields?.get('pattern')?.list?.map((s) => (s.text !== undefined ? [s.text] : s.list?.every((x) => x.text !== undefined) ? s.list.map((x) => x.text!) : null))
    const decision = fields?.has('decision') ? fields.get('decision')!.text : 'allow'
    if (!steps?.length || steps.includes(null) || !['allow', 'prompt', 'forbidden'].includes(decision ?? '')) {
      unclear.push(line)
      // Skip to the next call that starts a line.
      if (!fields) while (++i < all.length && !(all[i]!.value === 'prefix_rule' && all[i]!.line !== all[i - 1]!.line));
      continue
    }
    rules.push(makeRule(steps as string[][], decision as PrefixRule['decision'], (says) => source(line, says), fields!.has('canonical_matching')))
  }
  return { rules, unclear }
}

export function makeRule(steps: string[][], decision: PrefixRule['decision'], source: (says: Safe) => Source, canonical = false): PrefixRule {
  const joined = steps.map((s) => (s.length === 1 ? s[0]! : `(${s.join('|')})`)).join(' ')
  const hidden = looksSecret(joined) || steps.some((s) => s.some(looksSecret))
  const text = hidden ? own('(hidden command)') : safeText(joined)
  return { pattern: hidden || text === HIDDEN ? null : steps, text, decision, canonical, source: source(own(`prefix_rule for ${text} = "${decision}"`)) }
}

/** Does this rule cover every command that the other pattern covers? */
export const covers = (rule: PrefixRule, pattern: string[][]) =>
  rule.pattern !== null && rule.pattern.length <= pattern.length && rule.pattern.every((step, i) => pattern[i]!.every((word) => step.includes(word)))

/** The words of a command, without their quotes. Null for a word that is only known when it runs. */
export function wordsOf(command: string, shell: Shell): (string | null)[] {
  const out: (string | null)[] = []
  let word: string | null = ''
  let started = false
  let quote = ''
  const end = () => {
    if (started) out.push(word)
    word = ''
    started = false
  }
  for (const c of command) {
    if (quote ? c === quote : c === '"' || c === "'") {
      quote = quote ? '' : c
      started = true
    } else if (!quote && /\s/.test(c)) end()
    else {
      started = true
      if (quote !== "'" && (c === '$' || c === '`' || (c === '\\' && shell === 'Bash'))) word = null
      else if (word !== null) word += c
    }
  }
  end()
  return out
}

/** Codex has more ways to compare letters outside this range than are worth copying, so those are never certain. */
export const isAscii = (s: string) => !/[^\0-\x7f]/.test(s)

/** Does a list of words start with the rule's words? */
export function startsWith(rule: PrefixRule, words: (string | null)[]): boolean {
  const same = (a: string, b: string) => a === b || (rule.canonical && a.toLowerCase() === b.toLowerCase())
  return rule.pattern !== null && rule.pattern.every((step, i) => {
    const word = words[i]
    return typeof word === 'string' && step.some((s) => same(s, word))
  })
}

/** Did this use run under the rule? "maybe" whenever its words are there but it isn't certain how they were used. */
export function ranUnderRule(rule: PrefixRule, use: Use & { kind: 'command' }): boolean | 'maybe' {
  // Every rule looks at every command, so a huge one isn't looked at.
  if ((use.argv ?? []).reduce((n, a) => n + a.length, use.text?.length ?? 0) > 2 * MOST_TEXT) return 'maybe'
  // For a line that is too complicated, Codex compares the shell and its options instead.
  if (use.argv && startsWith(rule, use.argv)) return true
  if (use.text === null || !rule.pattern) return 'maybe'
  if (splitCommand(use.text, use.tool)?.some((p) => p.sure && startsWith(rule, wordsOf(p.text, use.tool)))) return true
  if (rule.canonical && !isAscii([use.text, ...rule.pattern.flat()].join(''))) return 'maybe'
  const bare = (s: string) => s.toLowerCase().replace(/["'\\`^]/g, '').replace(/\.(exe|cmd|bat|ps1)$/, '')
  const line = bare([...(use.argv ?? []), use.text].join(' '))
  const there = rule.pattern.map((step) => step.some((s) => line.includes(bare(s.replace(/^.*[\\/](?=.)/, '')))))
  // Part of it is only known when it runs.
  if (/[$`%]/.test(use.text)) return (there.includes(true) || /(^|[;|&(\s])[$&]/.test(use.text)) && 'maybe'
  return there.every(Boolean) && 'maybe'
}

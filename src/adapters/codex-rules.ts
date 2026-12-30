// Reads prefix_rule(...) calls from Codex .rules files. The files are Starlark, a
// small Python-like language. TraceGuard never runs them, so anything cleverer than
// plain calls is reported as not understood.
import type { Source } from '../model.ts'
import { HIDDEN, looksSecret, own, safeText, type Safe } from '../safe.ts'

export interface PrefixRule {
  /** Each step is a list of words that match there. Null when hidden. */
  pattern: string[][] | null
  text: Safe
  decision: 'allow' | 'prompt' | 'forbidden'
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
    rules.push(makeRule(steps as string[][], decision as PrefixRule['decision'], (says) => source(line, says)))
  }
  return { rules, unclear }
}

export function makeRule(steps: string[][], decision: PrefixRule['decision'], source: (says: Safe) => Source): PrefixRule {
  const joined = steps.map((s) => (s.length === 1 ? s[0]! : `(${s.join('|')})`)).join(' ')
  const hidden = looksSecret(joined) || steps.some((s) => s.some(looksSecret))
  const text = hidden ? own('(hidden command)') : safeText(joined)
  return { pattern: hidden || text === HIDDEN ? null : steps, text, decision, source: source(own(`prefix_rule for ${text} = "${decision}"`)) }
}

/** Does this rule cover every command that the other pattern covers? */
export const covers = (rule: PrefixRule, pattern: string[][]) =>
  rule.pattern !== null && rule.pattern.length <= pattern.length && rule.pattern.every((step, i) => pattern[i]!.every((word) => step.includes(word)))

/** Does this command start with the rule's words? A quote or a variable in one of them needs more care, so that is a no. */
export function startsWith(pattern: string[][], command: string): boolean {
  const words = command.split(/\s+/)
  return pattern.every((step, i) => words[i] !== undefined && !/["'\\`$]/.test(words[i]!) && step.includes(words[i]!))
}

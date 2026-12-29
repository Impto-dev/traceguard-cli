// Works out which programs a command line starts. When it isn't sure, it says so.
import { looksSecret, own, type Safe } from './safe.ts'

/** These can start anything else, so allowing them allows every command. */
const STARTS_ANYTHING = /^(bash|sh|zsh|dash|fish|cmd|powershell|pwsh|python[\d.]*|node|deno|bun|perl|ruby|php|eval|exec|source|env|sudo|doas|xargs|find|nohup|time|timeout|watch|ssh|awk|make|invoke-expression|iex|start-process)$/i
const WORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'function', 'select', 'foreach', 'try', 'catch', 'switch', 'param'])

/** The separate commands in one line, or null when it is too complicated to split. */
export function splitCommand(line: string): string[] | null {
  const parts: string[] = []
  let part = ''
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quote !== "'" && (c === '`' || (c === '$' && line[i + 1] === '('))) return null
    if (quote) {
      if (c === '\\' && quote === '"') part += c + (line[++i] ?? '')
      else {
        if (c === quote) quote = ''
        part += c
      }
    } else if (c === '"' || c === "'") (quote = c), (part += c)
    else if (c === '(' || c === ')' || c === '{' || c === '}' || (c === '<' && (line[i + 1] === '<' || line[i + 1] === '('))) return null
    else if (c === '&' && (line[i - 1] === '>' || line[i + 1] === '>')) part += c
    else if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '\r') parts.push(part), (part = '')
    else part += c
  }
  if (quote) return null
  return [...parts, part].map((p) => p.trim()).filter((p) => p !== '')
}

/** Names of the programs a line starts. Null when that isn't certain, or when one of them can start anything. */
export function programsIn(line: string): Safe[] | null {
  const names: Safe[] = []
  for (const part of splitCommand(line) ?? ['']) {
    const name = part.split(/\s/)[0]!
    if (!/^[A-Za-z][A-Za-z0-9.+-]{0,29}$/.test(name) || WORDS.has(name.toLowerCase()) || STARTS_ANYTHING.test(name.replace(/\.(exe|cmd|bat)$/i, '')) || looksSecret(name)) return null
    names.push(own(name))
  }
  return names.length ? names : null
}

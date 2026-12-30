// Works out which programs a command line starts. When it isn't sure, it says so.
import { own, type Safe } from './safe.ts'

export type Shell = 'Bash' | 'PowerShell'

/** These can start anything else, so allowing them allows every command. */
const STARTS_ANYTHING = /^(bash|sh|zsh|dash|fish|cmd|powershell|pwsh|python[\d.]*|node|deno|bun|perl|ruby|php|eval|exec|source|env|sudo|doas|xargs|find|nohup|time|timeout|watch|ssh|awk|make|command|builtin|nice|npx|bunx|uvx|invoke-expression|iex|invoke-command|icm|start-process|saps)$/i
/** Words that decide whether the rest of the line runs. */
const DECIDES = new Set(['if', 'then', 'else', 'elif', 'elseif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'function', 'select', 'foreach', 'try', 'catch', 'finally', 'switch', 'param', 'exit', 'return', 'break', 'continue', 'exec', 'set', 'shopt', 'trap', 'alias', 'throw', '!', '[[', 'coproc'])
/** Longer lines are not worth the time, and nobody can check them. */
export const MOST_TEXT = 10_000

/** The only program names that are ever shown. Any other word in a session could be private. */
const KNOWN = `
  apt apt-get aws az basename biome black brew bundle cargo cat cd chmod choco cmake composer cp curl cut date diff dirname dotnet du echo
  eslint file firebase flake8 flutter fly gcloud gem gh git go gofmt gradle grep gunzip gzip head helm heroku java javac jest jq just
  kubectl ls mkdir mv mvn mypy mysql netlify next npm nuget pg_dump ping pip pip3 pipx playwright pnpm poetry prettier printf prisma psql
  pwd pytest rg rm rmdir rsync ruff rustc rustup scp sed sleep sort sqlite3 stat supabase swift tail tar tee terraform touch tr tree tsc
  tsx turbo uniq unzip uv vercel vite vitest wc webpack wget which winget wrangler xcodebuild yarn zip
  Add-Content Compare-Object Copy-Item ForEach-Object Format-List Format-Table Get-ChildItem Get-Command Get-Content Get-Date Get-Item
  Get-ItemProperty Get-Location Get-Process Group-Object Invoke-RestMethod Invoke-WebRequest Join-Path Measure-Object Move-Item New-Item
  Out-File Out-Null Out-String Remove-Item Rename-Item Resolve-Path Select-Object Select-String Set-Content Set-Location Sort-Object
  Split-Path Start-Sleep Stop-Process Test-Path Where-Object Write-Host Write-Output`.trim().split(/\s+/)
const known = new Map(KNOWN.map((name) => [name.toLowerCase(), name]))

export interface Part {
  text: string
  /** False when an earlier part could have stopped this one from running. */
  sure: boolean
}

/** The separate commands in one line, or null when it is too complicated to split. */
export function splitCommand(line: string, shell: Shell = 'Bash'): Part[] | null {
  if (line.length > MOST_TEXT) return null
  const bash = shell === 'Bash'
  const parts: { text: string; after: string }[] = []
  let part = ''
  let after = ''
  let quote = ''
  let background = false
  const end = (by: string) => {
    if (by === '&') background = true
    if (part.trim() !== '') parts.push({ text: part.trim(), after })
    // A line may break after && or |, and what comes next still depends on them.
    else if (after !== '' && by === ';') return
    part = ''
    after = by
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    const next = line[i + 1]
    if (quote !== "'" && (c === '`' || (c === '$' && next === '('))) return null
    if (quote) {
      if (bash && c === '\\' && quote === '"') part += c + (line[++i] ?? '')
      else {
        if (c === quote) quote = ''
        part += c
      }
    } else if (c === '"' || c === "'") {
      // $'...' has its own rules for what ends it.
      if (line[i - 1] === '$') return null
      quote = c
      part += c
    } else if (bash && c === '\\') {
      if (next !== '\n') return null
      part += ' '
      i++
    } else if (c === '#' && (i === 0 || /[\s;|&<]/.test(line[i - 1]!))) return null
    else if (c === '(' || c === ')' || c === '{' || c === '}' || (c === '<' && next === '<')) return null
    else if (c === '&' && (line[i - 1] === '>' || next === '>')) part += c
    else if ((c === '&' || c === '|') && next === c) end(c + c), i++
    else if (c === '|') {
      end('|')
      if (next === '&') i++
    } else if (c === '&') end('&')
    // Bash doesn't end a command at a lone carriage return.
    else if (bash && c === '\r' && next !== '\n') return null
    else if (c === ';' || c === '\n' || c === '\r') end(';')
    else part += c
  }
  if (quote) return null
  end(';')
  const last = parts.findLastIndex((p) => p.after !== '&&' && p.after !== '|')
  const decided = parts.some((p) => DECIDES.has(firstWord(p.text).toLowerCase()))
  let skipped = false
  return parts.map((p, i) => {
    // The line as a whole worked, so everything joined by && up to its end ran too. In the background nobody knows.
    const toTheEnd = bash && !background && i > last
    if (p.after === '||') skipped = true
    else if (p.after === '&&') skipped ||= !toTheEnd
    else if (p.after !== '|') skipped = false
    return { text: p.text, sure: !decided && !skipped }
  })
}

const firstWord = (text: string) => text.split(/\s/, 1)[0]!

export interface Programs {
  sure: Safe[]
  /** Named, but something earlier in the line could have stopped them. */
  maybe: Safe[]
}

/** The programs a line starts. Null when that isn't certain, or when one of them isn't a well-known name. */
export function programsIn(line: string, shell: Shell = 'Bash'): Programs | null {
  const out: Programs = { sure: [], maybe: [] }
  const parts = splitCommand(line, shell)
  if (!parts?.length) return null
  for (const part of parts) {
    const word = firstWord(part.text)
    // The name comes from the list above, never from the session.
    const name = known.get(shell === 'Bash' ? word : word.toLowerCase())
    if (name === undefined) return null
    out[part.sure ? 'sure' : 'maybe'].push(own(name))
  }
  return out
}

/** Well-known programs that a line seems to start, for a line that can't be shown. The names come from the list above. */
export function knownIn(line: string): Safe[] {
  const out = new Set<Safe>()
  // A rough look is enough, because this is only a hint.
  for (const part of line.slice(0, MOST_TEXT).split(/[;|&\n(){}]+/)) {
    const name = known.get(firstWord(part.trim()).toLowerCase())
    if (name !== undefined) out.add(own(name))
    if (out.size === 4) break
  }
  return [...out]
}

/** The same command without quotes, redirects and extra spaces. */
const simpler = (text: string) => text.replace(/["'\\`^]/g, '').replace(/(\d|&)?[<>]+&?\s*\S*/g, ' ').replace(/\s+/g, ' ').trim()

/** Did this line run a command that the rule covers? "maybe" when it could have, but the line doesn't settle it. */
export function ranUnder(rule: string, line: string, shell: Shell, matches: (rule: string, command: string) => boolean): boolean | 'maybe' {
  const covers = (text: string) => matches(rule, text)
  /** Written another way, or with a part that is only known when it runs. */
  const nearly = (text: string) => {
    const [a, b] = shell === 'Bash' ? [rule, simpler(text)] : [rule.toLowerCase(), simpler(text).toLowerCase()]
    // PowerShell has short names, such as gc for Get-Content.
    const short = shell === 'PowerShell' && word.includes('-') && !firstWord(b).includes('-')
    return matches(a, b) || short || (b.includes('$') && names(b))
  }
  const word = /^[^\s*]*/.exec(rule)![0].toLowerCase()
  // Quotes can split a word without changing it.
  const names = (text: string) => text.replace(/["'\\`^]/g, '').toLowerCase().includes(word.replace(/["'\\`^]/g, ''))
  const plain = (text: string) => /^[a-z][\w.+-]*$/i.test(firstWord(text)) && !STARTS_ANYTHING.test(firstWord(text)) && !DECIDES.has(firstWord(text).toLowerCase())
  const parts = splitCommand(line, shell)
  if (!parts) return (names(line) || (shell === 'PowerShell' && word.includes('-'))) && 'maybe'
  if (parts.some((p) => p.sure && covers(p.text))) return true
  return parts.some((p) => covers(p.text) || nearly(p.text) || (!plain(p.text) && names(p.text))) && 'maybe'
}

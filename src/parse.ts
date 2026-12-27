// Parses JSON and TOML into one tree that knows its line numbers.
// Parser messages often quote the file, so failures keep only the line.
import { parseTree, type Node, type ParseError } from 'jsonc-parser'
import { parse as parseTomlValue } from 'smol-toml'

/** A raw value from a config file. Prints as "[raw]" so it can't be logged by mistake. */
export class Raw {
  readonly line: number
  readonly #value: unknown

  constructor(value: unknown, line: number) {
    this.#value = value
    this.line = line
  }

  get string(): string | undefined {
    return typeof this.#value === 'string' ? this.#value : undefined
  }
  get boolean(): boolean | undefined {
    return typeof this.#value === 'boolean' ? this.#value : undefined
  }
  /** Text of any single value, so numbers used as passwords are checked too. */
  get scalar(): string | undefined {
    return ['string', 'number', 'boolean', 'bigint'].includes(typeof this.#value) ? String(this.#value) : undefined
  }
  get items(): Raw[] | undefined {
    return Array.isArray(this.#value) ? this.#value : undefined
  }
  get fields(): Map<string, Raw> | undefined {
    return this.#value instanceof Map ? this.#value : undefined
  }
  get(...path: string[]): Raw | undefined {
    let at: Raw | undefined = this
    for (const key of path) at = at?.fields?.get(key)
    return at
  }
  toString(): string {
    return '[raw]'
  }
  toJSON(): string {
    return '[raw]'
  }
  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return '[raw]'
  }
}

export type Parsed = { ok: true; root: Raw } | { ok: false; line: number | null }

function lineFinder(text: string): (offset: number) => number {
  const starts = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  return (offset) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (starts[mid]! <= offset) low = mid
      else high = mid - 1
    }
    return low + 1
  }
}

/** Some files allow comments and a comma after the last item. */
export function parseJson(text: string, comments = false): Parsed {
  const lineAt = lineFinder(text)
  const errors: ParseError[] = []
  let tree: Node | undefined
  try {
    tree = parseTree(text, errors, { disallowComments: !comments, allowTrailingComma: comments })
  } catch {
    return { ok: false, line: null }
  }
  if (errors.length > 0 || !tree) return { ok: false, line: errors[0] ? lineAt(errors[0].offset) : 1 }
  const build = (node: Node, offset: number): Raw => {
    const line = lineAt(offset)
    if (node.type === 'array') return new Raw((node.children ?? []).map((c) => build(c, c.offset)), line)
    if (node.type === 'object') {
      const fields = new Map<string, Raw>()
      // A repeated key replaces the earlier one, as in JSON.parse. The line is the key's line.
      for (const p of node.children ?? []) {
        if (p.children?.[1]) fields.set(String(p.children[0]!.value), build(p.children[1], p.offset))
      }
      return new Raw(fields, line)
    }
    return new Raw(node.value, line)
  }
  return { ok: true, root: build(tree, tree.offset) }
}

export function parseToml(text: string): Parsed {
  let value: unknown
  try {
    value = parseTomlValue(text)
  } catch (error) {
    const line = (error as { line?: unknown }).line
    return { ok: false, line: typeof line === 'number' ? line : null }
  }
  const lines = tomlLines(text)
  const build = (v: unknown, path: (string | number)[], parentLine: number): Raw => {
    const line = lines.get(JSON.stringify(path)) ?? parentLine
    if (Array.isArray(v)) return new Raw(v.map((item, i) => build(item, [...path, i], line)), line)
    if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
      return new Raw(new Map(Object.entries(v).map(([k, item]) => [k, build(item, [...path, k], line)])), line)
    }
    return new Raw(v instanceof Date ? v.toISOString() : v, line)
  }
  return { ok: true, root: build(value, [], 1) }
}

/** Finds the line of every key and list item. The text is already known to be valid TOML. */
function tomlLines(text: string): Map<string, number> {
  const lines = new Map<string, number>()
  const lineAt = lineFinder(text)
  const tables = new Map<string, number>()
  let i = 0
  let prefix: (string | number)[] = []

  const mark = (path: (string | number)[], at: number) => {
    const key = JSON.stringify(path)
    if (!lines.has(key)) lines.set(key, lineAt(at))
  }
  const skipSpace = (newlines: boolean) => {
    for (; i < text.length; i++) {
      const c = text[i]!
      if (c === '#') {
        while (i < text.length && text[i] !== '\n') i++
        i--
      } else if (c !== ' ' && c !== '\t' && !(newlines && (c === '\n' || c === '\r'))) return
    }
  }
  const readString = (): string => {
    const quote = text[i]!
    const triple = text.startsWith(quote.repeat(3), i)
    const end = triple ? quote.repeat(3) : quote
    const start = (i += end.length)
    while (i < text.length && !text.startsWith(end, i)) i += quote === '"' && text[i] === '\\' ? 2 : 1
    // Up to two extra quotes can sit just inside a closing triple quote.
    while (triple && text[i + 3] === quote) i++
    const body = text.slice(start, i)
    i += end.length
    if (quote === '"' && body.includes('\\')) {
      try {
        return (parseTomlValue(`k = "${body}"`) as { k: string }).k
      } catch {
        return body
      }
    }
    return body
  }
  const readKey = (): string[] => {
    const key: string[] = []
    for (;;) {
      skipSpace(false)
      if (text[i] === '"' || text[i] === "'") key.push(readString())
      else {
        const start = i
        while (i < text.length && /[\w-]/.test(text[i]!)) i++
        key.push(text.slice(start, i))
      }
      skipSpace(false)
      if (text[i] !== '.') return key
      i++
    }
  }
  /** Inserts the current list position for any [[list]] on the way to a key. */
  const resolve = (key: string[]): (string | number)[] => {
    const path: (string | number)[] = []
    for (const part of key) {
      path.push(part)
      const index = tables.get(JSON.stringify(path))
      if (index !== undefined) path.push(index)
    }
    return path
  }
  const readValue = (path: (string | number)[]) => {
    const c = text[i]
    if (c === '"' || c === "'") readString()
    else if (c === '[') {
      i++
      for (let n = 0; ; n++) {
        skipSpace(true)
        if (text[i] === ',') i++, skipSpace(true)
        if (text[i] === ']' || i >= text.length) break
        mark([...path, n], i)
        readValue([...path, n])
      }
      i++
    } else if (c === '{') {
      i++
      for (;;) {
        skipSpace(true)
        if (text[i] === ',') i++, skipSpace(true)
        if (text[i] === '}' || i >= text.length) break
        assign(path)
      }
      i++
    } else while (i < text.length && !/[,\]}\n#]/.test(text[i]!)) i++
  }
  const assign = (base: (string | number)[]) => {
    const start = i
    const path = [...base]
    for (const part of readKey()) {
      path.push(part)
      mark(path, start)
    }
    i++ // =
    skipSpace(false)
    readValue(path)
  }

  for (skipSpace(true); i < text.length; skipSpace(true)) {
    if (text[i] !== '[') {
      assign(prefix)
      continue
    }
    const start = i
    const list = text[i + 1] === '['
    i += list ? 2 : 1
    const key = readKey()
    i += list ? 2 : 1
    const parent = resolve(key.slice(0, -1))
    prefix = [...parent, key.at(-1)!]
    if (list) {
      const id = JSON.stringify(prefix)
      const index = (tables.get(id) ?? -1) + 1
      tables.set(id, index)
      mark(prefix, start)
      prefix = [...prefix, index]
    }
    for (let n = 1; n <= prefix.length; n++) mark(prefix.slice(0, n), start)
  }
  return lines
}

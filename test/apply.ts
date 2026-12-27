// Applies a suggested fix to made-up files the way a careful person would, so that a
// second scan can prove what it does. Anything unclear in a fix is an error here.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { parse, parseTree, type Node } from 'jsonc-parser'
import type { Change, Fix, Grant, Report } from '../src/model.ts'
import { parseToml } from '../src/parse.ts'
import type { Machine } from './samples.ts'

type Json = Record<string, any>

export function applyFix(m: Machine, fix: Fix, secrets: string[] = []): void {
  const files = new Map<string, Change[]>()
  for (const c of fix.changes) files.set(c.file, [...(files.get(c.file) ?? []), c])
  for (const [label, changes] of files) {
    const path = label.startsWith('~/') ? join(m.context.home, label.slice(2)) : isAbsolute(label) ? label : join(m.context.project, label)
    const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
    const out = label.endsWith('.json') ? applyJson(text || '{}', changes, secrets) : applyToml(text, changes, secrets)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, out)
  }
}

function applyJson(text: string, changes: Change[], secrets: string[]): string {
  // Antigravity's server file may hold comments.
  const root = parse(text, [], { allowTrailingComma: true }) as Json
  const lineAt = (offset: number) => text.slice(0, offset).split('\n').length
  const nodes: { node: Node; path: (string | number)[]; line: number }[] = []
  const walk = (node: Node, path: (string | number)[], offset: number) => {
    nodes.push({ node, path, line: lineAt(offset) })
    if (node.type === 'array') node.children?.forEach((c, i) => walk(c, [...path, i], c.offset))
    if (node.type === 'object') for (const p of node.children ?? []) walk(p.children![1]!, [...path, p.children![0]!.value], p.offset)
  }
  const tree = parseTree(text, [], { allowTrailingComma: true })!
  walk(tree, [], tree.offset)
  const parentOf = (path: (string | number)[]) => path.slice(0, -1).reduce((at, k) => at[k as string], root) as any

  const replaced = new Map<any[], Map<number, unknown[]>>()
  for (const c of changes) {
    if (c.remove === null) continue
    const says = c.remove as string
    const key = /^"((?:[^"\\]|\\.)*)"(?:: [\s\S]*| hook)?$/.exec(says)?.[1]
    assert.ok(key !== undefined, `can't follow "${says}"`)
    const here = nodes.filter((n) => n.line === c.line && n.path.length > 0)
    const item = says.endsWith('"') && !says.includes('": ') ? here.find((n) => typeof n.path.at(-1) === 'number' && (says === '"(hidden)"' || n.node.value === JSON.parse(says))) : undefined
    if (item) {
      const list = parentOf(item.path)
      if (!replaced.has(list)) replaced.set(list, new Map())
      replaced.get(list)!.set(item.path.at(-1) as number, c.add.map((a) => JSON.parse(a)))
      continue
    }
    // A hook with a hidden name can only be found by its line.
    const named = here.find((n) => n.path.at(-1) === key || (says === '"(hidden)" hook' && n.path.length === 1))
    if (named) {
      const owner = parentOf(named.path)
      if (/\(the same, without the secret\)/.test(c.add.join())) {
        owner[key] = JSON.parse(secrets.reduce((t, s) => t.replaceAll(s, ''), JSON.stringify(owner[key])))
        continue
      }
      if (/in place of the secret/.test(c.add.join())) {
        // The fix can only describe this one, because the arguments are hidden.
        owner[key] = JSON.parse(secrets.reduce((t, s) => t.replaceAll(s, '${TOKEN}'), JSON.stringify(owner[key])))
        continue
      }
      delete owner[named.path.at(-1) as string]
      if (c.add.length) Object.assign(owner, JSON.parse(`{${c.add.join(',')}}`))
      continue
    }
    // A whole command line in one string.
    const inside = here.find((n) => typeof n.node.value === 'string' && n.node.value.includes(key))
    assert.ok(inside, `nothing on line ${c.line} matches ${says}`)
    parentOf(inside.path)[inside.path.at(-1) as string] = (inside.node.value as string).replace(key, JSON.parse(c.add[0]!))
  }
  for (const [list, at] of replaced) list.splice(0, list.length, ...list.flatMap((v, i) => at.get(i) ?? [v]))

  for (const c of changes) {
    if (c.remove !== null) continue
    const where = c.where as string
    if (where === 'at the end of "deny"') root.permissions.deny.push(...c.add.map((a) => JSON.parse(a)))
    else if (where.startsWith('in a "deny" list inside ')) {
      const fresh = where.includes('a new')
      assert.equal(root.permissions === undefined, fresh, where)
      root.permissions ??= {}
      assert.equal(root.permissions.deny, undefined, where)
      root.permissions.deny = c.add.map((a) => JSON.parse(a))
    } else if (where === 'inside "permissions"' || where === 'in a new "permissions" block') {
      assert.equal(root.permissions === undefined, where.includes('new') && !changes.some((x) => x !== c && x.where?.includes('new')), where)
      root.permissions ??= {}
      for (const [k, v] of Object.entries(JSON.parse(`{${c.add.join(',')}}`))) {
        assert.equal(root.permissions[k], undefined, `${k} is there already`)
        root.permissions[k] = v
      }
    } else if (where === 'at the top level of the file') {
      for (const [k, v] of Object.entries(JSON.parse(`{${c.add.join(',')}}`))) {
        assert.equal(root[k], undefined, `${k} is there already`)
        root[k] = v
      }
    } else assert.fail(`can't follow "${where}"`)
  }
  return JSON.stringify(root, null, 2)
}

function applyToml(text: string, changes: Change[], secrets: string[]): string {
  const lines: (string | null)[] = text.split('\n')
  const isHeader = (l: string | null) => l !== null && /^\s*\[/.test(l)
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const top: string[] = []
  const end: string[] = []
  for (const c of changes.filter((x) => x.remove !== null)) {
    const says = c.remove as string
    const i = c.line! - 1
    const line = lines[i]
    assert.ok(typeof line === 'string', `line ${c.line} is gone already: ${says}`)
    if (says.startsWith('[')) {
      assert.equal(line.trim(), says)
      const nested = `${says.slice(0, -1)}.`
      lines[i] = c.add.join('\n') || null
      for (let n = i + 1; n < lines.length && (!isHeader(lines[n]!) || lines[n]!.trim().startsWith(nested)); n++) lines[n] = null
    } else if (says.startsWith('prefix_rule for ')) {
      assert.match(line, /^prefix_rule\(/)
      for (let n = i, open = 0; n < lines.length; n++) {
        for (const ch of lines[n]!) open += ch === '(' ? 1 : ch === ')' ? -1 : 0
        lines[n] = null
        if (open === 0) break
      }
    } else if (says.endsWith(' hook')) {
      lines[i] = null
      for (let n = i + 1; n < lines.length && !isHeader(lines[n]!); n++) lines[n] = null
    } else if (/\(the same, without the secret\)/.test(c.add.join())) {
      lines[i] = secrets.reduce((t, s) => t.replaceAll(s, ''), line)
    } else {
      const named = /^"?((?:[^"\\]|\\.)*?)"? = /.exec(says)?.[1]
      const key = named && (line.includes(`"${named}"`) ? `"${named}"` : named)
      if (key && new RegExp(`^\\s*${escape(key)}\\s*=`).test(line)) lines[i] = c.add.join('\n') || null
      else if (key) {
        // One entry of a table written on one line.
        const entry = new RegExp(`${escape(key)}\\s*=\\s*("[^"]*"|\\w+)\\s*,?\\s*`)
        assert.match(line, entry)
        lines[i] = line.replace(entry, () => c.add.map((a) => `${a}, `).join('')).replace(/,\s*}/, ' }')
      } else {
        const text = JSON.parse(says) as string
        assert.ok(line.includes(text), `${says} is not on line ${c.line}`)
        lines[i] = c.add.length ? line.replace(text, JSON.parse(c.add[0]!)) : line.replace(new RegExp(`"${escape(text)}"\\s*,?\\s*`), '')
      }
    }
  }
  for (const c of changes.filter((x) => x.remove === null)) {
    const where = c.where as string
    const table = /(\[.*\])/.exec(where)?.[1]
    const at = table ? lines.findIndex((l) => l !== null && l.split('\n')[0]!.trim() === table) : -1
    if (where === 'at the top') top.push(...c.add)
    else if (where === 'at the end') end.push(...c.add)
    else if (where.startsWith('inside [')) {
      assert.ok(at >= 0, `${table} is not there`)
      lines[at] += `\n${c.add.join('\n')}`
    } else if (where.startsWith('in a new [')) {
      assert.equal(at, -1, `${table} is there already`)
      end.push(table!, ...c.add)
    } else if (where.startsWith('inside ')) {
      const i = c.line! - 1
      assert.match(lines[i]!, /[[{]/)
      lines[i] = lines[i]!.replace(/[[{]/, (b) => `${b} ${c.add.join(', ')}, `)
    } else assert.fail(`can't follow "${where}"`)
  }
  const out = [...top, ...lines.filter((l) => l !== null), ...end].join('\n')
  if (!/^\s*prefix_rule/m.test(text)) assert.ok(parseToml(out).ok, `the fix leaves a broken file:\n${out}`)
  return `${out}\n`
}

// --- Comparing two scans ---
const steps = ['deny', 'ask', 'unknown', 'allow'] as const
const level = (g: Grant) => steps.indexOf(g.decision) * 2 + (g.decision === 'allow' && !g.sandboxed ? 1 : 0)
/** Hidden commands are named by line, and lines move. */
const steady = (g: Grant) => `${g.agent}:${g.kind}:${g.action}:${g.target.replace(/, line \d+/, '')}`

/** What decides a row that a report doesn't list. */
function wider(g: Grant): string {
  if (g.kind === 'command') return `${g.agent}:command:run:Any shell command`
  if (g.kind === 'network') return `${g.agent}:network:send:Any website`
  if (g.kind === 'mcp') return `${g.agent}:mcp:use:${g.target.split(': ')[0]}`
  const outside = /^(~|\/|[A-Za-z]:|\.\.\/)/.test(g.target)
  return `${g.agent}:file:${g.action}:${outside ? 'Files outside the project' : 'Project files'}`
}

/** A row TraceGuard can't tell because Codex hasn't picked a sandbox yet. */
export const undecided = (g: Grant | undefined) => g?.reason.startsWith('No sandbox is set.') === true

/** Every row that a second scan shows as looser than the first. */
export function looser(before: Report, after: Report): string[] {
  const rows = (r: Report) => {
    const out = new Map<string, Grant>()
    for (const g of r.grants) if (!out.has(steady(g)) || level(g) > level(out.get(steady(g))!)) out.set(steady(g), g)
    return out
  }
  const [a, b] = [rows(before), rows(after)]
  const out: string[] = []
  for (const [key, g] of new Map([...a, ...b])) {
    const was = a.get(key) ?? a.get(wider(g))
    const now = b.get(key) ?? b.get(wider(g))
    // Before you decide about a folder, Codex uses at least a read-only sandbox, and that reads and runs.
    if (undecided(was) && now?.sandboxed && (g.action === 'read' || g.action === 'run')) continue
    if (now && (!was || level(now) > level(was))) out.push(`${key}: ${was ? `${was.decision}${was.sandboxed ? ' in a sandbox' : ''}` : 'nothing'} -> ${now.decision}${now.sandboxed ? ' in a sandbox' : ''}`)
  }
  return out
}

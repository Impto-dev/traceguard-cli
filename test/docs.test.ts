import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { main, type World } from '../src/main.ts'
import { scan } from '../src/scan.ts'
import { HOME, machine, samples, type Sample } from './samples.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (file: string) => readFileSync(join(root, file), 'utf8')
const SKILL = 'skills/audit-agent-access/SKILL.md'
const pages = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', '.github/PULL_REQUEST_TEMPLATE.md', SKILL, ...readdirSync(join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)]

const slug = (heading: string) => heading.toLowerCase().replace(/[^\w\- ]/g, '').trim().replaceAll(' ', '-')

test('every link between the docs goes somewhere', () => {
  for (const page of pages) {
    for (const [, link] of read(page).matchAll(/\]\(([^)]+)\)/g)) {
      if (/^https?:/.test(link!)) continue
      const [file, anchor] = link!.split('#')
      const target = file ? join(dirname(page), file) : page
      assert.ok(existsSync(join(root, target)), `${page} links to ${link}`)
      if (anchor) assert.ok([...read(target).matchAll(/^#+ (.+)$/gm)].some((m) => slug(m[1]!) === anchor), `${page} links to ${link}`)
    }
  }
})

test('the docs and skill only use commands that exist', async () => {
  let help = ''
  await main({ args: ['--help'], out: (t: string) => (help += t) } as unknown as World)
  let seen = 0
  for (const page of pages) {
    for (const [line, rest] of read(page).matchAll(/^(?:traceguard-cli|node dist\/cli\.js) (.+)$/gm)) {
      seen++
      assert.match(rest!, /^(scan|compare|--version)\b/, `${page}: ${line}`)
      for (const [option] of rest!.matchAll(/--[a-z-]+/g)) assert.ok(help.includes(`  ${option} `), `${page}: ${line}`)
    }
  }
  assert.ok(seen >= 6)
})

test('the skill can be found by both agents, asks first and stays read-only', () => {
  const text = read(SKILL)
  const top = /^---\n([\s\S]*?)\n---\n/.exec(text.replaceAll('\r\n', '\n'))![1]!
  assert.match(top, /^name: audit-agent-access$/m)
  const description = /^description: (.+)$/m.exec(top)![1]!
  assert.ok(description.length <= 1024 && !description.includes(': '), 'the description must be short, plain YAML')
  // Pre-approved tools would skip the questions this skill relies on.
  assert.doesNotMatch(top, /allowed-tools/)
  assert.ok(text.indexOf('Ask before scanning') < text.indexOf('scan --no-open'))
})

test('the documentation list names every page', () => {
  const index = read('docs/README.md')
  for (const page of pages.filter((p) => p.startsWith('docs/') && p !== 'docs/README.md')) assert.ok(index.includes(`](${page.slice(5)})`), `docs/README.md leaves out ${page}`)
})

test('the examples in the docs give the results the docs promise', () => {
  const example = (page: string, name: string) => new RegExp(`<!-- example: ${name} -->\\n\`\`\`\\w+\\n([\\s\\S]*?)\`\`\``).exec(read(page).replaceAll('\r\n', '\n'))![1]!
  const scanSample = (sample: Sample) => scan(machine(sample).context)
  const base = samples.claudeSafe.files
  const others = Object.fromEntries(Object.entries(base).filter(([file]) => file !== `${HOME}/.claude/settings.json`))
  const claude = (name: string) => scanSample({ files: { ...others, [`${HOME}/.claude/settings.json`]: example('docs/fix.md', name) } })
  assert.equal(claude('before').findings.filter((f) => f.level === 'high').length, 2)
  assert.deepEqual(claude('after').findings, [])
  const codex = scanSample({ files: { ...others, [`${HOME}/.codex/config.toml`]: example('docs/codex.md', 'codex') } })
  assert.deepEqual(codex.findings, [])
  assert.ok(codex.agents.some((a) => a.id === 'codex' && a.found))
})

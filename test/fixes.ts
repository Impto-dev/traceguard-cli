// Applies every suggested fix to a copy of the made-up files, scans again, and checks
// that the finding is gone and that nothing got looser, here or in other projects.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Report } from '../src/model.ts'
import { scan } from '../src/scan.ts'
import { applyFix, looser, undecided } from './apply.ts'
import { fixCases } from './fix-cases.ts'
import { leakSamples } from './leaks.ts'
import { ANTIGRAVITY, machine, samples, type Machine, type Sample } from './samples.ts'

/** Other projects on the same computer. A fix in your own file reaches them too. */
const OTHERS = ['trusted', 'untrusted', 'new', 'loose']

export function build(sample: Sample, platform: NodeJS.Platform): Machine {
  const m = machine({ ...sample, platform })
  const home = m.context.home
  const at = (name: string) => join(home, 'code', `other-${name}`)
  for (const name of OTHERS) {
    mkdirSync(join(at(name), name === 'loose' ? 'src' : '.git'), { recursive: true })
    writeFileSync(join(at(name), '.env'), 'x')
  }
  const codex = join(home, '.codex', 'config.toml')
  if (existsSync(codex)) appendFileSync(codex, `[projects.'${at('trusted')}']\ntrust_level = "trusted"\n[projects.'${at('untrusted')}']\ntrust_level = "untrusted"\n`)
  const agy = join(m.root, ANTIGRAVITY)
  if (existsSync(agy)) {
    try {
      const all = JSON.parse(readFileSync(agy, 'utf8'))
      writeFileSync(agy, JSON.stringify({ ...all, trustedWorkspaces: [...all.trustedWorkspaces, at('trusted')] }, null, 2))
    } catch {
      // Broken on purpose.
    }
  }
  const state = join(home, '.claude.json')
  if (existsSync(state)) {
    const all = JSON.parse(readFileSync(state, 'utf8'))
    all.projects = { ...all.projects, [at('trusted').replaceAll('\\', '/')]: { hasTrustDialogAccepted: true } }
    writeFileSync(state, JSON.stringify(all, null, 2))
  }
  return m
}
const scanAll = (m: Machine): Report[] => [scan(m.context), ...OTHERS.map((name) => scan({ ...m.context, project: join(m.context.home, 'code', `other-${name}`) }))]

/** Remembers every made-up file, so one folder can be used again for each fix. */
function keep(root: string): () => void {
  const all = () => readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))
  const was = new Map(all().map((f) => [f, readFileSync(f, 'utf8')]))
  return () => {
    for (const f of all()) if (!was.has(f)) rmSync(f)
    for (const [f, text] of was) if (readFileSync(f, 'utf8') !== text) writeFileSync(f, text)
  }
}

const everything: [string, Sample, string[]][] = [
  ...Object.entries({ ...samples, ...fixCases }).map(([name, s]): [string, Sample, string[]] => [name, s, []]),
  ...leakSamples('C:/nope/marker').map(({ name, sample, secrets }): [string, Sample, string[]] => [`${name} leaks`, sample, Object.values(secrets)]),
]

/** Each agent and system has its own test file, so that they run side by side. */
export function checkFixes(wanted: (name: string) => boolean, on: NodeJS.Platform) {
  for (const [name, sample, secrets] of everything.filter(([n]) => wanted(n))) {
    for (const platform of [sample.platform ?? on].filter((p) => p === on)) {
      test(`${name} on ${platform}: each fix works and loosens nothing`, () => {
        const m = build(sample, platform)
        const restore = keep(m.root)
        const before = scanAll(m)
        const wrong: string[] = []
        for (const finding of before[0]!.findings) {
          restore()
          const say = (text: string) => wrong.push(`${finding.id}: ${text}`)
          try {
            applyFix(m, finding.fix, secrets)
          } catch (error) {
            say(`can't be applied: ${(error as Error).message}`)
            continue
          }
          const after = scanAll(m)
          const left = after[0]!.findings.find((f) => f.id === finding.id)
          const open = finding.fix.changes.length === 0 && /no change to suggest/.test(finding.fix.text)
          if (left && !open && !(finding.rule === 5 && left.sources.length < finding.sources.length)) say('is still there')
          for (const f of after[0]!.findings) {
            if (before[0]!.findings.some((x) => x.id === f.id)) continue
            // It could read this before too, but TraceGuard couldn't tell.
            if (f.rule === 7 && f.grants.every((id) => undecided(before[0]!.grants.find((g) => g.id === id)))) continue
            say(`brings a new finding, ${f.id}`)
          }
          after.forEach((r, i) => {
            for (const row of looser(before[i]!, r)) say(`loosens ${i === 0 ? 'this project' : `the ${OTHERS[i - 1]} project`}: ${row}`)
            if (r.problems.length > before[i]!.problems.length) say('leaves a file that can\'t be read')
          })
          // What the fix says will happen has to be what happens.
          const row = { 1: 'network:send:Any website', 2: 'command:run:Any shell command', 8: 'file:write:Files outside the project' }[finding.rule as 1]
          const now = row && after[0]!.grants.find((g) => g.id === `${finding.agent}:${row}`)
          if (now && /will ask (first|before)/.test(finding.fix.text) && now.decision !== 'ask') say(`says it will ask, but ${now.target} is "${now.decision}"`)
          if (now && /refuse/.test(finding.fix.text) && now.decision !== 'deny') say(`says it will refuse, but ${now.target} is "${now.decision}"`)
        }
        // Two fixes from one report either work together or say to scan again in between.
        const { findings } = before[0]!
        findings.forEach((a, i) => findings.slice(i + 1).forEach((b) => {
          if (a.agent !== b.agent || (/Scan again before/.test(a.fix.text) && /Scan again before/.test(b.fix.text))) return
          restore()
          try {
            applyFix(m, { ...a.fix, changes: [...a.fix.changes, ...b.fix.changes] }, secrets)
          } catch (error) {
            wrong.push(`${a.id} with ${b.id}: ${(error as Error).message.split('\n')[0]}`)
          }
        }))
        assert.deepEqual(wrong, [])
      })
    }
  }
}

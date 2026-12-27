// The "Can't tell" list in the terminal report.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { accessTable } from '../src/dashboard/view.ts'
import { grantId, type Grant, type Report } from '../src/model.ts'
import { scan } from '../src/scan.ts'
import { textReport } from '../src/terminal.ts'
import { HOME, machine, samples, type Sample } from './samples.ts'

const noMode: Sample = { files: { ...samples.claudeSafe.files, [`${HOME}/.claude/settings.json`]: '{ "permissions": { "allow": ["Bash(git status)"] } }' } }
const text = (r: Report, width = 80) => textReport(r, { colour: false, width })
/** Just the "Can't tell" part, or an empty string. */
const part = (t: string) => /^Can't tell \(\d+\)\n[\s\S]*?(?=\n\n\S)/m.exec(t)?.[0] ?? ''

describe("Can't tell in the terminal", () => {
  test('groups what is unclear by reason', () => {
    assert.equal(part(text(scan(machine(noMode).context))), `Can't tell (8)

  Claude Code
    No mode is set. New versions start in auto mode, where a background check
    decides. Older versions ask.
    - Edit project files
    - Read files outside the project
    - Edit files outside the project
    - Read ~/.ssh
    - Read ~/.aws
    - Any shell command
    - Any website
    - Web search`)
  })

  test('is left out when everything is clear', () => {
    for (const name of ['claudeSafe', 'claudeRisky', 'codexSafe', 'empty'] as const) assert.equal(part(text(scan(machine(samples[name]).context))), '', name)
  })

  test('lists every unclear grant once, under its own agent', () => {
    const both: Sample = { files: { ...samples.codexBroken.files, ...noMode.files } }
    const r = scan(machine(both).context)
    const shown = part(text(r))
    const unclear = r.grants.filter((g) => g.decision === 'unknown')
    assert.ok(new Set(unclear.map((g) => g.agent)).size === 2)
    assert.equal(shown.match(/^ {4}- /gm)?.length, unclear.length)
    assert.ok(shown.startsWith(`Can't tell (${unclear.length})\n`))
    const [claude, codex] = shown.split('\n  Codex\n') as [string, string]
    assert.match(claude, /No mode is set/)
    assert.match(codex, /A config file could not be read/)
  })

  test('uses the same names as the dashboard', () => {
    const r = scan(machine(samples.codexBroken).context)
    const shown = part(text(r))
    for (const row of accessTable(r).flatMap((g) => g.rows).filter((row) => row.code === null)) assert.ok(shown.includes(`- ${row.label}\n`) || shown.endsWith(`- ${row.label}`), row.label)
  })

  test('says what kind of thing a name from the settings is, and cannot be used to control the terminal', () => {
    const r = scan(machine(samples.claudeSafe).context)
    const like = r.grants[0]!
    const add = (kind: Grant['kind'], action: Grant['action'], target: string) => r.grants.push({ ...like, kind, action, target: target as Grant['target'], id: grantId(like.agent, kind, action, target), decision: 'unknown', confidence: 'unknown', reason: 'Made up.' as Grant['reason'] })
    add('mcp', 'use', 'github')
    add('command', 'run', 'npm test')
    add('network', 'send', 'example.com')
    add('file', 'write', '~/notes')
    add('command', 'run', 'bad\u001b[2J\nHigh risk')
    const shown = part(text(r))
    for (const line of ['- MCP server github', '- Run npm test', '- Reach example.com', '- Edit ~/notes']) assert.ok(shown.includes(line), line)
    assert.ok(!shown.includes('\u001b'))
    assert.ok(!/^High risk/m.test(shown))
  })

  test('shows each reason once, with its own things under it', () => {
    const r = scan(machine(noMode).context)
    const last = r.grants.findLast((g) => g.decision === 'unknown')!
    last.reason = 'Another reason.' as Grant['reason']
    assert.ok(part(text(r)).endsWith('    - Any website\n\n    Another reason.\n    - Web search'))
  })

  test('fits a narrow terminal', () => {
    const shown = part(text(scan(machine(noMode).context), 40))
    assert.ok(shown.includes('Web search'))
    for (const line of shown.split('\n')) assert.ok(line.length <= 40, line)
  })
})

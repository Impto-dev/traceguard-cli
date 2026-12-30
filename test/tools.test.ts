import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KNOWN_TOOLS } from '../src/adapters/claude-sessions.ts'
// @ts-expect-error It is a plain script.
import { newTools, toolsOn } from '../scripts/check-tools.mjs'

test('the tools check finds new tools, and only in the list of tools', () => {
  const page = 'Intro\n\n| Tool | What it does |\n| :--- | :--- |\n| `Read` | Reads `Zebra` |\n| `Zebra` | New |\n| `REPL` | Runs code |\n\n| Rule | Use |\n| :--- | :--- |\n| `Other` | Not a tool |\n'
  assert.deepEqual(toolsOn(page), ['Read', 'Zebra', 'REPL'])
  assert.deepEqual(newTools(toolsOn(page)), ['Zebra'])
  assert.deepEqual(toolsOn('no table here'), [])
  assert.ok(KNOWN_TOOLS.has('Bash') && KNOWN_TOOLS.has('propose_skills') && !KNOWN_TOOLS.has('constructor'))
})

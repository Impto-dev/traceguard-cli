import assert from 'node:assert/strict'
import { test } from 'node:test'
import { grantProblems } from '../src/model.ts'
import { expected } from './expected.ts'
import { samples } from './samples.ts'

test('every sample has expected access, and all of it fits the model', () => {
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(samples).sort())
  for (const [name, grants] of Object.entries(expected)) {
    for (const grant of grants) assert.deepEqual(grantProblems(grant), [], `${name}: ${grant.id}`)
  }
})

test('the model check notices bad grants', () => {
  const good = expected.claudeSafe[0]!
  assert.deepEqual(grantProblems(good), [])
  for (const bad of [
    null, {}, { ...good, decision: 'maybe' }, { ...good, kind: 'thing' }, { ...good, id: 'x' }, { ...good, sources: undefined },
    { ...good, scope: 'user', sources: [] }, { ...good, sources: [{ file: 'a', line: 0, scope: 'user', says: '' }] },
    { ...good, decision: 'unknown', confidence: 'known' }, { ...good, sandboxed: undefined },
  ]) {
    assert.notDeepEqual(grantProblems(bad), [])
  }
})

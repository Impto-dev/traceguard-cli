import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Lifetime, LIMITS } from '../src/lifetime.ts'

/** Moves time by hand. Each step is one second of the app being awake. */
function make() {
  let stops = 0
  const life = new Lifetime(() => stops++)
  return { life, stops: () => stops, wait: (seconds: number) => { for (let i = 0; i < seconds; i++) life.tick() } }
}

test('it stops soon after the last tab closes', () => {
  const t = make()
  t.life.tab('a', 'open')
  t.life.tab('b', 'open')
  t.life.tab('a', 'close')
  t.wait(LIMITS.closed * 5)
  assert.equal(t.stops(), 0)
  t.life.tab('b', 'close')
  t.wait(LIMITS.closed - 1)
  assert.equal(t.stops(), 0)
  t.wait(2)
  assert.equal(t.stops(), 1)
  t.wait(100)
  assert.equal(t.stops(), 1)
  assert.ok(LIMITS.closed <= 15)
})

test('refreshing does not stop it', () => {
  const t = make()
  t.life.tab('a', 'open')
  for (const [from, to] of [['a', 'b'], ['b', 'c']] as const) {
    t.life.tab(from, 'close')
    t.wait(LIMITS.closed - 2)
    t.life.tab(to, 'open')
    t.wait(60)
  }
  assert.equal(t.stops(), 0)
})

test('a tab that sleeps for hours does not stop it', () => {
  const t = make()
  t.life.tab('a', 'open')
  t.wait(6 * 60 * 60)
  assert.equal(t.stops(), 0)
  t.life.tab('a', 'here')
  t.wait(6 * 60 * 60)
  assert.equal(t.stops(), 0)
})

test('a tab that vanished without a word does not keep it forever', () => {
  const t = make()
  t.life.tab('a', 'open')
  t.wait(LIMITS.silent + LIMITS.closed + 2)
  assert.equal(t.stops(), 1)
})

test('it stops when no tab ever opens', () => {
  const t = make()
  t.wait(LIMITS.never - 1)
  assert.equal(t.stops(), 0)
  t.wait(2)
  assert.equal(t.stops(), 1)
})

test('a late message from a closed tab does not bring it back', () => {
  const t = make()
  t.life.tab('a', 'open')
  t.life.tab('a', 'close')
  t.life.tab('a', 'here')
  t.wait(LIMITS.closed + 1)
  assert.equal(t.stops(), 1)
})

test('coming back with the Back button counts as open again', () => {
  const t = make()
  t.life.tab('a', 'open')
  t.life.tab('a', 'close')
  t.life.tab('a', 'open')
  t.wait(60)
  assert.equal(t.stops(), 0)
})

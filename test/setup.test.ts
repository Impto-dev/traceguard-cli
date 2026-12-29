import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { VERSION } from '../src/version.ts'

test('the version in the code matches package.json, and the package has our name', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(VERSION, pkg.version)
  // The plain name isn't ours on npm.
  assert.equal(pkg.name, '@traceguard/cli')
  assert.equal(pkg.license, 'Apache-2.0')
})

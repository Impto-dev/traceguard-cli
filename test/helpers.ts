import * as nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { readPieces, type ReadOnlyFs } from '../src/reader.ts'

/** Thrown when code reaches outside the made-up folders. It has no `code`, so nothing swallows it. */
export class OutsideRead extends Error {}

/** A file reader that only works inside one folder. */
export function guardedFs(root: string): ReadOnlyFs {
  const real = nodeFs.realpathSync(root)
  const check = (path: string) => {
    const full = resolve(path)
    if (![root, real].some((r) => full === r || full.startsWith(r + sep))) {
      throw new OutsideRead(`Tried to open something outside the made-up folders: ${full}`)
    }
    return full
  }
  return {
    readFileSync: (p) => nodeFs.readFileSync(check(p)),
    pieces: (p) => readPieces(check(p)),
    statSync: (p) => nodeFs.statSync(check(p)),
    realpathSync: (p) => check(nodeFs.realpathSync(check(p))),
    readdirSync: (p) => nodeFs.readdirSync(check(p)),
  }
}

/** Makes a temporary folder holding the given files. */
export function makeTree(files: Record<string, string>): string {
  // The usual temporary folder on macOS has a long random name, which TraceGuard hides
  // because it could be a secret. Real settings folders don't look like that.
  const base = process.platform === 'darwin' ? '/tmp' : tmpdir()
  const root = nodeFs.realpathSync(nodeFs.mkdtempSync(join(base, 'traceguard-test-')))
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name)
    nodeFs.mkdirSync(dirname(path), { recursive: true })
    nodeFs.writeFileSync(path, content)
  }
  return root
}

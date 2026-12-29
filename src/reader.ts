import * as nodeFs from 'node:fs'
import { own, type Safe } from './safe.ts'

/** The only file calls TraceGuard makes. None of them can write. */
export interface ReadOnlyFs {
  readFileSync(path: string): Buffer
  statSync(path: string): { isFile(): boolean; isDirectory(): boolean; size: number; mtimeMs: number }
  realpathSync(path: string): string
  readdirSync(path: string): string[]
}

const realFs: ReadOnlyFs = {
  readFileSync: (p) => nodeFs.readFileSync(p),
  statSync: (p) => nodeFs.statSync(p),
  realpathSync: (p) => nodeFs.realpathSync(p),
  readdirSync: (p) => nodeFs.readdirSync(p),
}

export type ReadResult =
  | { status: 'ok'; text: string }
  | { status: 'missing' }
  | { status: 'unreadable'; why: Safe }

const MAX_BYTES = 64 * 1024 * 1024
const SECRET_FILES = [
  /(^|\/)\.env(\.[^/]*)?$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$/i,
  /\.(pem|key|p12|pfx|ppk|kdbx)$/i,
  /(^|\/)(auth\.json|credentials|\.credentials\.json|\.netrc|\.pgpass|\.npmrc|\.git-credentials|hosts\.yml)$/i,
  /(^|\/)(\.ssh|\.aws|\.gnupg|\.azure|\.kube)\/[^/]+$/i,
  /(^|\/)gcloud\/[^/]*(credential|token)[^/]*$/i,
]

export const isSecretFile = (path: string) => SECRET_FILES.some((r) => r.test(path.replaceAll('\\', '/')))

/** Agents save past sessions as .jsonl. No settings file ends like that. */
const isSession = (path: string) => /\.jsonl[. ]*$|~\d+\.jso$/i.test(path)
/** Windows can also name a file's content as file::$DATA, which would get past every check on the name. */
const isStream = (path: string) => /:\$[a-z_]+$/i.test(path)

export class Reader {
  readonly #fs: ReadOnlyFs

  constructor(fs: ReadOnlyFs = realFs) {
    this.#fs = fs
  }

  /** Windows PowerShell saves output as UTF-16, so a saved report may need `utf16`. */
  read(path: string, utf16 = false): ReadResult {
    return this.#open(path, utf16, false)
  }

  /** The only way to open a past session. */
  readSession(path: string): ReadResult {
    return this.#open(path, false, true)
  }

  #open(path: string, utf16: boolean, session: boolean): ReadResult {
    try {
      // A project could link its settings file to a private key, so check the real path too.
      const real = this.#fs.realpathSync(path)
      if (isSecretFile(path) || isSecretFile(real)) {
        return { status: 'unreadable', why: own('It points to a secret file, so TraceGuard did not open it.') }
      }
      if (isStream(path) || isStream(real)) return { status: 'unreadable', why: own('Its name points to the inside of another file, so TraceGuard did not open it.') }
      if (!session && (isSession(path) || isSession(real))) return { status: 'unreadable', why: own('It points to a past session, so TraceGuard did not open it.') }
      const stat = this.#fs.statSync(real)
      if (!stat.isFile()) return { status: 'unreadable', why: own('It is not a normal file.') }
      if (stat.size > MAX_BYTES) return { status: 'unreadable', why: own('It is too big to read.') }
      const bytes = this.#fs.readFileSync(real)
      const wide = utf16 && bytes[0] === 0xff && bytes[1] === 0xfe
      return { status: 'ok', text: bytes.toString(wide ? 'utf16le' : 'utf8').replace(/^\ufeff/, '') }
    } catch (error) {
      const code = errorCode(error)
      if (code === 'ENOENT' || code === 'ENOTDIR') return { status: 'missing' }
      return { status: 'unreadable', why: own('TraceGuard was not allowed to read it.') }
    }
  }

  /** Checks for a file or folder without opening it. Null means it can't tell. */
  exists(path: string): boolean | null {
    try {
      this.#fs.statSync(path)
      return true
    } catch (error) {
      const code = errorCode(error)
      return code === 'ENOENT' || code === 'ENOTDIR' ? false : null
    }
  }

  /** When a file last changed, in milliseconds. Null means it can't tell. */
  changed(path: string): number | null {
    try {
      return this.#fs.statSync(path).mtimeMs
    } catch (error) {
      errorCode(error)
      return null
    }
  }

  /** Where a path really leads, after following links. Null means it can't tell. */
  real(path: string): string | null {
    try {
      return this.#fs.realpathSync(path)
    } catch (error) {
      errorCode(error)
      return null
    }
  }

  isFolder(path: string): boolean {
    try {
      return this.#fs.statSync(path).isDirectory()
    } catch (error) {
      errorCode(error)
      return false
    }
  }

  /** File names in a folder, sorted. Null means it exists but can't be listed. */
  list(path: string): string[] | null {
    try {
      return this.#fs.readdirSync(path).sort()
    } catch (error) {
      const code = errorCode(error)
      return code === 'ENOENT' || code === 'ENOTDIR' ? [] : null
    }
  }
}

/** Only ordinary file errors are handled. Anything else is a bug and must surface. */
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code !== 'string') throw error
  return code
}

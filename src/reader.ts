import * as nodeFs from 'node:fs'
import * as zlib from 'node:zlib'
import { own, type Safe } from './safe.ts'

/** The only file calls TraceGuard makes. None of them can write. */
export interface ReadOnlyFs {
  readFileSync(path: string): Buffer
  /** The same file in pieces, for files that may be too big to hold. A piece is only good until the next one. */
  pieces(path: string): Iterable<Buffer>
  statSync(path: string): { isFile(): boolean; isDirectory(): boolean; size: number; mtimeMs: number }
  realpathSync(path: string): string
  readdirSync(path: string): string[]
}

export function* readPieces(path: string): Generator<Buffer> {
  const file = nodeFs.openSync(path, 'r')
  try {
    const piece = Buffer.allocUnsafe(1024 * 1024)
    for (let n; (n = nodeFs.readSync(file, piece, 0, piece.length, null)) > 0; ) yield piece.subarray(0, n)
  } finally {
    nodeFs.closeSync(file)
  }
}

const realFs: ReadOnlyFs = {
  readFileSync: (p) => nodeFs.readFileSync(p),
  pieces: readPieces,
  statSync: (p) => nodeFs.statSync(p),
  realpathSync: (p) => nodeFs.realpathSync(p),
  readdirSync: (p) => nodeFs.readdirSync(p),
}

export type ReadResult =
  | { status: 'ok'; text: string }
  | { status: 'missing' }
  | { status: 'unreadable'; why: Safe }

/** `long` is a line too big to hold. `lost` means the rest of the file could not be read. */
export type Line = string | { bad: 'long' | 'lost' }
export type SessionResult = { status: 'ok'; lines: () => Iterable<Line> } | Exclude<ReadResult, { status: 'ok' }>

const MAX_BYTES = 64 * 1024 * 1024
/** A compressed file can grow enormously, and it has to be unpacked in one go. */
const MAX_UNPACKED = 256 * 1024 * 1024
/** Enough of a compressed file to see its first line. */
const FIRST_PART = 128 * 1024
const SECRET_FILES = [
  /(^|\/)\.env(\.[^/]*)?$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$/i,
  /\.(pem|key|p12|pfx|ppk|kdbx)$/i,
  /(^|\/)(auth\.json|credentials|\.credentials\.json|\.netrc|\.pgpass|\.npmrc|\.git-credentials|hosts\.yml)$/i,
  /(^|\/)(\.ssh|\.aws|\.gnupg|\.azure|\.kube)\/[^/]+$/i,
  /(^|\/)gcloud\/[^/]*(credential|token)[^/]*$/i,
]

export const isSecretFile = (path: string) => SECRET_FILES.some((r) => r.test(path.replaceAll('\\', '/')))

/** Agents save past sessions as .jsonl. Codex packs old ones as .jsonl.zst, and adds more to the name while it moves one. No settings file has such a name, or is in these folders, wherever the agent's own folder is. */
const isSession = (path: string) => /\.jsonl[^\\/]*$|\.zst[. ]*$|~\d+\.jso$|[\\/]\.codex[\\/]sessions[\\/]|[\\/]sessions[\\/]\d{4}[\\/]\d\d[\\/]\d\d[\\/]|[\\/]archived_sessions[\\/]|[\\/]\.claude[\\/]projects[\\/]/i.test(path)
/** Windows can also name a file's content as file::$DATA, which would get past every check on the name. */
const isStream = (path: string) => /:\$[a-z_]+$/i.test(path)

export class Reader {
  readonly #fs: ReadOnlyFs

  constructor(fs: ReadOnlyFs = realFs) {
    this.#fs = fs
  }

  /** Windows PowerShell saves output as UTF-16, so a saved report may need `utf16`. */
  read(path: string, utf16 = false): ReadResult {
    const found = this.#check(path, false)
    if (found.status !== 'ok') return found
    if (found.size > MAX_BYTES) return { status: 'unreadable', why: own('It is too big to read.') }
    try {
      const bytes = this.#fs.readFileSync(found.real)
      const wide = utf16 && bytes[0] === 0xff && bytes[1] === 0xfe
      return { status: 'ok', text: bytes.toString(wide ? 'utf16le' : 'utf8').replace(/^\ufeff/, '') }
    } catch (error) {
      return failed(error)
    }
  }

  /** The only way to open a past session. They can be huge, so this gives one line at a time. */
  readSession(path: string, longest = MAX_BYTES): SessionResult {
    const found = this.#check(path, true)
    return found.status === 'ok' ? { status: 'ok', lines: () => this.#lines(found.real, longest) } : found
  }

  *#lines(real: string, longest: number): Generator<Line> {
    let held: Buffer[] = []
    let size = 0
    const add = (part: Buffer) => {
      size += part.length
      if (size > longest) held = []
      // The piece is used again for the next part of the file, so keep a copy.
      else if (part.length) held.push(Buffer.from(part))
    }
    const take = (): Line => {
      const line = size > longest ? { bad: 'long' as const } : Buffer.concat(held).toString('utf8').replace(/^\ufeff/, '')
      held = []
      size = 0
      return line
    }
    try {
      for (const piece of /\.zst$/i.test(real) ? this.#unpack(real) : this.#fs.pieces(real)) {
        let from = 0
        for (let to; (to = piece.indexOf(10, from)) !== -1; from = to + 1) {
          // Blank lines say nothing, and a file can have millions.
          if (to === from && !size) continue
          add(piece.subarray(from, to))
          yield take()
        }
        add(piece.subarray(from))
        // One line can be very long. This lets the caller stop in the middle of it.
        yield ''
      }
      if (size) yield take()
    } catch (error) {
      errorCode(error)
      yield { bad: 'lost' }
    }
  }

  /** The start comes first, because that is often all the caller needs. */
  *#unpack(real: string): Generator<Buffer> {
    // Node has this from 22.15.
    if (typeof zlib.zstdDecompressSync !== 'function') throw Object.assign(new Error(), { code: 'TRACEGUARD_OLD_NODE' })
    const packed: Buffer[] = []
    let size = 0
    let given = 0
    for (const piece of this.#fs.pieces(real)) {
      if ((size += piece.length) > MAX_UNPACKED) throw Object.assign(new Error(), { code: 'TRACEGUARD_TOO_BIG' })
      packed.push(Buffer.from(piece))
      if (packed.length > 1) continue
      const first = zlib.zstdDecompressSync(piece.subarray(0, FIRST_PART), { finishFlush: zlib.constants.ZSTD_e_flush, maxOutputLength: MAX_BYTES })
      given = first.length
      yield first
    }
    const whole = Buffer.concat(packed)
    if (!isWhole(whole)) throw Object.assign(new Error(), { code: 'TRACEGUARD_CUT_SHORT' })
    const all = zlib.zstdDecompressSync(whole, { maxOutputLength: MAX_UNPACKED })
    for (; given < all.length; given += 1024 * 1024) yield all.subarray(given, given + 1024 * 1024)
  }

  /** Decides if a file may be opened, without opening it. */
  #check(path: string, session: boolean): { status: 'ok'; real: string; size: number } | Exclude<ReadResult, { status: 'ok' }> {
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
      return { status: 'ok', real, size: stat.size }
    } catch (error) {
      return failed(error)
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

/**
 * Is this exactly one complete zstd frame? Node 22 says nothing when a file was cut short, or when more follows the
 * first frame. This only follows the sizes in the format (RFC 8878), without unpacking anything.
 */
export function isWhole(file: Buffer): boolean {
  if (file.length < 6 || file.readUInt32LE(0) !== 0xfd2fb528) return false
  const about = file[4]!
  const single = (about >> 5) & 1
  const sizeBytes = [single, 2, 4, 8][about >> 6]!
  let at = 5 + (single ? 0 : 1) + [0, 1, 2, 4][about & 3]! + sizeBytes
  for (let last = false; !last; ) {
    if (at + 3 > file.length) return false
    const block = file.readUIntLE(at, 3)
    last = (block & 1) === 1
    // A block of one repeated byte holds only that byte.
    at += 3 + (((block >> 1) & 3) === 1 ? 1 : block >> 3)
  }
  return at + ((about >> 2) & 1) * 4 === file.length
}

function failed(error: unknown): Exclude<ReadResult, { status: 'ok' }> {
  const code = errorCode(error)
  if (code === 'ENOENT' || code === 'ENOTDIR') return { status: 'missing' }
  return { status: 'unreadable', why: own('TraceGuard was not allowed to read it.') }
}

/** Only ordinary file errors are handled. Anything else is a bug and must surface. */
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code !== 'string') throw error
  return code
}

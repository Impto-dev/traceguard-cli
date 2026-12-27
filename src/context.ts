import * as path from 'node:path'
import type { Reader } from './reader.ts'
import { safeText, type Safe } from './safe.ts'

/** Everything a scan is allowed to know about the computer. Nothing is looked up elsewhere. */
export interface ScanContext {
  home: string
  project: string
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  /** Folders where organisations put managed settings. */
  system: { claude: string; codex: string }
  reader: Reader
}

export const isWindows = (ctx: ScanContext) => ctx.platform === 'win32'

/** A path in one spelling: forward slashes, and lower case where the system ignores case. */
export function normal(ctx: ScanContext, p: string): string {
  const out = p.replaceAll('\\', '/').replace(/(.)\/+$/, '$1')
  return isWindows(ctx) ? out.toLowerCase() : out
}

export function isInside(ctx: ScanContext, child: string, parent: string): boolean {
  const c = normal(ctx, child)
  const p = normal(ctx, parent)
  return c === p || c.startsWith(p.endsWith('/') ? p : `${p}/`)
}

/** A path as shown to people: relative to the project, or starting with ~. */
export function show(ctx: ScanContext, file: string): Safe {
  const relative = (base: string) => file.slice(base.length).replaceAll('\\', '/').replace(/^\/+/, '')
  if (isInside(ctx, file, ctx.project) && normal(ctx, file) !== normal(ctx, ctx.project)) return safeText(relative(ctx.project))
  return showFull(ctx, file)
}

export function showFull(ctx: ScanContext, file: string): Safe {
  if (!isInside(ctx, file, ctx.home)) return safeText(file.replaceAll('\\', '/'))
  const rest = file.slice(ctx.home.length).replaceAll('\\', '/').replace(/^\/+/, '')
  return safeText(rest === '' ? '~' : `~/${rest}`)
}

/** Folders from the project up to the repository root, project first. */
export function repoFolders(ctx: ScanContext): { folders: string[]; root: string | null; linked: boolean } {
  const folders: string[] = []
  for (let at = ctx.project; ; at = path.dirname(at)) {
    folders.push(at)
    const git = path.join(at, '.git')
    if (ctx.reader.exists(git)) return { folders, root: at, linked: !ctx.reader.isFolder(git) }
    // Never search above the home folder.
    if (normal(ctx, at) === normal(ctx, ctx.home) || path.dirname(at) === at) return { folders: [ctx.project], root: null, linked: false }
  }
}

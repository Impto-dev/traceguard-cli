import * as path from 'node:path'
import { isWindows, type ScanContext } from '../context.ts'
import { own, type Safe } from '../safe.ts'

export interface SecretPlace {
  target: Safe
  /** Reads well after "can read". */
  phrase: Safe
  /** Files that would hold the secret. Only checked for existence, never opened. */
  files: string[]
  folder: string
  present: boolean | null
  /** Hidden from sandboxed Claude Code commands by default. */
  hiddenInClaudeSandbox: boolean
}

/** Places that usually hold secrets. The first three are always listed, the rest only when present. */
export function secretPlaces(ctx: ScanContext): SecretPlace[] {
  const { home, project } = ctx
  const appData = isWindows(ctx) ? (ctx.env.APPDATA ?? path.join(home, 'AppData', 'Roaming')) : path.join(home, '.config')
  const place = (target: string, phrase: string, folder: string, names: string[], hidden = false): SecretPlace => {
    const files = names.map((n) => path.join(folder, n))
    const seen = files.map((f) => ctx.reader.exists(f))
    const found = files.filter((_, i) => seen[i])
    return {
      target: own(target), phrase: own(phrase), folder, hiddenInClaudeSandbox: hidden,
      files: found.length > 0 ? found : files.slice(0, 1),
      present: found.length > 0 ? true : seen.includes(null) ? null : false,
    }
  }
  const all = [
    place('.env', 'read your .env file', project, ['.env', '.env.local', '.env.development', '.env.production']),
    place('~/.ssh', 'read your SSH keys', path.join(home, '.ssh'), ['id_ed25519', 'id_rsa', 'id_ecdsa', 'id_dsa'], true),
    place('~/.aws', 'read your AWS keys', path.join(home, '.aws'), ['credentials'], true),
    place(isWindows(ctx) ? '~/AppData/Roaming/gcloud' : '~/.config/gcloud', 'read your Google Cloud keys', path.join(appData, 'gcloud'), ['application_default_credentials.json', 'credentials.db'], true),
    place('~/.azure', 'read your Azure sign-in', path.join(home, '.azure'), ['msal_token_cache.json', 'msal_token_cache.bin'], true),
    place('~/.kube', 'read your Kubernetes keys', path.join(home, '.kube'), ['config']),
    place(isWindows(ctx) ? '~/AppData/Roaming/GitHub CLI' : '~/.config/gh', 'read your GitHub sign-in', path.join(appData, isWindows(ctx) ? 'GitHub CLI' : 'gh'), ['hosts.yml']),
  ]
  return all.filter((p, i) => i < 3 || p.present === true)
}

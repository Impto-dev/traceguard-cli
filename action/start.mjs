// Runs on GitHub only. It installs the two packages that read settings files, then does the check.
// The command line version and the app never use anything in this folder.
import { execSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
try {
  if (!['jsonc-parser', 'smol-toml'].every((name) => existsSync(new URL(`../node_modules/${name}/package.json`, import.meta.url)))) {
    // The lock file fixes the versions and their fingerprints. No package may run a script.
    execSync('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', { cwd: root, stdio: 'ignore' })
  }
  const { check } = await import('./check.ts')
  process.exitCode = check(process.env, (line) => console.log(line))
} catch (error) {
  // An error's own message could quote a settings file, so only its kind is shown.
  console.log(`::error title=TraceGuard::TraceGuard could not finish the check, so nothing was checked. (${error instanceof Error ? error.name : 'Error'})`)
  process.exitCode = 1
}

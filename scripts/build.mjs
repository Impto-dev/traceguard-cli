// Compiles the CLI and the dashboard, then copies the static files next to them.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const at = (...p) => join(root, ...p)
const tsc = at('node_modules', 'typescript', 'bin', 'tsc')

rmSync(at('dist'), { recursive: true, force: true })
execFileSync(process.execPath, [tsc, '-p', at('tsconfig.build.json')], { stdio: 'inherit', cwd: root })

if (existsSync(at('src', 'dashboard'))) {
  execFileSync(process.execPath, [tsc, '-p', at('tsconfig.dashboard.json')], { stdio: 'inherit', cwd: root })
  const fonts = at('dist', 'dashboard', 'fonts')
  mkdirSync(fonts, { recursive: true })
  for (const file of ['index.html', 'style.css']) cpSync(at('src', 'dashboard', file), at('dist', 'dashboard', file))
  for (const file of ['changes.js', 'model.js', 'safe.js', 'words.js']) cpSync(at('dist', file), at('dist', 'dashboard', file))
  const pkg = at('node_modules', '@fontsource', 'public-sans')
  for (const weight of [400, 500, 600]) {
    const name = `public-sans-latin-${weight}-normal.woff2`
    cpSync(join(pkg, 'files', name), join(fonts, name))
  }
  cpSync(join(pkg, 'LICENSE'), join(fonts, 'PUBLIC-SANS-LICENSE.txt'))
}

// Packs the project, installs it in an empty folder, and runs it on a made-up computer.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'traceguard-package-'))
const npm = (args, cwd) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, encoding: 'utf8' })
if (!process.env.npm_execpath) throw new Error('Run this with: npm run check:package')

try {
  const [{ filename, files }] = Object.values(JSON.parse(npm(['pack', '--json', '--pack-destination', work], root)))
  const odd = files.map((f) => f.path).filter((p) => !/^(dist\/.*\.(js|css|html|woff2)|dist\/dashboard\/fonts\/PUBLIC-SANS-LICENSE\.txt|LICENSE|README\.md|package\.json)$/.test(p))
  if (odd.length) throw new Error(`Unexpected files in the package: ${odd.join(', ')}`)

  const app = join(work, 'app')
  mkdirSync(app)
  writeFileSync(join(app, 'package.json'), '{"private":true}')
  npm(['install', '--no-audit', '--no-fund', '--ignore-scripts', join(work, filename)], app)

  const home = join(work, 'home')
  const project = join(home, 'code', 'app')
  for (const folder of [join(home, '.claude'), join(home, '.aws'), join(project, '.git')]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(home, '.aws', 'credentials'), 'made up')
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Bash(*)'] } }, null, 2))

  const bin = join(app, 'node_modules', '@traceguard', 'cli', 'dist', 'cli.js')
  const shims = readdirSync(join(app, 'node_modules', '.bin'))
  if (!shims.includes('traceguard-cli')) throw new Error('The command was not installed.')
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, ProgramFiles: join(work, 'system'), ProgramData: join(work, 'system') }
  const run = (...args) => spawnSync(process.execPath, [bin, 'scan', '--project', project, ...args], { cwd: app, env, encoding: 'utf8' })
  const text = run()
  if (text.status !== 0 || !text.stdout.replace(/\s+/g, ' ').includes('Claude Code can read your AWS keys, open any website and run any command without asking you.')) throw new Error(`Wrong report:\n${text.stdout}${text.stderr}`)
  if (JSON.parse(run('--json').stdout).schemaVersion !== 1) throw new Error('Wrong JSON.')
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  console.log(`Package ${version} works in an empty folder: ${files.length} files.`)
} finally {
  rmSync(work, { recursive: true, force: true })
}

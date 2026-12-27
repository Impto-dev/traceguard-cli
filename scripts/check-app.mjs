// Tries the packaged file by itself, in an empty folder, on a made-up computer with no Node on PATH.
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
// Elsewhere it also reads fixed folders under /etc or /Library, which could hold real settings.
if (!windows && !process.env.CI) throw new Error('On macOS and Linux this only runs on CI machines.')
const release = join(dirname(fileURLToPath(import.meta.url)), '..', 'release')
const work = realpathSync(mkdtempSync(join(mac ? '/tmp' : tmpdir(), 'traceguard-app-')))
const must = (ok, what) => {
  if (!ok) throw new Error(what)
}
const SECRET = 'sk-ant-api03-madeupvalueF5g6h7'

const alone = join(work, 'alone')
const home = join(work, 'home')
const project = join(home, 'code', 'recipe-box')
for (const folder of [alone, project, join(home, '.claude'), join(home, '.aws')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(home, '.aws', 'credentials'), 'made up')
writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { [project.replaceAll('\\', '/')]: { hasTrustDialogAccepted: true } } }))
writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ env: { KEY: SECRET }, permissions: { defaultMode: 'default', allow: ['Bash(*)'] } }, null, 2))

// The same steps a person takes: copy or unpack the download, then open it.
let program
if (windows) copyFileSync(join(release, 'TraceGuard.exe'), (program = join(alone, 'TraceGuard.exe')))
else if (mac) {
  execFileSync('/usr/bin/ditto', ['-x', '-k', join(release, 'TraceGuard-mac.zip'), alone])
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(alone, 'TraceGuard.app')])
  program = join(alone, 'TraceGuard.app', 'Contents', 'MacOS', 'TraceGuard')
} else {
  execFileSync('tar', ['-xzf', join(release, 'TraceGuard-linux.tar.gz'), '-C', alone])
  program = join(alone, 'TraceGuard')
}
const env = windows
  ? { USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), ProgramFiles: join(work, 'system'), ProgramData: join(work, 'system'), SystemRoot: process.env.SystemRoot, PATH: join(process.env.SystemRoot, 'System32') }
  : { HOME: home, PATH: '/nowhere' }
// Would stop a normal Node from starting. The packaged one must ignore it.
env.NODE_OPTIONS = '--no-such-option'

const snapshot = () => readdirSync(work, { recursive: true, withFileTypes: true }).map((e) => {
  const path = join(e.parentPath, e.name)
  return `${path} ${statSync(path).mtimeMs} ${e.isFile() ? statSync(path).size : ''}`
}).sort().join('\n')

async function start() {
  const child = spawn(program, ['--print-link'], { env, cwd: alone, stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  let errors = ''
  child.stdout.on('data', (d) => (text += d))
  child.stderr.on('data', (d) => (errors += d))
  const ended = new Promise((resolve) => child.once('exit', resolve))
  const limit = AbortSignal.timeout(20000)
  while (!text.includes('\n')) {
    must(!limit.aborted && child.exitCode === null, `It did not start. ${errors}`)
    await new Promise((r) => setTimeout(r, 50))
  }
  const [base, token] = text.trim().split('#')
  const ask = async (path, body) => {
    const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'X-TraceGuard-Token': token, ...(body === undefined ? {} : { Origin: base.slice(0, -1) }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    must(r.ok, `${path} answered ${r.status}`)
    return r.text()
  }
  const soon = async (seconds) => must((await Promise.race([ended, new Promise((r) => setTimeout(r, seconds * 1000, 'late'))])) === 0, 'It did not stop by itself')
  return { child, ask, soon, base, errors: () => errors }
}

// Nothing in the download should say who built it, or where.
const bytes = readFileSync(program)
for (const place of [release.slice(0, -'release'.length - 1), homedir()]) {
  for (const spelling of [place, place.replaceAll('\\', '/'), JSON.stringify(place).slice(1, -1)]) must(!bytes.includes(spelling), 'The file holds a folder name from the computer that built it')
}

const running = []
try {
  const before = snapshot()
  const [a, b] = await Promise.all([start(), start()])
  running.push(a.child, b.child)

  // The first copy: load the page, scan, and quit.
  let seen = ''
  const page = await a.ask('')
  must(page.includes('data-app'), 'The page is wrong')
  for (const file of ['style.css', 'app.js', 'start.js', 'fonts/public-sans-latin-400-normal.woff2']) must((await a.ask(file)).length > 100, `${file} is missing`)
  const licences = await a.ask('licences.txt')
  for (const name of ['TraceGuard', 'Public Sans', 'jsonc-parser', 'smol-toml', 'Node.js', 'OpenSSL']) must(licences.includes(name), `The licence of ${name} is missing`)
  const list = JSON.parse((seen += await a.ask('api/projects')))
  must(list.projects.length === 1 && list.projects[0].path === '~/code/recipe-box', 'It did not find the project')
  const report = await a.ask('api/open', { id: list.projects[0].id })
  seen += report
  must(JSON.parse(report).report.findings.some((f) => f.rule === 2), 'The scan is wrong')
  must(!seen.includes(SECRET), 'A secret was shown')
  await a.ask('api/quit', {})
  await a.soon(5)

  // The second copy: its only tab closes.
  await b.ask('api/tab', { id: 'x', state: 'open' })
  await b.ask('api/tab', { id: 'x', state: 'close' })
  await b.soon(15)
  must(a.errors() + b.errors() === '', 'It printed an error')
  must(snapshot() === before, 'It changed or made a file')
  console.log(`The packaged file works by itself on ${process.platform} ${process.arch}: it opens, scans, quits, and stops after the last tab. Size: ${(statSync(program).size / 1e6).toFixed(1)} MB`)
} finally {
  for (const child of running) if (child.exitCode === null) child.kill()
  await new Promise((r) => setTimeout(r, 300))
  if (existsSync(work)) rmSync(work, { recursive: true, force: true })
}

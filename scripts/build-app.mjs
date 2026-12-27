// Builds the double-click version for this computer's system: node scripts/build-app.mjs
// It puts the bundled code, the page and the licences inside a copy of Node.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// One fixed Node for every build. The fingerprints are from https://nodejs.org/dist/v26.15.1/SHASUMS256.txt
const NODE = '26.15.1'
const ARCHIVES = {
  'win32-x64': ['win-x64.zip', 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e'],
  'darwin-arm64': ['darwin-arm64.tar.gz', '61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515'],
  'linux-x64': ['linux-x64.tar.gz', '1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd'],
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = join(root, 'build')
const out = join(root, 'release')
const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

const { node, licence } = await getNode()
execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' })

// --- One file with all the code ---
const main = join(work, 'main.mjs')
const { metafile } = await build({
  entryPoints: [join(root, 'src', 'app-main.ts')], outfile: main, bundle: true, platform: 'node', target: 'node26', format: 'esm',
  mainFields: ['module', 'main'], metafile: true, logLevel: 'warning', legalComments: 'none', absWorkingDir: root,
})

// --- The page and the licences ---
const page = join(root, 'dist', 'dashboard')
const assets = Object.fromEntries(readdirSync(page, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
  const path = join(e.parentPath, e.name)
  return [relative(page, path).replaceAll('\\', '/'), path]
}))
const packages = [...new Set(Object.keys(metafile.inputs).flatMap((f) => /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(f)?.[1] ?? []))].sort()
const parts = [
  ['TraceGuard', join(root, 'LICENSE')],
  ['Public Sans (font)', join(root, 'node_modules', '@fontsource', 'public-sans', 'LICENSE')],
  ...packages.map((name) => {
    const folder = join(root, 'node_modules', name)
    const file = readdirSync(folder).find((f) => /^licen[cs]e(\.\w+)?$/i.test(f))
    if (!file) throw new Error(`${name} has no licence file`)
    return [name, join(folder, file)]
  }),
  [`Node.js ${NODE}, with the parts it includes`, licence],
]
assets['licences.txt'] = join(work, 'licences.txt')
writeFileSync(assets['licences.txt'], parts.map(([name, file]) => `${'='.repeat(70)}\n${name}\n${'='.repeat(70)}\n\n${readFileSync(file, 'utf8').trim()}\n`).join('\n\n'))

// --- The program ---
mkdirSync(out, { recursive: true })
try {
  // Only what is inside, because an open folder window can hold on to the folder itself.
  for (const name of readdirSync(out)) rmSync(join(out, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
} catch {
  throw new Error('The old file is in use. Close TraceGuard, then build again.')
}
const app = join(out, 'TraceGuard.app')
const program = windows ? join(out, 'TraceGuard.exe') : mac ? join(app, 'Contents', 'MacOS', 'TraceGuard') : join(out, 'TraceGuard')
mkdirSync(dirname(program), { recursive: true })
const config = join(work, 'sea.json')
// "none" stops NODE_OPTIONS on someone's computer from changing how it runs.
// The main path ends up inside the program, so it must not say where this was built.
writeFileSync(config, JSON.stringify({ main: relative(work, main), mainFormat: 'module', output: program, disableExperimentalSEAWarning: true, execArgvExtension: 'none', assets }))
execFileSync(node, ['--build-sea', 'sea.json'], { stdio: ['ignore', 'ignore', 'inherit'], cwd: work })

let download = program
if (windows) hideTerminal(program)
else chmodSync(program, 0o755)
if (mac) {
  // A bare program would open in Terminal. LSUIElement keeps it out of the Dock, where it could never answer.
  writeFileSync(join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>TraceGuard</string>
<key>CFBundleIdentifier</key><string>io.github.impto-dev.traceguard</string>
<key>CFBundleExecutable</key><string>TraceGuard</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>LSUIElement</key><true/>
</dict></plist>
`)
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'inherit' })
  download = join(out, 'TraceGuard-mac.zip')
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, download])
}
if (!windows && !mac) {
  // A download loses the right to run. An archive keeps it.
  download = join(out, 'TraceGuard-linux.tar.gz')
  execFileSync('tar', ['-czf', download, '-C', out, 'TraceGuard'])
}
console.log(`Built ${relative(root, download)}, ${(statSync(download).size / 1e6).toFixed(1)} MB, with Node ${NODE}`)

/** Marks the file as a windowed program. Windows opens a terminal for the other kind. */
function hideTerminal(file) {
  const bytes = readFileSync(file)
  const header = bytes.readUInt32LE(0x3c)
  const subsystem = header + 24 + 68
  if (bytes.toString('latin1', header, header + 4) !== 'PE\0\0' || bytes.readUInt16LE(subsystem) !== 3) throw new Error('This is not the kind of program that was expected')
  bytes.writeUInt16LE(2, subsystem)
  writeFileSync(file, bytes)
}

/** Downloads the fixed Node once, and checks it before using it. */
async function getNode() {
  const [name, expected] = ARCHIVES[`${process.platform}-${process.arch}`] ?? []
  if (!name) throw new Error(`There is no build for ${process.platform} ${process.arch} yet`)
  mkdirSync(work, { recursive: true })
  const archive = join(work, `node-v${NODE}-${name}`)
  if (!existsSync(archive)) {
    const answer = await fetch(`https://nodejs.org/dist/v${NODE}/node-v${NODE}-${name}`)
    if (!answer.ok) throw new Error(`Node could not be downloaded: ${answer.status}`)
    writeFileSync(archive, Buffer.from(await answer.arrayBuffer()))
  }
  if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== expected) {
    rmSync(archive)
    throw new Error('The Node download does not match its fingerprint, so it was deleted')
  }
  const folder = name.replace(/\.(zip|tar\.gz)$/, '')
  const inside = `node-v${NODE}-${folder}`
  const members = [`${inside}/LICENSE`, windows ? `${inside}/node.exe` : `${inside}/bin/node`]
  // Windows has its own tar, which also opens zip files. The one from Git doesn't.
  execFileSync(windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-xf', archive, '-C', work, ...members])
  const [licence, original] = members.map((m) => join(work, m))
  const node = join(work, windows ? 'node.exe' : 'node')
  copyFileSync(original, node)
  return { node, licence }
}

// Writes the notes for a release: the text in .github/release-notes.md, and the SHA-256 of each app file.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const FILES = ['TraceGuard.exe', 'TraceGuard-mac.zip', 'TraceGuard-linux.tar.gz']
const [folder] = process.argv.slice(2)
if (!folder) throw new Error('Run this with the folder that holds the app files.')

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const [first, ...rest] = readFileSync(join(root, '.github', 'release-notes.md'), 'utf8').replaceAll('\r\n', '\n').split('\n')
if (!first.startsWith(`<!-- Notes for ${version}. `)) throw new Error(`.github/release-notes.md isn't about ${version} yet.`)
const sums = FILES.map((file) => `${createHash('sha256').update(readFileSync(join(folder, file))).digest('hex')}  ${file}`)
console.log(`${rest.join('\n').replaceAll('{version}', version).trim()}\n\n\`\`\`\n${sums.join('\n')}\n\`\`\``)

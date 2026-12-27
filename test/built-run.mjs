// Runs the built command on a made-up computer. Started by built.test.ts, with Node's
// own permission limits on, so reading elsewhere, writing or starting anything fails.
import { join } from 'node:path'
import { crashText, main } from '../dist/main.js'

const [root, platform, ...args] = process.argv.slice(2)
try {
  process.exitCode = await main({
    args, home: join(root, 'home'), cwd: join(root, 'home', 'code', 'app'), platform, env: {},
    system: { claude: join(root, 'system', 'claude'), codex: join(root, 'system', 'codex') },
    terminal: false, width: 80,
    out: (t) => process.stdout.write(t), err: (t) => process.stderr.write(t), dashboard: async () => {},
  })
} catch (error) {
  process.stderr.write(crashText(error))
  process.exitCode = 1
}

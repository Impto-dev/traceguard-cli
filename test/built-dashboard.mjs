// Runs the real command as if in a terminal, checks its dashboard, then stops it.
// The command looks for the browser opener in a folder that doesn't exist, so none opens.
// Only this copy changes, because Windows itself needs the real value for networking.
process.env = { ...process.env, SystemRoot: 'C:\\traceguard-no-such-folder' }
process.stdout.isTTY = true
let text = ''
const write = process.stdout.write.bind(process.stdout)
process.stdout.write = (chunk) => ((text += chunk), true)
const done = import('../dist/cli.js')
while (!text.includes('Press Ctrl+C')) await new Promise((r) => setTimeout(r, 20))
const [, base, token] = /Dashboard: (http:\/\/127\.0\.0\.1:\d+\/)#(\S+)/.exec(text)
const ask = async (headers) => (await fetch(`${base}api/report`, { headers })).status
const answers = [await ask({}), await ask({ 'X-TraceGuard-Token': token })]
process.emit('SIGINT')
await done
const stopped = await fetch(base).then(() => false, () => true)
write(JSON.stringify({ answers, stopped, said: text.includes('TraceGuard has stopped.') }))

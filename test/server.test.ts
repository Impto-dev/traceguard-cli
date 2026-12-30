import assert from 'node:assert/strict'
import { request } from 'node:http'
import { createConnection } from 'node:net'
import { networkInterfaces } from 'node:os'
import { after, before, test } from 'node:test'
import { browserCommand } from '../src/browser.ts'
import type { Report } from '../src/model.ts'
import { scan, scanTimeline, scanUsed } from '../src/scan.ts'
import { startServer, TOKEN_HEADER, type Dashboard } from '../src/server.ts'
import { leaked, leakSamples } from './leaks.ts'
import { machine, samples } from './samples.ts'

let server: Dashboard
let scans = 0
const { context } = machine(samples.claudeRisky)
before(async () => {
  server = await startServer({ report: scan(context), rescan: () => (scans++, scan(context)), used: () => scanUsed(context), timeline: () => scanTimeline(context) })
})
after(() => server.close())

interface Answer {
  status: number
  headers: Record<string, unknown>
  body: string
}
const call = (path: string, headers: Record<string, string> = {}, method = 'GET', to = server): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: to.port, path, method, headers }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d)).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
    })
    req.on('error', reject).end()
  })
const good = () => ({ [TOKEN_HEADER]: server.token })

test('it listens on 127.0.0.1 and nowhere else', async () => {
  assert.equal(server.address, '127.0.0.1')
  const others = Object.values(networkInterfaces()).flat().filter((i) => i && !i.internal && i.family === 'IPv4').map((i) => i!.address)
  const open = await Promise.all([...others, '::1'].map((address) => new Promise((resolve) => {
    const socket = createConnection({ host: address, port: server.port, timeout: 500 })
    socket.on('connect', () => (socket.destroy(), resolve(address))).on('error', () => resolve(null)).on('timeout', () => (socket.destroy(), resolve(null)))
  })))
  assert.deepEqual(open.filter(Boolean), [])
})

test('many servers at once all get a port that browsers accept', async () => {
  const all = await Promise.all(Array.from({ length: 40 }, () => startServer({ report: scan(context), rescan: () => scan(context), used: () => scanUsed(context), timeline: () => scanTimeline(context) })))
  assert.ok(all.every((s) => s.port >= 49152))
  assert.equal(new Set(all.map((s) => s.port)).size, 40)
  await Promise.all(all.map((s) => s.close()))
})

test('the port and token differ each time', async () => {
  const other = await startServer({ report: scan(context), rescan: () => scan(context), used: () => scanUsed(context), timeline: () => scanTimeline(context) })
  assert.notEqual(other.port, server.port)
  assert.notEqual(other.token, server.token)
  assert.ok(other.token.length >= 43)
  assert.equal((await call('/api/report', { [TOKEN_HEADER]: server.token }, 'GET', other)).status, 401)
  await other.close()
})

test('data needs the right token, host and origin', async () => {
  const ok = await call('/api/report', good())
  assert.equal(ok.status, 200)
  assert.equal((JSON.parse(ok.body) as Report).schemaVersion, 1)
  const refused: [string, number, Record<string, string>][] = [
    ['no token', 401, {}],
    ['wrong token', 401, { [TOKEN_HEADER]: 'x'.repeat(43) }],
    ['short token', 401, { [TOKEN_HEADER]: 'x' }],
    ['wrong host', 403, { ...good(), Host: 'evil.example.com' }],
    ['wrong port in the host', 403, { ...good(), Host: '127.0.0.1:1' }],
    ['localhost as the host', 403, { ...good(), Host: `localhost:${server.port}` }],
    ['wrong origin', 403, { ...good(), Origin: 'https://evil.example.com' }],
    ['no origin', 403, { ...good(), Origin: 'null' }],
    ['another site', 403, { ...good(), 'Sec-Fetch-Site': 'cross-site' }],
  ]
  for (const path of ['/api/report', '/api/scan', '/api/alive']) {
    for (const [what, status, headers] of refused) {
      const r = await call(path, headers, path === '/api/scan' ? 'POST' : 'GET')
      assert.equal(r.status, status, `${what} on ${path}`)
      assert.doesNotMatch(r.body, /grants|Claude/)
    }
  }
  assert.equal(scans, 0)
  assert.equal((await call(`/api/report?token=${server.token}`)).status, 401)
})

test('wrong hosts and other sites cannot load the page either', async () => {
  assert.equal((await call('/', { Host: 'evil.example.com' })).status, 403)
  assert.equal((await call('/app.js', { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  assert.equal((await call('/', { 'Sec-Fetch-Site': 'none' })).status, 200)
})

test('scanning again needs POST', async () => {
  assert.equal((await call('/api/scan', good())).status, 404)
  assert.equal(scans, 0)
  assert.equal((await call('/api/scan', { ...good(), Origin: `http://127.0.0.1:${server.port}` }, 'POST')).status, 200)
  assert.equal(scans, 1)
})

test('only the listed files are served, with strict headers', async () => {
  for (const path of ['/../package.json', '/..%2fpackage.json', '/__proto__', '/constructor', '/index.html/..', '/api', '//', '/fonts/']) assert.equal((await call(path, good())).status, 404, path)
  const page = await call('/')
  assert.match(String(page.headers['content-security-policy']), /default-src 'none'.*frame-ancestors 'none'/)
  assert.doesNotMatch(String(page.headers['content-security-policy']), /unsafe|https?:/)
  assert.equal(page.headers['access-control-allow-origin'], undefined)
  assert.equal(page.headers['cache-control'], 'no-store')
  assert.equal(page.headers['x-content-type-options'], 'nosniff')
  assert.doesNotMatch(page.body, /https?:\/\//)
  assert.doesNotMatch(page.body, new RegExp(server.token))
})

test('no secret leaves through the server', async () => {
  for (const { sample, secrets } of leakSamples('C:/nope/marker')) {
    const m = machine({ ...sample, platform: 'linux' })
    const s = await startServer({ report: scan(m.context), rescan: () => scan(m.context), used: () => scanUsed(m.context), timeline: () => scanTimeline(m.context) })
    const headers = { [TOKEN_HEADER]: s.token }
    const all = [await call('/api/report', headers, 'GET', s), await call('/api/scan', headers, 'POST', s)]
    assert.deepEqual(leaked(JSON.stringify(all), secrets), [])
    await s.close()
  }
})

test('a failed scan says nothing about why', async () => {
  const s = await startServer({ report: scan(context), rescan: () => { throw new Error('secret text from a file') }, used: () => { throw new Error('secret text from a file') }, timeline: () => { throw new Error('secret text from a file') } })
  const r = await call('/api/scan', { [TOKEN_HEADER]: s.token }, 'POST', s)
  assert.deepEqual([r.status, r.body], [500, '{"error":"The scan failed."}'])
  await s.close()
})

test('only the default browser is ever started, by its full path', () => {
  assert.deepEqual(browserCommand('http://127.0.0.1:1/#t', 'win32', { SystemRoot: 'C:\\Windows' }), ['C:\\Windows\\System32\\rundll32.exe', ['url.dll,FileProtocolHandler', 'http://127.0.0.1:1/#t']])
  assert.equal(browserCommand('u', 'darwin', {})[0], '/usr/bin/open')
  assert.equal(browserCommand('u', 'linux', {})[0], '/usr/bin/xdg-open')
})

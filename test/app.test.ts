// The version opened by double-clicking: which projects it lists, and what its server accepts.
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { makeApp, type App } from '../src/app.ts'
import { Lifetime } from '../src/lifetime.ts'
import { findProjects } from '../src/projects.ts'
import { startServer, TOKEN_HEADER, type Dashboard } from '../src/server.ts'
import { appMachine } from './app-samples.ts'
import { leaked } from './leaks.ts'

interface Answer { status: number; body: string }
const send = (server: Dashboard, path: string, { method = 'POST', body = '', headers = {} }: { method?: string; body?: string; headers?: Record<string, string | undefined> } = {}): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const all = { [TOKEN_HEADER]: server.token, ...(method === 'POST' ? { Origin: `http://127.0.0.1:${server.port}` } : {}), ...headers }
    const req = request({ host: '127.0.0.1', port: server.port, path, method, headers: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as Record<string, string> }, (res) => {
      let text = ''
      res.on('data', (d) => (text += d)).on('end', () => resolve({ status: res.statusCode!, body: text }))
    })
    req.on('error', reject).end(body)
  })
async function serve(app: App, run: (s: Dashboard) => Promise<void>) {
  const server = await startServer({ app })
  try {
    await run(server)
  } finally {
    await server.close()
  }
}
const files = (root: string) => readdirSync(root, { recursive: true, withFileTypes: true }).map((e) => {
  const p = join(e.parentPath, e.name)
  return `${p} ${statSync(p).mtimeMs} ${e.isFile() ? readFileSync(p, 'hex') : ''}`
}).sort()

test('it lists the projects both agents know, once each, and hides paths with a secret', () => {
  const m = appMachine()
  const found = findProjects(m.base)
  assert.deepEqual(found.projects.map((p) => [p.name, p.path, p.agents]), [
    ['garden-planner', '~/code/garden-planner', ['claude-code']],
    ['invoice-helper', '~/work/invoice-helper', ['codex']],
    ['recipe-box', '~/code/recipe-box', ['claude-code', 'codex']],
  ])
  assert.equal(found.hidden, 1)
  assert.deepEqual(found.unread, [])
})

test('listing reads only the two settings files', () => {
  const m = appMachine()
  const read: string[] = []
  const reader = m.base.reader
  const original = reader.read.bind(reader)
  reader.read = (p) => (read.push(p), original(p))
  reader.isFolder = reader.exists = reader.list = () => assert.fail('looked at something else')
  findProjects(m.base)
  assert.deepEqual(read, [join(m.base.home, '.claude.json'), join(m.base.home, '.codex', 'config.toml')])
})

test('a broken settings file is named, and the other still counts', () => {
  const m = appMachine()
  writeFileSync(join(m.base.home, '.claude.json'), '{ "projects": { "sk-ant-api03-brokenvalue99": ')
  const found = findProjects(m.base)
  assert.deepEqual(found.unread, ['~/.claude.json'])
  assert.deepEqual(found.projects.map((p) => p.name), ['invoice-helper', 'recipe-box'])
})

test('nothing is scanned until a project is picked', async () => {
  const m = appMachine()
  let opened = 0
  const app = makeApp(m.base, new Lifetime(() => {}))
  const { isFolder } = m.base.reader
  m.base.reader.isFolder = (p) => (opened++, isFolder.call(m.base.reader, p))
  await serve(app, async (s) => {
    assert.equal((await send(s, '/', { method: 'GET' })).status, 200)
    const list = JSON.parse((await send(s, '/api/projects', { method: 'GET' })).body)
    assert.equal(opened, 0)
    const picked = JSON.parse((await send(s, '/api/open', { body: JSON.stringify({ id: list.projects[2].id }) })).body)
    assert.equal(picked.report.project, '~/code/recipe-box')
    assert.ok(picked.report.findings.length > 0)
    assert.equal(picked.id, list.projects[2].id)
  })
})

test('a pasted folder: quotes, ~ and spaces are fine', async () => {
  const m = appMachine()
  const folder = join(m.base.home, 'code', 'recipe-box')
  await serve(makeApp(m.base, new Lifetime(() => {})), async (s) => {
    const ids = new Set<string>()
    for (const path of [folder, `"${folder}"`, `  ${folder}  `, '~/code/recipe-box']) {
      const r = await send(s, '/api/open', { body: JSON.stringify({ path }) })
      assert.equal(r.status, 200, path)
      const { id, report } = JSON.parse(r.body)
      assert.equal(report.project, '~/code/recipe-box')
      ids.add(id)
    }
    assert.equal(ids.size, 1)
  })
})

test('bad paths and bad requests get a plain message that never repeats them', async () => {
  const m = appMachine()
  const file = join(m.base.home, '.claude.json')
  const cases: [unknown, RegExp][] = [
    [{ path: join(m.base.home, 'zebra-missing') }, /That folder doesn't exist\. Check the path and try again\./],
    [{ path: file }, /That is a file, not a folder/],
    [{ path: '' }, /Paste a folder path first/],
    [{ path: 'zebra/relative' }, /Paste the full path/],
    [{ path: '../zebra' }, /Paste the full path/],
    [{ path: '\\\\zebra-host\\share' }, /another computer/],
    [{ path: '//zebra-host/share' }, /another computer/],
    [{ path: '\\\\?\\C:\\zebra' }, /another computer/],
    [{ path: '\\/zebra-host/share' }, /another computer/],
    [{ path: `${join(m.base.home, 'zebra')}\u0000x` }, /doesn't exist/],
    [{ path: `${join(m.base.home, 'zebra')} & calc.exe` }, /doesn't exist/],
    [{ id: 'zebra' }, /Pick it from the list again/],
    [{ path: 42 }, /Paste a folder path first/],
    [[], /Paste a folder path first/],
    [null, /Paste a folder path first/],
  ]
  await serve(makeApp(m.base, new Lifetime(() => {})), async (s) => {
    for (const [body, message] of cases) {
      const r = await send(s, '/api/open', { body: JSON.stringify(body) })
      assert.equal(r.status, 400, JSON.stringify(body))
      assert.match(JSON.parse(r.body).error, message, JSON.stringify(body))
      assert.doesNotMatch(r.body, /zebra|calc/)
    }
    assert.equal((await send(s, '/api/open', { body: '{ not json zebra' })).status, 400)
    assert.equal((await send(s, '/api/open', { body: 'x'.repeat(70_000) }).catch(() => ({ status: 413 }))).status, 413)
  })
})

test('a computer on the network is never contacted', async () => {
  const m = appMachine()
  const touched: string[] = []
  for (const name of ['isFolder', 'exists'] as const) {
    const original = m.base.reader[name].bind(m.base.reader) as (p: string) => boolean
    m.base.reader[name] = ((p: string) => (touched.push(p), original(p))) as never
  }
  await serve(makeApp(m.base, new Lifetime(() => {})), async (s) => {
    for (const path of ['\\\\host\\share', '//host/share', '"\\\\host\\share"', '\\\\.\\pipe\\x', '/\\host\\share']) assert.equal((await send(s, '/api/open', { body: JSON.stringify({ path }) })).status, 400)
  })
  assert.deepEqual(touched, [])
})

test('every request needs the right token, host and origin, and changes need POST', async () => {
  const m = appMachine()
  let scans = 0
  let stops = 0
  const { isFolder } = m.base.reader
  m.base.reader.isFolder = (p) => (scans++, isFolder.call(m.base.reader, p))
  const body = JSON.stringify({ path: join(m.base.home, 'code', 'recipe-box') })
  await serve(makeApp(m.base, new Lifetime(() => stops++)), async (s) => {
    const refused: [string, number, Record<string, string | undefined>][] = [
      ['no token', 401, { [TOKEN_HEADER]: undefined }],
      ['wrong token', 401, { [TOKEN_HEADER]: 'x'.repeat(43) }],
      ['wrong host', 403, { Host: 'evil.example.com' }],
      ['localhost', 403, { Host: `localhost:${s.port}` }],
      ['wrong origin', 403, { Origin: 'https://evil.example.com' }],
      ['null origin', 403, { Origin: 'null' }],
      ['another site', 403, { 'Sec-Fetch-Site': 'cross-site' }],
    ]
    for (const [path, method] of [['/api/projects', 'GET'], ['/api/open', 'POST'], ['/api/tab', 'POST'], ['/api/quit', 'POST']] as const) {
      for (const [what, status, headers] of refused) {
        const r = await send(s, path, { method, body: method === 'POST' ? body : '', headers })
        assert.equal(r.status, status, `${what} on ${path}`)
        assert.doesNotMatch(r.body, /recipe|garden/)
      }
    }
    assert.equal((await send(s, '/api/open', { body, headers: { Origin: undefined } })).status, 403)
    assert.equal((await send(s, '/api/quit', { headers: { Origin: undefined } })).status, 403)
    assert.equal((await send(s, '/api/quit', { method: 'GET' })).status, 404)
    assert.equal((await send(s, '/api/tab', { body: '{"id":"a","state":"zebra"}' })).status, 400)
    assert.equal((await send(s, '/api/open', { method: 'GET' })).status, 404)
    assert.equal((await send(s, '/api/projects')).status, 404)
    // The command line version's own addresses don't exist here.
    assert.equal((await send(s, '/api/report', { method: 'GET' })).status, 404)
    assert.equal((await send(s, '/api/scan')).status, 404)
  })
  assert.deepEqual([scans, stops], [0, 0])
})

test('no secret leaves, no file changes', async () => {
  const m = appMachine()
  mkdirSync(join(m.base.home, 'x', 'ghp_9q2w8e7r6t5y4u3i1o0p'), { recursive: true })
  const before = files(m.root)
  await serve(makeApp(m.base, new Lifetime(() => {})), async (s) => {
    const all = [await send(s, '/api/projects', { method: 'GET' })]
    for (const p of JSON.parse(all[0]!.body).projects) all.push(await send(s, '/api/open', { body: JSON.stringify({ id: p.id }) }))
    all.push(await send(s, '/api/open', { body: JSON.stringify({ path: '~/x/ghp_9q2w8e7r6t5y4u3i1o0p' }) }))
    assert.equal(all.at(-1)!.status, 200)
    assert.deepEqual(leaked(JSON.stringify(all), { ...m.secrets, pasted: 'ghp_9q2w8e7r6t5y4u3i1o0p' }), [])
  })
  assert.deepEqual(files(m.root), before)
})

test('a scan that breaks says so without saying why', async () => {
  const m = appMachine()
  const app = makeApp(m.base, new Lifetime(() => {}))
  m.base.reader.list = () => { throw new Error('zebra secret') }
  await serve(app, async (s) => {
    const r = await send(s, '/api/open', { body: JSON.stringify({ path: '~/code/recipe-box' }) })
    assert.deepEqual([r.status, r.body], [500, '{"error":"The scan failed."}'])
  })
})

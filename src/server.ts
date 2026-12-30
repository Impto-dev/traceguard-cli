// Serves the dashboard to this computer only.
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import type { App } from './app.ts'
import type { Report, Timeline } from './model.ts'

export const TOKEN_HEADER = 'x-traceguard-token'

const FILES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/access.js': ['access.js', 'text/javascript; charset=utf-8'],
  '/changed.js': ['changed.js', 'text/javascript; charset=utf-8'],
  // Shared with the command line, so the build copies them next to the page.
  '/changes.js': ['changes.js', 'text/javascript; charset=utf-8'],
  '/model.js': ['model.js', 'text/javascript; charset=utf-8'],
  '/safe.js': ['safe.js', 'text/javascript; charset=utf-8'],
  '/words.js': ['words.js', 'text/javascript; charset=utf-8'],
  '/dom.js': ['dom.js', 'text/javascript; charset=utf-8'],
  '/used.js': ['used.js', 'text/javascript; charset=utf-8'],
  '/timeline.js': ['timeline.js', 'text/javascript; charset=utf-8'],
  '/start.js': ['start.js', 'text/javascript; charset=utf-8'],
  '/view.js': ['view.js', 'text/javascript; charset=utf-8'],
  '/fonts/public-sans-latin-400-normal.woff2': ['fonts/public-sans-latin-400-normal.woff2', 'font/woff2'],
  '/fonts/public-sans-latin-500-normal.woff2': ['fonts/public-sans-latin-500-normal.woff2', 'font/woff2'],
  '/fonts/public-sans-latin-600-normal.woff2': ['fonts/public-sans-latin-600-normal.woff2', 'font/woff2'],
}

/** Only in the packaged version, which has other people's code inside it. */
const LICENCES: [string, string] = ['licences.txt', 'text/plain; charset=utf-8']

const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
}

export interface Dashboard {
  /** Holds the session token after the #, which browsers never send to a server. */
  url: string
  port: number
  token: string
  address: string
  close(): Promise<void>
}

/** The command line version has one report. The double-click version picks projects on the page. */
export type Serving = { report: Report; rescan: () => Report; used: () => Report; timeline: () => Timeline; app?: undefined } | { app: App }

/** Reads a page file. The packaged version keeps them inside itself. */
export type Asset = (name: string) => Buffer

const fromDisk: Asset = (name) => readFileSync(fileURLToPath(new URL(`./dashboard/${name}`, import.meta.url)))
/** Far more than a folder path needs. */
const MAX_BODY = 64 * 1024

export async function startServer(serving: Serving, asset: Asset = fromDisk): Promise<Dashboard> {
  let current = serving.app ? null : serving.report
  const token = randomBytes(32).toString('base64url')
  let host = ''

  const server = createServer((req, res) => {
    const send = (status: number, type: string, body: string | Buffer) => res.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) }).end(req.method === 'HEAD' ? undefined : body)
    const json = (status: number, value: unknown) => send(status, 'application/json; charset=utf-8', JSON.stringify(value))
    // Error messages could quote a file, so they stay out of the answer.
    const failed = () => json(500, { error: 'The scan failed.' })
    try {
      respond(req, res, send, json, failed)
    } catch {
      failed()
    }
  })

  function respond(req: IncomingMessage, res: ServerResponse, send: (s: number, t: string, b: string | Buffer) => void, json: (s: number, v: unknown) => void, failed: () => void): void {
    // A page on another site can make the browser call this address. The Host and Origin give it away.
    if (req.headers.host !== host) return json(403, { error: 'Wrong host.' })
    if (req.headers.origin !== undefined && req.headers.origin !== `http://${host}`) return json(403, { error: 'Wrong origin.' })
    const site = req.headers['sec-fetch-site']
    const path = req.url ?? ''
    if (site !== undefined && site !== 'same-origin' && !(site === 'none' && !path.startsWith('/api/'))) return json(403, { error: 'Wrong origin.' })

    if (!path.startsWith('/api/')) {
      const file = serving.app && path === '/licences.txt' ? LICENCES : Object.hasOwn(FILES, path) ? FILES[path] : undefined
      if (!file) return json(404, { error: 'Not found.' })
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'Not allowed.' })
      const body = asset(file[0])
      // Tells the page which version it is, before any of its code runs.
      return send(200, file[1], serving.app && path === '/' ? body.toString('utf8').replace('<html ', '<html data-app ') : body)
    }
    if (!sameToken(req.headers[TOKEN_HEADER], token)) return json(401, { error: 'Wrong or missing token.' })
    if (serving.app) {
      const { app } = serving
      const answer = (body: string) => {
        const a = app.respond(`${req.method} ${path}`, body)
        if (a) {
          if (a.after) res.once('close', a.after)
          json(a.status, a.value)
        }
        else json(404, { error: 'Not found.' })
      }
      if (req.method !== 'POST') return answer('')
      // Browsers always say where a POST comes from.
      if (req.headers.origin === undefined) return json(403, { error: 'Wrong origin.' })
      const parts: Buffer[] = []
      let size = 0
      req.on('data', (part: Buffer) => {
        size += part.length
        if (size <= MAX_BODY) parts.push(part)
        else if (!res.headersSent) {
          res.setHeader('Connection', 'close')
          json(413, { error: 'That is too long.' })
        }
      })
      req.on('end', () => {
        if (res.headersSent) return
        try {
          answer(Buffer.concat(parts).toString('utf8'))
        } catch {
          failed()
        }
      })
      return
    }
    if (path === '/api/report' && req.method === 'GET') return json(200, current)
    if (path === '/api/alive' && req.method === 'GET') return json(200, { ok: true })
    if (path === '/api/scan' && req.method === 'POST') return json(200, (current = serving.rescan()))
    // Reads past sessions, so the page only asks after someone presses the button.
    if (path === '/api/used' && req.method === 'POST') {
      const answer = serving.used()
      const { used: _, ...report } = answer
      current = report
      return json(200, answer)
    }
    if (path === '/api/timeline' && req.method === 'POST') return json(200, serving.timeline())
    json(404, { error: 'Not found.' })
  }

  const listen = (port: number) =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen({ host: '127.0.0.1', port, exclusive: true }, () => (server.off('error', reject), resolve()))
    })
  for (let tries = 1; ; tries++) {
    try {
      await listen(pickPort())
      break
    } catch (error) {
      // Taken or reserved by the system. Another random one will do.
      server.removeAllListeners('error')
      if (tries === 50) throw error
    }
  }
  const { port, address } = server.address() as AddressInfo
  host = `127.0.0.1:${port}`
  return {
    url: `http://${host}/#${token}`, port, token, address,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

/**
 * A random high port. The system's own choice can be one that browsers refuse to open,
 * such as 6000 or 6667. Those are all far below this range.
 */
export const pickPort = () => randomInt(49152, 65536)

function sameToken(given: string | string[] | undefined, token: string): boolean {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

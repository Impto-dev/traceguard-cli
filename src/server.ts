// Serves the dashboard to this computer only.
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import type { Report } from './model.ts'

export const TOKEN_HEADER = 'x-traceguard-token'

const FILES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/access.js': ['access.js', 'text/javascript; charset=utf-8'],
  '/dom.js': ['dom.js', 'text/javascript; charset=utf-8'],
  '/view.js': ['view.js', 'text/javascript; charset=utf-8'],
  '/fonts/public-sans-latin-400-normal.woff2': ['fonts/public-sans-latin-400-normal.woff2', 'font/woff2'],
  '/fonts/public-sans-latin-500-normal.woff2': ['fonts/public-sans-latin-500-normal.woff2', 'font/woff2'],
  '/fonts/public-sans-latin-600-normal.woff2': ['fonts/public-sans-latin-600-normal.woff2', 'font/woff2'],
}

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

export async function startServer({ report, rescan }: { report: Report; rescan: () => Report }): Promise<Dashboard> {
  let current = report
  const token = randomBytes(32).toString('base64url')
  const folder = new URL('./dashboard/', import.meta.url)
  let host = ''

  const server = createServer((req, res) => {
    const send = (status: number, type: string, body: string | Buffer) => res.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) }).end(req.method === 'HEAD' ? undefined : body)
    const json = (status: number, value: unknown) => send(status, 'application/json; charset=utf-8', JSON.stringify(value))
    try {
      respond(req, res, send, json)
    } catch {
      // Error messages could quote a file, so they stay out of the answer.
      json(500, { error: 'The scan failed.' })
    }
  })

  function respond(req: IncomingMessage, _res: ServerResponse, send: (s: number, t: string, b: string | Buffer) => void, json: (s: number, v: unknown) => void): void {
    // A page on another site can make the browser call this address. The Host and Origin give it away.
    if (req.headers.host !== host) return json(403, { error: 'Wrong host.' })
    if (req.headers.origin !== undefined && req.headers.origin !== `http://${host}`) return json(403, { error: 'Wrong origin.' })
    const site = req.headers['sec-fetch-site']
    const path = req.url ?? ''
    if (site !== undefined && site !== 'same-origin' && !(site === 'none' && !path.startsWith('/api/'))) return json(403, { error: 'Wrong origin.' })

    if (!path.startsWith('/api/')) {
      const file = Object.hasOwn(FILES, path) ? FILES[path] : undefined
      if (!file) return json(404, { error: 'Not found.' })
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'Not allowed.' })
      return send(200, file[1], readFileSync(fileURLToPath(new URL(file[0], folder))))
    }
    if (!sameToken(req.headers[TOKEN_HEADER], token)) return json(401, { error: 'Wrong or missing token.' })
    if (path === '/api/report' && req.method === 'GET') return json(200, current)
    if (path === '/api/alive' && req.method === 'GET') return json(200, { ok: true })
    if (path === '/api/scan' && req.method === 'POST') return json(200, (current = rescan()))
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

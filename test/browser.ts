// Opens the built dashboard in an installed Chrome or Edge.
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { existsSync } from 'node:fs'
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core'
import type { Report } from '../src/model.ts'
import { scan } from '../src/scan.ts'
import type { Dashboard, startServer as Start } from '../src/server.ts'
import { machine, type Sample } from './samples.ts'

const built = new URL('../dist/server.js', import.meta.url)
if (!existsSync(built)) throw new Error('Run npm run build first')
const { startServer } = (await import(built.href)) as { startServer: typeof Start }

export async function launch(): Promise<Browser> {
  for (const channel of ['chrome', 'msedge', 'chromium']) {
    try {
      return await chromium.launch({ channel })
    } catch {
      // Try the next browser.
    }
  }
  throw new Error('These tests need Chrome or Edge installed.')
}

export interface Opened {
  page: Page
  server: Dashboard
  /** Requests that left this computer, and anything the page complained about. */
  trouble: string[]
  close(): Promise<void>
}

const running = new Set<Dashboard>()
/** A failed test can leave its server running, which would keep the whole run alive. */
export const closeAll = () => Promise.all([...running].map((s) => s.close()))

export async function open(browser: Browser, sample: Sample, options: BrowserContextOptions = {}, rescan?: () => Report): Promise<Opened> {
  const { context } = machine({ platform: 'linux', ...sample })
  const server = await startServer({ report: scan(context), rescan: rescan ?? (() => scan(context)) })
  running.add(server)
  const trouble: string[] = []
  const view = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options })
  // Shared CI machines can be slow. This only delays a real failure.
  view.setDefaultTimeout(20000)
  const page = await view.newPage()
  page.on('request', (r) => {
    if (!r.url().startsWith(`http://127.0.0.1:${server.port}/`) && !r.url().startsWith('data:')) trouble.push(`request to ${r.url()}`)
  })
  page.on('pageerror', (e) => trouble.push(`error: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) trouble.push(`console: ${m.text()}`)
  })
  await page.goto(server.url)
  await page.waitForFunction(() => document.querySelector('#scope')?.textContent !== 'Reading your settings…')
  await page.evaluate(() => document.fonts.ready)
  return { page, server, trouble, close: async () => (await view.close(), await server.close()) }
}

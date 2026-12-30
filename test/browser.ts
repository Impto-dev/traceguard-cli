// Opens the built dashboard in an installed Chrome or Edge.
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { existsSync } from 'node:fs'
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core'
import type { AppBase, makeApp as Make } from '../src/app.ts'
import type { ScanContext } from '../src/context.ts'
import { Lifetime } from '../src/lifetime.ts'
import type { Report } from '../src/model.ts'
import { scan, scanTimeline, scanUsed } from '../src/scan.ts'
import type { Dashboard, startServer as Start } from '../src/server.ts'
import { machine, type Sample } from './samples.ts'

const built = new URL('../dist/server.js', import.meta.url)
if (!existsSync(built)) throw new Error('Run npm run build first')
const { startServer } = (await import(built.href)) as { startServer: typeof Start }
const { makeApp } = (await import(new URL('../dist/app.js', import.meta.url).href)) as { makeApp: typeof Make }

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

export async function open(browser: Browser, sample: Sample, options: BrowserContextOptions = {}, rescan?: () => Report, prepare?: (context: ScanContext) => void): Promise<Opened> {
  const { context } = machine({ platform: 'linux', ...sample })
  prepare?.(context)
  const server = await startServer({ report: scan(context), rescan: rescan ?? (() => scan(context)), used: () => scanUsed(context), timeline: () => scanTimeline(context) })
  return show(browser, server, options)
}

/** Opens the double-click version on a made-up computer. */
export const openApp = async (browser: Browser, base: AppBase, options: BrowserContextOptions = {}, life = new Lifetime(() => {})) => show(browser, await startServer({ app: makeApp(base, life) }), options)

async function show(browser: Browser, server: Dashboard, options: BrowserContextOptions): Promise<Opened> {
  running.add(server)
  const trouble: string[] = []
  const view = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options })
  // Shared CI machines can be slow. This only delays a real failure.
  view.setDefaultTimeout(20000)
  const page = await view.newPage()
  page.on('request', (r) => {
    if (!r.url().startsWith(`http://127.0.0.1:${server.port}/`) && !/^(data:|blob:http:\/\/127\.0\.0\.1:)/.test(r.url())) trouble.push(`request to ${r.url()}`)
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

/** Text whose contrast with what is behind it is below 4.5 to 1. */
export const faint = (page: Page) =>
  page.evaluate(() => {
    const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number)
    const light = (c: number[]) => {
      const [r, g, b] = c.slice(0, 3).map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number]
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const out: string[] = []
    for (const e of document.querySelectorAll<HTMLElement>('body *')) {
      if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) || !e.checkVisibility() || e.closest('.unseen')) continue
      let back = [255, 255, 255]
      for (let at: HTMLElement | null = e; at; at = at.parentElement) {
        const c = rgb(getComputedStyle(at).backgroundColor)
        if (c.length === 3 || c[3]! > 0) {
          back = c
          break
        }
      }
      const [a, b] = [light(rgb(getComputedStyle(e).color)), light(back)].sort((x, y) => y - x) as [number, number]
      if ((a + 0.05) / (b + 0.05) < 4.5) out.push(`${e.tagName} ${e.textContent!.slice(0, 30)}`)
    }
    return out
  })
export const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)

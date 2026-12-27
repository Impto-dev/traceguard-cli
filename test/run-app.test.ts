// The whole double-click version with a real browser: when it stops, and when it doesn't.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { Browser } from 'playwright-core'
import type { runApp as Run } from '../src/run-app.ts'
import { LIMITS } from '../src/lifetime.ts'
import { appMachine } from './app-samples.ts'
import { launch } from './browser.ts'

const { runApp } = (await import(new URL('../dist/run-app.js', import.meta.url).href)) as { runApp: typeof Run }
let browser: Browser
before(async () => {
  browser = await launch()
})
after(() => browser.close())
const sleep = (seconds: number) => new Promise((r) => setTimeout(r, seconds * 1000))

async function begin() {
  let stopped = false
  let url = ''
  const done = runApp(appMachine().base, (u) => (url = u)).then(() => (stopped = true))
  while (!url) await sleep(0.01)
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(url)
  await page.waitForSelector('.project')
  return { url, context, page, done, stopped: () => stopped, answers: () => fetch(url.split('#')[0]!).then(() => true, () => false) }
}

describe('Stopping', { concurrency: 5 }, () => {
  test('Quit stops it, says so, and other tabs notice', async () => {
    const a = await begin()
    const other = await a.context.newPage()
    await other.goto(a.url)
    await other.waitForSelector('.project')
    await a.page.click('#quit')
    await a.page.waitForFunction(() => document.querySelector('h1')!.textContent === 'TraceGuard has stopped.')
    assert.match(await a.page.innerText('body'), /You can close this tab\./)
    assert.equal(await a.page.locator('header button:visible').count(), 0)
    await a.done
    assert.equal(await a.answers(), false)
    await other.waitForSelector('#notice:not([hidden])')
    assert.match(await other.innerText('#notice'), /TraceGuard has stopped\. Open it again/)
    await a.context.close()
  })

  test('closing one of two tabs keeps it, closing the last stops it', async () => {
    const a = await begin()
    const other = await a.context.newPage()
    await other.goto(a.url)
    await other.waitForSelector('.project')
    await a.page.close({ runBeforeUnload: true })
    await sleep(LIMITS.closed + 3)
    assert.equal(a.stopped(), false)
    const from = Date.now()
    await other.close({ runBeforeUnload: true })
    await a.done
    assert.ok(Date.now() - from < (LIMITS.closed + 5) * 1000)
    assert.equal(await a.answers(), false)
    await a.context.close()
  })

  test('refreshing does not stop it', async () => {
    const a = await begin()
    for (let i = 0; i < 3; i++) {
      await a.page.reload()
      await a.page.waitForSelector('.project')
    }
    await sleep(LIMITS.closed + 3)
    assert.equal(a.stopped(), false)
    await a.page.click('#quit')
    await a.done
    await a.context.close()
  })

  test('a frozen tab does not stop it, and works when it wakes', async () => {
    const a = await begin()
    const devtools = await a.context.newCDPSession(a.page)
    await devtools.send('Page.setWebLifecycleState', { state: 'frozen' })
    await sleep(LIMITS.closed + 5)
    assert.equal(a.stopped(), false)
    await devtools.send('Page.setWebLifecycleState', { state: 'active' })
    await a.page.click('.project:has-text("recipe-box")')
    await a.page.waitForSelector('#fix')
    await a.page.click('#quit')
    await a.done
    await a.context.close()
  })

  test('leaving and coming back with the Back button', async () => {
    const a = await begin()
    await a.page.goto('about:blank')
    await a.page.goBack()
    await a.page.waitForSelector('.project')
    await sleep(LIMITS.closed + 3)
    assert.equal(a.stopped(), false)
    await a.page.goto('about:blank')
    await a.done
    await a.context.close()
  })
})

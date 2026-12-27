// Small things people feel: target sizes, quick answers, and ways out of a dead end.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { Browser, Page } from 'playwright-core'
import { appMachine } from './app-samples.ts'
import { closeAll, launch, open, openApp } from './browser.ts'
import { samples } from './samples.ts'

let browser: Browser
before(async () => {
  browser = await launch()
})
after(async () => {
  await browser.close()
  await closeAll()
})
const report = async (page: Page) => {
  await page.click('.project:has-text("recipe-box")')
  await page.waitForSelector('#fix')
}
/** Presses 19px above and below the middle of each control, and says which ones that misses. */
const misses = (page: Page, selector: string) =>
  page.evaluate((selector) => [...document.querySelectorAll<HTMLElement>(selector)].filter((e) => e.checkVisibility()).flatMap((e) => {
    e.scrollIntoView({ block: 'center' })
    const r = e.getBoundingClientRect()
    return [-19, 19].filter((d) => document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2 + d)?.closest(selector) !== e).map((d) => `${e.textContent} ${d}`)
  }), selector)

describe('Feel', { concurrency: 2 }, () => {
  for (const width of [1280, 360]) {
    test(`small links are easy to hit at ${width}px`, async () => {
      const o = await openApp(browser, appMachine().base, { viewport: { width, height: 800 } })
      assert.deepEqual(await misses(o.page, '#quit, .foot a'), [])
      await report(o.page)
      await o.page.click('summary')
      assert.deepEqual(await misses(o.page, 'nav button, #rescan, #back, #quit, .more .link'), [])
      await o.page.click('#tab-changed')
      assert.deepEqual(await misses(o.page, 'nav button, #save, #choose'), [])
      await o.close()
    })
  }

  test('a quick scan does not flash, and says it is done', async () => {
    const o = await openApp(browser, appMachine().base)
    await report(o.page)
    await o.page.evaluate(() => {
      const seen: string[] = ((window as unknown as { seen: string[] }).seen = [])
      new MutationObserver(() => seen.push(document.querySelector('#scope')!.textContent!)).observe(document.querySelector('#scope')!, { childList: true, characterData: true, subtree: true })
    })
    const wide = await o.page.locator('#rescan').boundingBox()
    await o.page.click('#rescan')
    await o.page.waitForFunction(() => document.querySelector('#rescan')!.textContent === 'Scanned')
    assert.deepEqual(await o.page.locator('#rescan').boundingBox(), wide)
    assert.ok(!(await o.page.evaluate(() => (window as unknown as { seen: string[] }).seen)).includes('Reading your settings…'))
    await o.page.waitForFunction(() => document.querySelector('#rescan')!.textContent === 'Scan again')
    await o.close()
  })

  test('a search with no matches can be cleared from there', async () => {
    const o = await open(browser, samples.claudeRisky)
    await o.page.click('#tab-access')
    await o.page.fill('#search', 'zebra')
    await o.page.click('.nothing button')
    assert.equal(await o.page.inputValue('#search'), '')
    assert.ok(await o.page.locator('td button').count() > 5)
    assert.equal(await o.page.evaluate(() => document.activeElement!.id), 'search')
    await o.close()
  })

  test('rows show that they open, and the arrow turns when they do', async () => {
    const o = await open(browser, samples.claudeRisky)
    const arrow = () => o.page.locator('summary').first().evaluate((e) => {
      const s = getComputedStyle(e, '::before')
      return { width: s.width, edge: s.borderRightWidth, turn: s.transform }
    })
    const shut = await arrow()
    assert.equal(shut.width, '7px')
    assert.notEqual(shut.edge, '0px')
    await o.page.locator('summary').first().click()
    assert.notEqual((await arrow()).turn, shut.turn)
    await o.close()
  })

  test('no agents: the places are listed under each agent', async () => {
    const o = await open(browser, samples.empty)
    assert.match(await o.page.innerText('main'), /Claude Code\n[\s\S]*~\/\.claude\/settings\.json[\s\S]*Codex\n[\s\S]*~\/\.codex\/config\.toml/)
    await o.close()
  })

  test('a flag never breaks across two lines, and field edges are easy to see', async () => {
    const o = await open(browser, samples.claudeSafe, { viewport: { width: 360, height: 800 } })
    assert.equal(await o.page.locator('.flag').first().evaluate((e) => e.getClientRects().length), 1)
    await o.page.click('#tab-access')
    const edge = await o.page.locator('#search').evaluate((e) => {
      const light = (c: string) => {
        const [r, g, b] = c.match(/\d+/g)!.map((v) => (Number(v) / 255 <= 0.03928 ? Number(v) / 255 / 12.92 : ((Number(v) / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number]
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      return (light(getComputedStyle(document.body).backgroundColor) + 0.05) / (light(getComputedStyle(e).borderColor) + 0.05)
    })
    assert.ok(edge >= 3, String(edge))
    await o.close()
  })
})

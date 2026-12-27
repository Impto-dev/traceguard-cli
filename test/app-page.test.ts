import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { Browser, Page } from 'playwright-core'
import { appMachine } from './app-samples.ts'
import { closeAll, faint, launch, openApp, sideways } from './browser.ts'
import { leaked } from './leaks.ts'

let browser: Browser
before(async () => {
  browser = await launch()
})
after(async () => {
  await browser.close()
  await closeAll()
})
const names = (page: Page) => page.locator('.project .name').allInnerTexts()
const report = (page: Page) => page.waitForSelector('#fix')
const ask = 'Which project do you want to check?'

describe('Start screen', { concurrency: 4 }, () => {
  test('picking a project, seeing both tabs, and going back', async () => {
    const o = await openApp(browser, appMachine().base)
    assert.equal(await o.page.innerText('h1'), ask)
    assert.deepEqual(await names(o.page), ['garden-planner', 'invoice-helper', 'recipe-box'])
    assert.match(await o.page.innerText('main'), /1 project isn't listed, because its path looks like it holds a secret\./)
    assert.equal(await o.page.isVisible('#tabs'), false)
    await o.page.click('.project:has-text("recipe-box")')
    await report(o.page)
    assert.equal(await o.page.innerText('#scope'), '~/code/recipe-box, Claude Code and Codex')
    await o.page.click('#tab-access')
    await o.page.waitForSelector('table')
    await o.page.click('#rescan')
    await o.page.waitForFunction(() => document.querySelector('#scope')!.textContent!.startsWith('~/code'))
    assert.equal(await o.page.isVisible('table'), true)
    await o.page.click('#change')
    await o.page.waitForSelector('.project')
    assert.equal(await o.page.innerText('h1'), ask)
    assert.equal(await o.page.innerText('#scope'), '')
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('refreshing keeps the picked project, and two tabs stay apart', async () => {
    const o = await openApp(browser, appMachine().base)
    await o.page.click('.project:has-text("recipe-box")')
    await report(o.page)
    const other = await o.page.context().newPage()
    await other.goto(o.server.url)
    await other.click('.project:has-text("garden-planner")')
    await report(other)
    await o.page.click('#rescan')
    await o.page.waitForFunction(() => document.querySelector('#scope')!.textContent!.startsWith('~'))
    assert.match(await o.page.innerText('#scope'), /recipe-box/)
    await o.page.reload()
    await report(o.page)
    assert.match(await o.page.innerText('#scope'), /recipe-box/)
    await o.close()
  })

  test('finding a project by typing, with the keyboard only', async () => {
    const o = await openApp(browser, appMachine().base)
    await o.page.focus('#path')
    await o.page.keyboard.type('nothing-like-this')
    assert.match(await o.page.innerText('main'), /Nothing matches[\s\S]*Clear the box/)
    await o.page.keyboard.press('Enter')
    assert.match(await o.page.innerText('#path-error'), /No project matches/)
    await o.page.fill('#path', 'code')
    assert.deepEqual(await names(o.page), ['garden-planner', 'recipe-box'])
    await o.page.keyboard.press('Enter')
    assert.match(await o.page.innerText('#path-error'), /More than one project matches/)
    await o.page.fill('#path', 'recipe')
    await o.page.keyboard.press('Enter')
    await report(o.page)
    // Focus moves to the new headline, so a screen reader starts there.
    assert.equal(await o.page.evaluate(() => document.activeElement!.tagName), 'H1')
    await o.page.focus('#change')
    await o.page.keyboard.press('Enter')
    await o.page.waitForSelector('.project')
    assert.equal(await o.page.evaluate(() => document.activeElement!.textContent), ask)
    await o.page.keyboard.press('Tab')
    assert.equal(await o.page.evaluate(() => document.activeElement!.id), 'path')
    await o.page.keyboard.press('Tab')
    await o.page.keyboard.press('Tab')
    assert.match(await o.page.evaluate(() => document.activeElement!.textContent!), /garden-planner/)
    await o.close()
  })

  test('a pasted folder, right and wrong', async () => {
    const m = appMachine()
    const o = await openApp(browser, m.base)
    await o.page.fill('#path', join(m.base.home, 'code', 'recipe-bx'))
    await o.page.click('.go')
    await o.page.waitForSelector('#path-error:not([hidden])')
    assert.equal(await o.page.innerText('#path-error'), "That folder doesn't exist. Check the path and try again.")
    assert.deepEqual(await o.page.evaluate(() => {
      const i = document.querySelector('#path')!
      return [document.activeElement === i, i.getAttribute('aria-invalid'), i.getAttribute('aria-describedby'), document.querySelector('#path-error')!.getAttribute('role')]
    }), [true, 'true', 'path-error', 'alert'])
    assert.equal((await names(o.page)).length, 3)
    await o.page.fill('#path', `"${join(m.base.home, 'code', 'recipe-box')}"`)
    assert.equal(await o.page.isVisible('#path-error'), false)
    await o.page.click('.go')
    await report(o.page)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('no projects', async () => {
    const m = appMachine({ projects: false })
    const o = await openApp(browser, m.base)
    assert.match(await o.page.innerText('main'), /^No projects found\.[\s\S]*You can still check any folder/)
    await o.page.fill('#path', join(m.base.home, 'code', 'recipe-box'))
    await o.page.click('.go')
    await report(o.page)
    await o.close()
  })

  test('a project whose folder is gone, before and after the report', async () => {
    const m = appMachine()
    const o = await openApp(browser, m.base)
    rmSync(join(m.base.home, 'work', 'invoice-helper'), { recursive: true })
    await o.page.click('.project:has-text("invoice-helper")')
    await o.page.waitForSelector('#path-error:not([hidden])')
    assert.match(await o.page.innerText('#path-error'), /doesn't exist/)
    await o.page.click('.project:has-text("garden-planner")')
    await report(o.page)
    rmSync(join(m.base.home, 'code', 'garden-planner'), { recursive: true })
    await o.page.click('#rescan')
    await o.page.waitForSelector('#notice:not([hidden])')
    assert.match(await o.page.innerText('#notice'), /doesn't exist/)
    assert.equal(await o.page.isVisible('#fix'), true)
    await o.page.reload()
    await o.page.waitForSelector('.project')
    assert.match(await o.page.innerText('#notice'), /doesn't exist/)
    await o.close()
  })

  test('failures are said on the page, without mentioning a terminal', async () => {
    const m = appMachine()
    const o = await openApp(browser, m.base)
    m.base.reader.list = () => { throw new Error('zebra') }
    await o.page.click('.project:has-text("recipe-box")')
    await o.page.waitForSelector('#path-error:not([hidden])')
    assert.match(await o.page.innerText('#path-error'), /The scan failed\. Your files were not changed\./)
    await o.server.close()
    await o.page.waitForSelector('#notice:not([hidden])')
    assert.equal(await o.page.innerText('#notice'), 'TraceGuard has stopped. Open it again to carry on.')
    assert.doesNotMatch(await o.page.innerText('body'), /terminal|zebra/)
    await o.page.context().close()
  })

  test('easy to read, labelled, and never sideways at 360px', async () => {
    const m = appMachine({ extra: 40 })
    const o = await openApp(browser, m.base, { viewport: { width: 360, height: 800 } })
    assert.equal(await sideways(o.page), false)
    assert.deepEqual(await faint(o.page), [])
    assert.equal(await o.page.getByLabel('Find a project, or paste a folder path').count(), 1)
    await o.page.fill('#path', '/missing/folder')
    await o.page.click('.go')
    await o.page.waitForSelector('#path-error:not([hidden])')
    assert.deepEqual([await sideways(o.page), await faint(o.page)], [false, []])
    await o.page.fill('#path', 'recipe')
    await o.page.click('.project')
    await report(o.page)
    assert.deepEqual([await sideways(o.page), await faint(o.page)], [false, []])
    await o.close()
  })

  test('no secret reaches the page', async () => {
    const m = appMachine()
    const o = await openApp(browser, m.base)
    let shown = await o.page.content()
    await o.page.click('.project:has-text("recipe-box")')
    await report(o.page)
    shown += await o.page.content()
    await o.page.click('#tab-access')
    shown += await o.page.content()
    assert.deepEqual(leaked(shown, m.secrets), [])
    await o.close()
  })
})

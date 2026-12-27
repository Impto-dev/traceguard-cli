// The "What changed" tab: saving a report, choosing one, and what it shows.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import type { Browser, Page } from 'playwright-core'
import { appMachine } from './app-samples.ts'
import { closeAll, faint, launch, open, openApp, sideways, type Opened } from './browser.ts'
import { leaked, leakSamples } from './leaks.ts'
import { grantId } from '../src/model.ts'
import { ANTIGRAVITY, changed, PROJECT, samples, saved, type Sample } from './samples.ts'

let browser: Browser
before(async () => {
  browser = await launch()
})
after(async () => {
  await browser.close()
  await closeAll()
})
const both = changed()
const choose = (page: Page, content: string | Buffer) => page.setInputFiles('#saved', { name: 'before.json', mimeType: 'application/json', buffer: Buffer.from(content) })
const title = (page: Page, text: string) => page.waitForFunction((t) => document.querySelector('h1')?.textContent === t, text)
const FIRST = 'See what changed since an earlier report.'
const SAME = 'Nothing changed in the access TraceGuard can see.'
const tab = async (sample: Sample, options = {}): Promise<Opened> => {
  const o = await open(browser, sample, options)
  await o.page.click('#tab-changed')
  return o
}
async function save(page: Page) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#save')])
  return { name: file.suggestedFilename(), text: readFileSync(await file.path(), 'utf8') }
}

describe('What changed', { concurrency: 4 }, () => {
  test('saving a report and choosing it again, without telling the server', async () => {
    const o = await tab(both.after)
    assert.equal(await o.page.innerText('h1'), FIRST)
    const asked: string[] = []
    // The page also tells the server that it is still open, with nothing in it.
    o.page.on('request', (r) => r.url().startsWith('http') && !(r.url().endsWith('/api/alive') && !r.postData()) && asked.push(r.url()))
    const file = await save(o.page)
    assert.match(file.name, /^traceguard-[\w.-]+-\d{4}-\d\d-\d\d\.json$/)
    // The rest names folders that differ each time a computer is made up.
    const same = (text: string) => (({ tool, project, grants, findings }) => ({ tool, project, grants, findings }))(JSON.parse(text))
    assert.deepEqual(same(file.text), same(saved(both.after)))
    await choose(o.page, file.text)
    await title(o.page, SAME)
    assert.match(await o.page.innerText('.why'), /^Compared with the report you saved /)
    assert.equal(await o.page.locator('.diff').count(), 0)
    assert.deepEqual([asked, o.trouble], [[], []])
    assert.equal(await o.page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }).includes('grants')), false)
    await o.close()
  })

  test('more and less access, with the lines behind them and red only for a risk', async () => {
    const o = await tab(both.after)
    await choose(o.page, saved(both.before))
    await title(o.page, 'Claude Code can do more than before.')
    const row = (name: string) => o.page.locator('tr', { has: o.page.locator('th[scope="row"]', { hasText: name }) }).first()
    assert.match(await row('Any shell command').innerText(), /Asks first\s+Allowed/)
    assert.equal(await row('Any shell command').locator('.allow.risk').count(), 1)
    assert.match(await o.page.innerText('main'), /More access[\s\S]*settings\.json, line \d+\s+New: \s+\+ "Bash\(\*\)"[\s\S]*Less access[\s\S]*This compares settings, not what an agent did\./)
    assert.match(await o.page.innerText('main'), /- "Read\(~\/\.ssh\/\*\*\)"/)
    assert.equal(await o.page.locator('.diff .risk:not(.allow)').count(), 0)
    // Codex stayed the same, so it isn't mentioned.
    assert.doesNotMatch(await o.page.innerText('main'), /Codex/)
    await o.page.click('#tab-report')
    await o.page.click('#tab-changed')
    await title(o.page, 'Claude Code can do more than before.')
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('a removed server, and an agent that is new', async () => {
    const o = await tab({ files: { ...both.after.files, [ANTIGRAVITY]: '{}' } })
    await choose(o.page, saved(both.before))
    await o.page.waitForSelector('.diff')
    assert.match(await o.page.innerText('main'), /Antigravity CLI was not found before\./)
    assert.match(await o.page.innerText('main'), /MCP server notes[^\n]*\s+[^\n]+\s+Not connected/)
    await o.close()
  })

  test('files that are refused, without quoting them, and the last good one is kept', async () => {
    const o = await tab(both.after)
    const other = JSON.stringify({ ...JSON.parse(saved(both.before)), project: '~/hunter2' })
    for (const [content, said] of [['hunter2', /isn't a report/], ['', /isn't a report/], ['{"schemaVersion":1,"x":"hunter2"}', /isn't a report/], [other, /about another project/]] as const) {
      await choose(o.page, content)
      await o.page.waitForFunction((s) => new RegExp(s).test(document.querySelector('.wrong')?.textContent ?? ''), said.source)
      assert.doesNotMatch(await o.page.content(), /hunter2/)
      assert.equal(await o.page.evaluate(() => document.activeElement!.id), 'choose')
    }
    // What "> before.json" gives in Windows PowerShell.
    await choose(o.page, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(saved(both.before), 'utf16le')]))
    await title(o.page, 'Claude Code can do more than before.')
    assert.equal(await o.page.locator('.wrong').count(), 0)
    assert.equal(await o.page.evaluate(() => document.activeElement!.tagName), 'H1')
    await choose(o.page, 'x')
    await o.page.waitForSelector('.wrong')
    assert.equal(await o.page.innerText('h1'), 'Claude Code can do more than before.')
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('keyboard only', async () => {
    const o = await open(browser, both.after)
    // Playwright needs a moment to start catching pickers, so it starts before the key is pressed.
    o.page.on('filechooser', () => {})
    const reach = async (id: string) => {
      for (let i = 0; i < 15 && (await o.page.evaluate(() => document.activeElement!.id)) !== id; i++) await o.page.keyboard.press('Tab')
      assert.equal(await o.page.evaluate(() => document.activeElement!.id), id)
    }
    await reach('tab-changed')
    await o.page.keyboard.press('Enter')
    await reach('save')
    await Promise.all([o.page.waitForEvent('download'), o.page.keyboard.press('Enter')])
    await reach('choose')
    const [picker] = await Promise.all([o.page.waitForEvent('filechooser'), o.page.keyboard.press('Enter')])
    await picker.setFiles({ name: 'a.json', mimeType: 'application/json', buffer: Buffer.from(saved(both.before)) })
    await o.page.waitForSelector('.diff')
    await o.close()
  })

  test('readable, and nothing scrolls sideways at 360px', async () => {
    const many = leakSamples('C:/nope/marker')[0]!.sample
    for (const [now, then] of [[both.after, both.before], [many, { files: {} }], [many, { ...many, files: { ...many.files, [`${PROJECT}/.mcp.json`]: '{}' } }], [samples.claudeBroken, samples.claudeRisky], [samples.empty, samples.claudeRisky]] as [Sample, Sample][]) {
      const o = await tab(now, { viewport: { width: 360, height: 700 } })
      const fine = async () => assert.deepEqual([await sideways(o.page), await faint(o.page)], [false, []])
      await fine()
      await choose(o.page, 'x')
      await o.page.waitForSelector('.wrong')
      await fine()
      await choose(o.page, saved(then))
      await o.page.waitForFunction((t) => document.querySelector('h1')!.textContent !== t, FIRST)
      await fine()
      await o.close()
    }
  })

  test('no secret in the saved file or the page, and an edited file stays text', async () => {
    await Promise.all(leakSamples('C:/nope/marker').map(async ({ name, sample, secrets }) => {
      const o = await tab(sample)
      const file = await save(o.page)
      const edited = JSON.parse(file.text)
      const first = edited.grants[0]
      if (first) {
        const target = '<img src=x onerror=alert(1)>\u202e'
        edited.grants = [{ ...first, id: grantId(first.agent, 'mcp', 'use', target), kind: 'mcp', action: 'use', target, decision: 'allow', confidence: 'known', sources: [{ file: '<h1>', line: 1, scope: 'user', says: '<script>alert(1)</script>' }] }]
        edited.findings = []
      }
      await choose(o.page, JSON.stringify(edited))
      await o.page.waitForFunction((t) => document.querySelector('h1')!.textContent !== t, FIRST)
      if (first) assert.match(await o.page.innerText('main'), /MCP server <img src=x onerror=alert\(1\)>[\s\S]*<h1>, line 1[\s\S]*<script>/)
      const seen = file.text + file.name + (await o.page.content()) + (await o.page.innerText('body'))
      assert.deepEqual(leaked(seen, secrets), [], name)
      assert.equal(await o.page.locator('img, iframe, script:not([src="/app.js"])').count(), 0)
      assert.equal(await o.page.locator('h1').count(), 1)
      assert.doesNotMatch(await o.page.content(), /\u202e/)
      assert.deepEqual(o.trouble, [])
      await o.close()
    }))
  })

  test('in the app: kept when scanning again, dropped when the project changes', async () => {
    const o = await openApp(browser, appMachine().base)
    const pick = async (name: string) => {
      await o.page.click(`.project:has-text("${name}")`)
      await o.page.waitForFunction((n) => document.querySelector('#scope')!.textContent!.includes(n) && document.querySelector('main h1'), name)
      await o.page.click('#tab-changed')
    }
    await pick('recipe-box')
    const file = await save(o.page)
    assert.match(file.name, /^traceguard-recipe-box-/)
    await choose(o.page, file.text)
    await title(o.page, SAME)
    await o.page.click('#rescan')
    await o.page.waitForFunction(() => document.querySelector('#rescan')!.textContent === 'Scanned')
    assert.equal(await o.page.innerText('h1'), SAME)
    await o.page.click('#back')
    await o.page.waitForSelector('.project')
    await pick('garden-planner')
    assert.equal(await o.page.innerText('h1'), FIRST)
    await choose(o.page, file.text)
    await o.page.waitForSelector('.wrong')
    await o.page.click('#back')
    await o.page.waitForSelector('.project')
    await pick('recipe-box')
    assert.equal(await o.page.innerText('h1'), FIRST)
    assert.equal(await o.page.locator('.wrong').count(), 0)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })
})

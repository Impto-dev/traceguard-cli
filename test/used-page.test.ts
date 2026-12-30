// The Used tab: off until asked, what it shows, and turning it off again.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { Browser, Page } from 'playwright-core'
import type { ScanContext } from '../src/context.ts'
import { appMachine } from './app-samples.ts'
import { codexLines, command, mcp, saveCodex } from './codex-sessions.ts'
import { closeAll, faint, launch, open, openApp, sideways } from './browser.ts'
import { leaked, leakSamples } from './leaks.ts'
import { HOME, PROJECT, samples, type Sample } from './samples.ts'
import { daysAgo, saveSession, sessionLines, type Call } from './sessions.ts'

let browser: Browser
before(async () => {
  browser = await launch()
})
after(async () => {
  await browser.close()
  await closeAll()
})
const json = (v: unknown) => JSON.stringify(v, null, 2)
const rules = (allow: string[]): Sample => ({
  files: {
    ...samples.claudeSafe.files,
    [`${HOME}/.claude/settings.json`]: json({ permissions: { defaultMode: 'default', allow } }),
    [`${PROJECT}/.mcp.json`]: json({ mcpServers: { github: { url: 'https://a.example.com' } } }),
    [`${PROJECT}/.claude/settings.local.json`]: json({ enableAllProjectMcpServers: true }),
  },
})
const wide = rules(['Bash(*)', 'WebFetch', 'WebSearch', 'mcp__github'])
const calls: Call[] = [{ name: 'Bash', input: { command: 'git status' }, days: 0 }, { name: 'Bash', input: { command: 'npm test' }, days: 0 }, { name: 'WebFetch', input: { url: 'https://zebra.example.com/zebra' }, days: 9 }]
const past = (list = calls) => (c: ScanContext) => void saveSession(c, 'a.jsonl', sessionLines(c.project, list))
const FIRST = 'See what Claude Code really used.'
const read = async (page: Page) => {
  await page.click('#tab-used')
  await page.click('#read-used')
  await page.waitForSelector('#stop-used')
}

describe('Used', { concurrency: 4 }, () => {
  test('nothing is read until the button is pressed, and stopping forgets it', async () => {
    const o = await open(browser, wide, {}, undefined, past())
    const asked: string[] = []
    o.page.on('request', (r) => r.url().endsWith('/api/used') && asked.push(r.method()))
    await o.page.click('#tab-used')
    assert.equal(await o.page.innerText('h1'), FIRST)
    await o.page.click('#rescan')
    await o.page.waitForFunction(() => document.querySelector('#rescan')!.textContent === 'Scanned')
    assert.deepEqual(asked, [])
    await read(o.page)
    assert.deepEqual(asked, ['POST'])
    assert.match(await o.page.innerText('h1'), /^Claude Code used \d+ of the \d+ things it can do without asking\.$/)
    assert.equal(await o.page.evaluate(() => document.activeElement!.tagName), 'H1')
    // Other tabs work, and it is still there afterwards.
    await o.page.click('#tab-access')
    await o.page.click('#tab-used')
    await o.page.waitForSelector('#stop-used')
    await o.page.click('#stop-used')
    assert.equal(await o.page.innerText('h1'), FIRST)
    // Refreshing the page turns it off too.
    await read(o.page)
    await o.page.reload()
    await o.page.click('#tab-used')
    assert.equal(await o.page.innerText('h1'), FIRST)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('not seen comes first with a fix, then what is wider than it used', async () => {
    const o = await open(browser, wide, { permissions: ['clipboard-read', 'clipboard-write'] }, undefined, past())
    await read(o.page)
    assert.deepEqual(await o.page.locator('main h2').allInnerTexts(), ['Not seen in 30 days', 'Allowed more than it used', 'Used', "Can't tell"])
    const text = await o.page.innerText('main')
    assert.match(text, /Last 30 days, 1 Claude Code session in this project\./)
    assert.match(text, /Any command is allowed, but it only ran git and npm\s+2 commands in 1 session\. Other commands will ask first\./)
    assert.match(text, /Any shell command\s+2 times, last today/)
    assert.match(text, new RegExp(`Any website\\s+1 time, last on ${new Date(daysAgo(9)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`))
    // The first one is open. Its fix copies the line to take out.
    assert.equal(await o.page.locator('details[open]').count(), 1)
    await o.page.click('details[open] .go')
    assert.match(await o.page.evaluate(() => navigator.clipboard.readText()), /settings\.json, line \d+\r?\n- "WebSearch"/)
    assert.doesNotMatch(await o.page.content(), /zebra/)
    await o.close()
  })

  test('scanning again reads the sessions again, and a saved report leaves them out', async () => {
    let context!: ScanContext
    const o = await open(browser, wide, {}, undefined, (c) => (past()(context = c)))
    await read(o.page)
    saveSession(context, 'b.jsonl', sessionLines(context.project, [{ name: 'WebSearch', input: { query: 'zebra' }, days: 0 }]))
    await o.page.click('#rescan')
    await o.page.waitForFunction(() => /2 Claude Code sessions/.test(document.querySelector('.why')!.textContent!))
    await o.page.click('#tab-changed')
    const [file] = await Promise.all([o.page.waitForEvent('download'), o.page.click('#save')])
    assert.equal(JSON.parse(readFileSync(await file.path(), 'utf8')).used, undefined)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('stopping while it is still reading stays stopped', async () => {
    const o = await open(browser, wide, {}, undefined, past())
    await read(o.page)
    // Holds the answer back inside the page until told to let go.
    await o.page.evaluate(() => {
      const real = window.fetch
      const page = window as unknown as { letGo(): void; asked?: boolean; done?: boolean }
      const held = new Promise<void>((r) => (page.letGo = r))
      window.fetch = async (...a) => {
        const answer = await real(...a)
        page.asked = true
        await held
        setTimeout(() => (page.done = true), 100)
        return answer
      }
    })
    await o.page.click('#rescan')
    await o.page.waitForFunction(() => (window as unknown as { asked?: boolean }).asked)
    await o.page.click('#stop-used')
    await o.page.evaluate(() => (window as unknown as { letGo(): void }).letGo())
    await o.page.waitForFunction(() => (window as unknown as { done?: boolean }).done)
    assert.equal(await o.page.innerText('h1'), FIRST)
    assert.equal(await o.page.isEnabled('#rescan'), true)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('no sessions, and no agent it can read', async () => {
    const none = await open(browser, wide)
    await read(none.page)
    assert.equal(await none.page.innerText('h1'), 'No Claude Code sessions found for this project in the last 30 days.')
    assert.equal(await none.page.locator('main h2').count(), 0)
    await none.close()
    const other = await open(browser, { files: { [`${PROJECT}/.git/HEAD`]: 'x' } })
    await other.page.click('#tab-used')
    assert.match(await other.page.innerText('main'), /only read past Claude Code and Codex sessions/)
    assert.equal(await other.page.locator('#read-used').count(), 0)
    await other.close()
  })

  test('Codex alone, and both agents one after the other', async () => {
    const save = (c: ScanContext) => void saveCodex(c.home, 'a', codexLines(c.project, [command('git status'), mcp('zebra', 'zebra'), command('zebra')]))
    const toml = { [`${HOME}/.codex/config.toml`]: 'sandbox_mode = "workspace-write"\napproval_policy = "on-request"\n' }
    const alone = await open(browser, { files: { [`${PROJECT}/.git/HEAD`]: 'x', ...toml } }, {}, undefined, save)
    await alone.page.click('#tab-used')
    assert.equal(await alone.page.innerText('h1'), 'See what Codex really used.')
    await read(alone.page)
    assert.match(await alone.page.innerText('h1'), /^Codex used \d+ of the \d+ things/)
    assert.match(await alone.page.innerText('details[open]'), /Web search[\s\S]*web_search = "disabled"/)
    await alone.close()
    const both = await open(browser, { files: { ...wide.files, ...toml } }, { viewport: { width: 360, height: 700 } }, undefined, (c) => (past()(c), save(c)))
    await both.page.click('#tab-used')
    assert.equal(await both.page.innerText('h1'), 'See what Claude Code and Codex really used.')
    await read(both.page)
    const titles = await both.page.locator('h1').allInnerTexts()
    assert.deepEqual(titles.map((t) => t.split(' used ')[0]), ['Claude Code', 'Codex'])
    assert.equal(await both.page.locator('#stop-used').count(), 1)
    assert.doesNotMatch(await both.page.content(), /zebra/i)
    assert.deepEqual([await sideways(both.page), await faint(both.page), both.trouble, alone.trouble], [false, [], [], []])
    await both.close()
  })

  test('readable, and nothing scrolls sideways at 360px', async () => {
    const o = await open(browser, wide, { viewport: { width: 360, height: 700 } }, undefined, past())
    await o.page.click('#tab-used')
    assert.deepEqual([await sideways(o.page), await faint(o.page)], [false, []])
    await read(o.page)
    await o.page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)))
    assert.deepEqual([await sideways(o.page), await faint(o.page)], [false, []])
    await o.close()
  })

  test('no secret from a session or a setting reaches the page', async () => {
    await Promise.all(leakSamples('C:/nope/marker').map(async ({ name, sample, secrets }) => {
      const all = Object.values(secrets).join(' ')
      const o = await open(browser, sample, {}, undefined, past([{ name: 'Bash', input: { command: `git push ${all}` } }, { name: 'Read', input: { file_path: `/zebra/${all}` } }, { name: all, input: {} }]))
      await o.page.click('#tab-used')
      if (await o.page.locator('#read-used').count()) {
        const [answer] = await Promise.all([o.page.waitForResponse((r) => r.url().endsWith('/api/used')), o.page.click('#read-used')])
        await o.page.waitForSelector('#stop-used')
        const seen = (await answer.text()) + (await o.page.content())
        assert.deepEqual(leaked(seen, secrets), [], name)
        assert.doesNotMatch(seen, /zebra/i)
      }
      assert.deepEqual(o.trouble, [])
      await o.close()
    }))
  })

  test('in the app: only the open project, and off again for the next one', async () => {
    const { base } = appMachine()
    const project = join(base.home, 'code', 'recipe-box')
    saveSession({ home: base.home, project }, 'a.jsonl', sessionLines(project, calls))
    const o = await openApp(browser, base)
    const pick = async (name: string) => {
      await o.page.click(`.project:has-text("${name}")`)
      await o.page.waitForFunction((n) => document.querySelector('#scope')!.textContent!.includes(n) && document.querySelector('main h1'), name)
    }
    await pick('recipe-box')
    await read(o.page)
    assert.match(await o.page.locator('.why').first().innerText(), /1 Claude Code session /)
    await o.page.click('#back')
    await o.page.waitForSelector('.project')
    await pick('garden-planner')
    await o.page.click('#tab-used')
    assert.equal(await o.page.innerText('h1'), 'See what Claude Code and Codex really used.')
    await read(o.page)
    assert.match(await o.page.locator('h1').first().innerText(), /^No Claude Code sessions found/)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })
})

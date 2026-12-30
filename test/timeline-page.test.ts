// The Timeline tab: off until asked, what stands out, choosing a session, and turning it off again.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { Browser, Page } from 'playwright-core'
import type { ScanContext } from '../src/context.ts'
import { appMachine } from './app-samples.ts'
import { closeAll, faint, launch, open, openApp, sideways } from './browser.ts'
import { leaked, leakSamples } from './leaks.ts'
import { looksSecret } from '../src/safe.ts'
import { PROJECT, samples, type Sample } from './samples.ts'
import { saveSession, sessionLines, type Call } from './sessions.ts'

let browser: Browser
before(async () => {
  browser = await launch()
})
after(async () => {
  await browser.close()
  await closeAll()
})
const sample: Sample = { files: { ...samples.claudeSafe.files, [`${PROJECT}/.env`]: 'KEY=1' } }
const minutes = (n: number) => n / 24 / 60
const bash = (command: string, ago: number, more: Partial<Call> = {}): Call => ({ name: 'Bash', input: { command }, days: minutes(ago), ...more })
const past = (c: ScanContext) => {
  saveSession(c, 'a.jsonl', sessionLines(c.project, [
    { name: 'Read', input: { file_path: join(c.project, '.env') }, days: minutes(30) },
    bash('curl https://api.example.com', 25), bash('npm test', 20), bash('npm test', 19),
    { name: 'Write', input: { file_path: join(c.home, 'todo.md') }, days: minutes(15) },
    bash('git push', 10, { decision: 'reject', error: true }),
  ]))
  saveSession(c, 'b.jsonl', sessionLines(c.project, [bash('ls', 60 * 24 * 3)]))
}
const read = async (page: Page) => {
  await page.click('#tab-timeline')
  await page.click('#read-timeline')
  await page.waitForSelector('#stop-timeline')
}
const FIRST = /^See what .* did, step by step\.$/

describe('Timeline', { concurrency: 4 }, () => {
  test('nothing is read until the button is pressed, and stopping forgets it', async () => {
    const o = await open(browser, sample, {}, undefined, past)
    const asked: string[] = []
    o.page.on('request', (r) => /api\/(timeline|used)/.test(r.url()) && asked.push(r.method()))
    await o.page.click('#tab-timeline')
    assert.match(await o.page.innerText('h1'), FIRST)
    assert.deepEqual(asked, [])
    await read(o.page)
    assert.deepEqual(asked, ['POST'])
    assert.equal(await o.page.evaluate(() => document.activeElement!.tagName), 'H1')
    // The Used tab has its own switch.
    await o.page.click('#tab-used')
    assert.equal(await o.page.locator('#read-used').count(), 1)
    await o.page.click('#tab-timeline')
    await o.page.click('#stop-timeline')
    assert.match(await o.page.innerText('h1'), FIRST)
    assert.doesNotMatch(await o.page.content(), /api\.example\.com/)
    await read(o.page)
    await o.page.reload()
    await o.page.click('#tab-timeline')
    assert.match(await o.page.innerText('h1'), FIRST)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('what stands out comes first, then everything else', async () => {
    const o = await open(browser, sample, {}, undefined, past)
    await read(o.page)
    assert.equal(await o.page.innerText('h1'), 'Three things stand out in this session.')
    assert.deepEqual(await o.page.locator('.stand h2').allInnerTexts(), ['It opened a secret file, then went online', 'It changed a file outside the project', 'Something was refused'])
    assert.equal(await o.page.locator('.risk').count(), 1)
    assert.match(await o.page.locator('.stand').first().innerText(), /\.env[\s\S]*curl api\.example\.com …/)
    assert.deepEqual(await o.page.locator('section:last-of-type summary').allInnerTexts(), ['Read files 1 time', 'Changed files 1 time', 'Ran 3 commands'])
    await o.page.click('text=Ran 3 commands')
    assert.match(await o.page.innerText('details[open]'), /npm test\s+\d\d:\d\d, 2 times/)
    // The other session has nothing special.
    await o.page.click('.picks button')
    assert.equal(await o.page.innerText('h1'), 'Nothing stands out in this session.')
    assert.equal(await o.page.locator('.picks b').count(), 1)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('when TraceGuard stops, nothing from a session stays on the page', async () => {
    const o = await open(browser, sample, {}, undefined, past)
    await read(o.page)
    await o.server.close()
    await o.page.click('#rescan')
    await o.page.waitForSelector('#notice:not([hidden])')
    assert.doesNotMatch(await o.page.content(), /api\.example\.com|todo\.md/)
    await o.page.click('#tab-report')
    await o.page.click('#tab-timeline')
    assert.match(await o.page.innerText('h1'), FIRST)
    await o.close()
  })

  test('going back to a list that does not load leaves nothing from a session', async () => {
    const { base } = appMachine()
    const project = join(base.home, 'code', 'recipe-box')
    saveSession({ home: base.home, project }, 'a.jsonl', sessionLines(project, [bash('npm run zebra', 5)]))
    const o = await openApp(browser, base)
    await o.page.click('.project:has-text("recipe-box")')
    await o.page.waitForFunction(() => document.querySelector('#scope')!.textContent!.includes('recipe-box'))
    await read(o.page)
    assert.match(await o.page.content(), /zebra/)
    await o.page.route('**/api/projects', (r) => r.abort())
    await o.page.click('#back')
    await o.page.waitForSelector('#notice:not([hidden])')
    assert.doesNotMatch(await o.page.content(), /zebra/)
    await o.close()
  })

  test('reading for both tabs at once leaves both working', async () => {
    const o = await open(browser, sample, {}, undefined, past)
    // The first answer waits until the second one is there.
    await o.page.evaluate(() => {
      const real = window.fetch
      let letGo = () => {}
      const held = new Promise<void>((r) => (letGo = r))
      window.fetch = async (...a) => {
        const answer = await real(...a)
        if (String(a[0]).includes('/api/used')) await held
        if (String(a[0]).includes('/api/timeline')) setTimeout(letGo, 100)
        return answer
      }
    })
    await o.page.click('#tab-used')
    await o.page.click('#read-used')
    await read(o.page)
    await o.page.click('#tab-used')
    await o.page.waitForSelector('#stop-used')
    assert.equal(await o.page.isEnabled('#rescan'), true)
    await o.page.click('#tab-timeline')
    assert.equal(await o.page.locator('#stop-timeline').count(), 1)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('a saved report leaves it out', async () => {
    const o = await open(browser, sample, {}, undefined, past)
    await read(o.page)
    await o.page.click('#tab-changed')
    const [file] = await Promise.all([o.page.waitForEvent('download'), o.page.click('#save')])
    assert.doesNotMatch(readFileSync(await file.path(), 'utf8'), /api\.example\.com|todo\.md/)
    await o.close()
  })

  test('readable, and nothing scrolls sideways at 360px', async () => {
    const o = await open(browser, sample, { viewport: { width: 360, height: 700 } }, undefined, past)
    await o.page.click('#tab-timeline')
    assert.deepEqual([await sideways(o.page), await faint(o.page)], [false, []])
    await read(o.page)
    await o.page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)))
    assert.deepEqual([await sideways(o.page), await faint(o.page)], [false, []])
    await o.close()
  })

  test('no secret that can be recognised reaches the page', async () => {
    await Promise.all(leakSamples('C:/nope/marker').map(async ({ name, sample, secrets }) => {
      const calls: Call[] = Object.values(secrets).flatMap((s) => [
        bash(`deploy --token ${s}`, 5), bash(`KEY=${s} npm start`, 5), bash(`curl -H "X-Key: ${s}" https://x.example.com`, 5), bash(`curl https://me:${s}@x.example.com`, 5), bash(`echo '{"password": "${s}"}'`, 5),
        { name: 'WebFetch', input: { url: `https://x.example.com/${s}?q=${s}` } }, { name: 'WebSearch', input: { query: s } }, { name: 'Write', input: { file_path: join('/x', 'a.txt'), content: s } }, { name: 'mcp__x__add', input: { text: s } },
        // A plain word gives itself away nowhere, and the page says so. A token does everywhere.
        ...(looksSecret(s) ? [bash(`git push ${s}`, 5), { name: 'Read', input: { file_path: `/zebra/${s}` } }, { name: `mcp__x__${s}`, input: {} }] : []),
      ])
      const o = await open(browser, sample, {}, undefined, (c) => void saveSession(c, 'a.jsonl', sessionLines(c.project, calls)))
      await o.page.click('#tab-timeline')
      if (await o.page.locator('#read-timeline').count()) {
        const [answer] = await Promise.all([o.page.waitForResponse((r) => r.url().endsWith('/api/timeline')), o.page.click('#read-timeline')])
        await o.page.waitForSelector('#stop-timeline')
        assert.deepEqual(leaked((await answer.text()) + (await o.page.content()), secrets), [], name)
      }
      assert.deepEqual(o.trouble, [])
      await o.close()
    }))
  })

  test('in the app: only the open project, and off again for the next one', async () => {
    const { base } = appMachine()
    const project = join(base.home, 'code', 'recipe-box')
    saveSession({ home: base.home, project }, 'a.jsonl', sessionLines(project, [bash('npm run zebra', 5)]))
    const o = await openApp(browser, base)
    const pick = async (name: string) => {
      await o.page.click(`.project:has-text("${name}")`)
      await o.page.waitForFunction((n) => document.querySelector('#scope')!.textContent!.includes(n) && document.querySelector('main h1'), name)
    }
    await pick('recipe-box')
    await read(o.page)
    assert.match(await o.page.content(), /npm run zebra/)
    await o.page.click('#back')
    await o.page.waitForSelector('.project')
    await pick('garden-planner')
    await o.page.click('#tab-timeline')
    assert.match(await o.page.innerText('h1'), FIRST)
    await read(o.page)
    assert.match(await o.page.innerText('h1'), /^No sessions found/)
    assert.doesNotMatch(await o.page.content(), /zebra/)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })
})

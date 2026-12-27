import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { Browser, Page } from 'playwright-core'
import { closeAll, launch, open } from './browser.ts'
import { leaked, leakSamples } from './leaks.ts'
import { HOME, PROJECT, samples, type Sample } from './samples.ts'

let browser: Browser
before(async () => {
  browser = await launch()
})
after(async () => {
  await browser.close()
  await closeAll()
})

const both: Sample = { files: { ...samples.claudeRisky.files, ...samples.codexMerged.files } }
const text = (page: Page) => page.innerText('body')

/** Text whose contrast with what is behind it is below 4.5 to 1. */
const faint = (page: Page) =>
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
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
const openAll = (page: Page) => page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)))

describe('Report', { concurrency: 4 }, () => {
  test('the headline, its phrases and their fixes', async () => {
    const o = await open(browser, both)
    assert.equal(await o.page.innerText('h1'), 'Claude Code can read your AWS keys, open any website and run any command without asking you.')
    assert.match(await o.page.innerText('#fix'), /Block ~\/\.aws[\s\S]*A script can still open it[\s\S]*~\/\.claude\/settings\.json, line 8[\s\S]*\+ "Read\(~\/\.aws\/\*\*\)"[\s\S]*TraceGuard never edits your files\./)
    await o.page.click('h1 button:has-text("run any command")')
    assert.match(await o.page.innerText('#fix'), /- "Bash\(\*\)"[\s\S]*\+ "Bash\(git status\)"/)
    assert.deepEqual(await o.page.locator('h1 button').evaluateAll((b) => b.map((x) => x.getAttribute('aria-pressed'))), ['false', 'false', 'true'])
    assert.match(await text(o.page), /10 more things/)
    await o.page.click('summary:has-text("Codex can change files outside")')
    assert.match(await text(o.page), /\.codex\/config\.toml, line 5: "\/srv\/shared"/)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('copying a fix, and the button going back', async () => {
    const o = await open(browser, samples.claudeRisky, { permissions: ['clipboard-read', 'clipboard-write'] })
    // The button changes once the clipboard is done, which can take a moment.
    const copied = () => o.page.waitForFunction(() => document.querySelector('.go')!.textContent === 'Copied')
    await o.page.click('.go')
    await copied()
    assert.equal(await o.page.evaluate(() => navigator.clipboard.readText()), '"Read(~/.aws/**)"')
    await o.page.waitForFunction(() => document.querySelector('.go')!.textContent === 'Copy fix', null, { timeout: 3000 })
    await o.page.click('h1 button:has-text("open any website")')
    await o.page.click('.go')
    await copied()
    // Several places need changing, so all of them are copied.
    const text = await o.page.evaluate(() => navigator.clipboard.readText())
    for (const part of ['.claude/settings.json, line 4', '~/.claude/settings.json, line 6', '- "WebFetch"']) assert.ok(text.includes(part), part)
    await o.close()
  })

  test('the token leaves the address bar, and refreshing still works', async () => {
    const o = await open(browser, both)
    assert.equal(o.page.url(), `http://127.0.0.1:${o.server.port}/`)
    await o.page.reload()
    await o.page.waitForSelector('#fix')
    assert.ok(!(await o.page.content()).includes(o.server.token))
    await o.close()
  })

  test('opened without the link', async () => {
    const o = await open(browser, both)
    const page = await (await browser.newContext()).newPage()
    await page.goto(`http://127.0.0.1:${o.server.port}/`)
    assert.match(await text(page), /Open the link from your terminal\./)
    await page.context().close()
    await o.close()
  })

  test('scanning keeps the layout still', async () => {
    const o = await open(browser, both)
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    await o.page.route('**/api/scan', async (route) => (await held, route.continue()))
    const top = () => o.page.locator('h1').boundingBox()
    const before = await top()
    await o.page.click('#rescan')
    assert.equal(await o.page.innerText('#scope'), 'Reading your settings…')
    assert.deepEqual(await top(), before)
    assert.equal(await o.page.isDisabled('#rescan'), true)
    release()
    await o.page.waitForFunction(() => document.querySelector('#scope')!.textContent!.startsWith('~/code/app'))
    assert.deepEqual(await top(), before)
    await o.close()
  })

  test('nothing risky', async () => {
    const o = await open(browser, samples.claudeSafe)
    const shown = await text(o.page)
    assert.match(shown, /Nothing risky in the settings TraceGuard could read\./)
    assert.match(shown, /dangerously-skip-permissions/)
    assert.doesNotMatch(shown, /you are safe|protect/i)
    await o.close()
  })

  test('no agents', async () => {
    const o = await open(browser, samples.empty)
    assert.match(await text(o.page), /No agents found\.[\s\S]*~\/\.claude\/settings\.json[\s\S]*~\/\.codex\/config\.toml/)
    await o.close()
  })

  test('a file that could not be read', async () => {
    const o = await open(browser, { files: { ...samples.claudeBroken.files, ...samples.codexSafe.files } })
    assert.match(await text(o.page), /2 things couldn't be read[\s\S]*\.claude\/settings\.json, line 4[\s\S]*\.mcp\.json, line 2/)
    assert.match(await o.page.innerText('h1'), /^Codex can read your AWS keys/)
    await o.close()
  })

  test('the server stopping', async () => {
    const o = await open(browser, both)
    await o.server.close()
    await o.page.waitForFunction(() => !document.querySelector<HTMLElement>('#notice')!.hidden)
    assert.equal(await o.page.innerText('#notice'), 'TraceGuard has stopped. Run the scan again in your terminal.')
    assert.equal(await o.page.isDisabled('#rescan'), true)
    assert.match(await o.page.innerText('h1'), /Claude Code can/)
    await o.page.context().close()
  })

  test('a scan that fails', async () => {
    const o = await open(browser, both, {}, () => {
      throw new Error('x')
    })
    await o.page.click('#rescan')
    await o.page.waitForFunction(() => /The scan failed/.test(document.querySelector('#notice')!.textContent!))
    await o.close()
  })

  test('keyboard only', async () => {
    const o = await open(browser, both)
    const focused = () => o.page.evaluate(() => document.activeElement!.textContent!.trim())
    const seen: string[] = []
    for (let i = 0; i < 9; i++) {
      await o.page.keyboard.press('Tab')
      seen.push((await focused()).slice(0, 22))
      const outline = await o.page.evaluate(() => getComputedStyle(document.activeElement!).outline)
      assert.match(outline, /^2px solid rgb\(23, 35, 58\)$|^rgb\(23, 35, 58\) solid 2px$/, seen.at(-1))
    }
    assert.deepEqual(seen, ['Report', 'All access', 'Scan again', 'read your AWS keys', 'open any website', 'run any command', 'Copy fix', 'Codex can read secrets', 'Files in this project '])
    await o.page.keyboard.press('Enter')
    assert.equal(await o.page.locator('details[open]').count(), 1)
    await o.page.locator('h1 button').nth(2).focus()
    await o.page.keyboard.press('Space')
    assert.match(await o.page.innerText('#fix'), /Allow only the commands you use/)
    await o.close()
  })

  test('readable, and nothing scrolls sideways at 360px', async () => {
    await Promise.all([both, samples.claudeBroken, samples.empty, samples.codexProfile, leakSamples('C:/nope/marker')[0]!.sample].map(async (sample) => {
      const o = await open(browser, sample, { viewport: { width: 360, height: 700 } })
      await openAll(o.page)
      assert.equal(await sideways(o.page), false)
      assert.deepEqual(await faint(o.page), [])
      await o.close()
    }))
  })

  test('no motion beyond short colour changes, and none when reduced', async () => {
    const times = (page: Page) => page.evaluate(() => [...document.querySelectorAll('*')].flatMap((e) => {
      const s = getComputedStyle(e)
      return s.transitionProperty === 'none' || s.transitionProperty === 'all' && s.transitionDuration === '0s' ? [] : [`${s.transitionProperty} ${s.transitionDuration}`]
    }).concat(document.getAnimations().filter((a) => !(a instanceof CSSTransition)).map(() => 'animation')))
    const o = await open(browser, both)
    for (const t of new Set(await times(o.page))) assert.match(t, /^(color|background-color|border-color|border-\w+-color|, )+ (0\.12s(, )?)+$/)
    await o.close()
    const still = await open(browser, both, { reducedMotion: 'reduce' })
    assert.deepEqual(await times(still.page), [])
    await still.close()
  })
})

describe('Guesses', { concurrency: 3 }, () => {
  const guess = /This access is a best guess\. No setting says it for certain\./
  const unset: Sample = { trusted: false, files: { ...samples.codexSafe.files, [`${HOME}/.codex/config.toml`]: 'approval_policy = "on-request"\n' } }

  test('are named in the fix panel, the list and the cell details', async () => {
    const o = await open(browser, unset)
    assert.match(await o.page.innerText('#fix'), guess)
    await openAll(o.page)
    assert.match(await o.page.locator('details .more').first().innerText(), guess)
    assert.doesNotMatch(await text(o.page), /how it works by default/)
    await o.page.click('#tab-access')
    for (const row of ['Any website', '~/.ssh']) {
      await o.page.locator('tr').filter({ has: o.page.getByRole('rowheader', { name: row, exact: true }) }).locator('td button').click()
      assert.match(await o.page.innerText('.detail'), guess, row)
    }
    await o.close()
  })
  test('are not claimed for real settings', async () => {
    const o = await open(browser, samples.codexSafe)
    await openAll(o.page)
    assert.doesNotMatch(await text(o.page), guess)
    await o.page.click('#tab-access')
    await o.page.locator('tr').filter({ has: o.page.getByRole('rowheader', { name: '~/.ssh', exact: true }) }).locator('td button').click()
    assert.doesNotMatch(await o.page.innerText('.detail'), guess)
    await o.close()
  })
})

describe('All access', { concurrency: 4 }, () => {
  const access = async (sample: Sample, options = {}) => {
    const o = await open(browser, sample, options)
    await o.page.click('#tab-access')
    return o
  }
  const cell = (page: Page, row: string, column: number) => page.locator('tr').filter({ has: page.getByRole('rowheader', { name: row, exact: true }) }).locator('td button').nth(column)

  test('every cell has a mark and a word, and red only means a risk', async () => {
    const o = await access(both)
    const cells = [['Read project files', 'Allowed', 'Allowed'], ['.env', 'Allowed', 'Allowed'], ['Any shell command', 'Allowed', 'Allowed'], ['Web search', 'Asks first', 'Allowed'], ['github', 'Asks first', 'Not connected'], ['Edit /srv/shared', 'Allowed', 'Allowed']] as const
    for (const [row, ...words] of cells) for (const [i, word] of words.entries()) assert.equal(await cell(o.page, row, i).innerText(), word, `${row} ${i}`)
    assert.deepEqual(await o.page.locator('.group').allInnerTexts(), ['Files', 'Commands and network', 'MCP servers'])
    const red = (row: string, i: number) => cell(o.page, row, i).evaluate((e) => getComputedStyle(e).color === 'rgb(184, 50, 31)')
    assert.deepEqual([await red('Read project files', 0), await red('Any shell command', 0), await red('Any shell command', 1), await red('Web search', 1)], [false, true, false, false])
    assert.equal(await o.page.locator('td button > i[aria-hidden]').count(), await o.page.locator('td button').count())
    assert.deepEqual(o.trouble, [])
    await o.close()
  })

  test('a cell opens its reason and every source, right below it', async () => {
    const o = await access(both)
    const website = cell(o.page, 'Any website', 0)
    await website.click()
    const below = o.page.locator('tr:has(button[aria-expanded="true"]) + tr.detail')
    assert.match(await below.innerText(), /Claude Code: Any website[\s\S]*\.claude\/settings\.json, line 4: "WebFetch"[\s\S]*~\/\.claude\/settings\.json, line 6: "WebFetch"[\s\S]*line 5: "Bash\(\*\)"/)
    assert.match(await website.evaluate((e) => getComputedStyle(e).boxShadow), /rgb\(23, 35, 58\) 0px 0px 0px 2px inset/)
    // Focus stays on the cell, and the same key closes it again.
    await o.page.keyboard.press('Enter')
    assert.equal(await o.page.locator('.detail').count(), 0)
    // A cell that follows a wider rule says so.
    await cell(o.page, 'Edit /srv/shared', 0).click()
    assert.match(await below.innerText(), /follows "Edit files outside the project"/)
    await o.close()
  })

  test('search and filter', async () => {
    const o = await access(both)
    const rows = () => o.page.locator('th[scope="row"]').allInnerTexts()
    await o.page.fill('#search', 'AWS')
    assert.deepEqual(await rows(), ['~/.aws'])
    await o.page.fill('#search', 'zzz')
    assert.equal(await o.page.innerText('.nothing'), 'Nothing matches. Clear the search to see everything.')
    await o.page.fill('#search', '')
    const all = (await rows()).length
    await o.page.check('input[type=checkbox]')
    const some = await rows()
    assert.ok(some.length < all && !some.includes('github') && some.includes('Any shell command'))
    // Both survive changing tabs.
    await o.page.fill('#search', 'env')
    await o.page.click('#tab-report')
    await o.page.click('#tab-access')
    assert.equal(await o.page.inputValue('#search'), 'env')
    assert.deepEqual(await rows(), ['.env'])
    await o.close()
  })

  test("cells that a broken file affects say can't tell", async () => {
    const o = await access({ files: { ...samples.claudeBroken.files, ...samples.codexRisky.files } })
    assert.equal(await cell(o.page, 'Any shell command', 0).innerText(), "Can't tell")
    assert.equal(await cell(o.page, 'postgres', 0).innerText(), "Can't tell")
    assert.equal(await cell(o.page, 'Any website', 0).innerText(), 'Allowed')
    await cell(o.page, 'Read project files', 0).click()
    assert.doesNotMatch(await o.page.innerText('.detail'), /by default/)
    await o.close()
  })

  test('keyboard, headers that stay put, and no agents', async () => {
    const o = await access(both, { viewport: { width: 1280, height: 400 } })
    await o.page.focus('#search')
    await o.page.keyboard.press('Tab')
    await o.page.keyboard.press('Space')
    assert.equal(await o.page.isChecked('input[type=checkbox]'), true)
    await o.page.keyboard.press('Tab')
    await o.page.keyboard.press('Enter')
    assert.equal(await o.page.locator('.detail').count(), 1)
    assert.match(await o.page.evaluate(() => getComputedStyle(document.activeElement!).outlineOffset), /-2px/)
    await o.page.evaluate(() => scrollTo(0, 300))
    assert.equal((await o.page.locator('thead th').first().boundingBox())!.y, 0)
    await o.close()
    const none = await access(samples.empty)
    assert.match(await text(none.page), /No agents found/)
    await none.close()
  })

  test('readable, and nothing scrolls sideways at 360px', async () => {
    await Promise.all([both, samples.claudeBroken, samples.codexProfile, leakSamples('C:/nope/marker')[0]!.sample].map(async (sample) => {
      const o = await access(sample, { viewport: { width: 360, height: 700 } })
      await o.page.locator('td button').first().click()
      assert.equal(await sideways(o.page), false)
      assert.deepEqual(await faint(o.page), [])
      await o.close()
    }))
  })
})

describe('Hostile settings', { concurrency: 3 }, () => {
  for (const { name, sample, secrets } of leakSamples('C:/nope/marker')) {
    test(`${name}: no secret in the page, and nothing from a config runs`, async () => {
      const o = await open(browser, sample)
      let seen = ''
      for (const tab of ['#tab-report', '#tab-access']) {
        await o.page.click(tab)
        await openAll(o.page)
        seen += (await o.page.content()) + (await text(o.page))
      }
      seen += await o.page.evaluate(() => JSON.stringify([{ ...localStorage }, document.cookie, location.href]))
      assert.deepEqual(leaked(seen, secrets), [])
      assert.equal(await o.page.locator('img, iframe, script:not([src="/app.js"])').count(), 0)
      assert.deepEqual(o.trouble, [])
      await o.close()
    })
  }
  test('markup in a name is shown as text', async () => {
    const o = await open(browser, { files: { [`${PROJECT}/.git/HEAD`]: '', [`${HOME}/.claude/settings.json`]: '{}', [`${PROJECT}/.mcp.json`]: JSON.stringify({ mcpServers: { '<script>alert(1)</script><h1>hi': { command: 'npx', args: ['-y', 'x-mcp'] } } }) } })
    assert.match(await text(o.page), /<script>alert\(1\)<\/script><h1>hi/)
    assert.equal(await o.page.locator('script:not([src="/app.js"])').count(), 0)
    assert.equal(await o.page.locator('h1').count(), 1)
    assert.deepEqual(o.trouble, [])
    await o.close()
  })
})

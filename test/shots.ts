// Takes screenshots of made-up data: node test/shots.ts <folder> [report|access|changed|readme|start]
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { appMachine } from './app-samples.ts'
import { launch, open, openApp } from './browser.ts'
import { changed, HOME, samples, saved, type Sample } from './samples.ts'

const [folder = 'shots', tab = 'report'] = process.argv.slice(2)
mkdirSync(folder, { recursive: true })
const both: Sample = { files: { ...samples.claudeRisky.files, ...samples.codexMerged.files } }
// Nothing sets a sandbox for Codex, so its access is a guess.
const guess: Sample = { trusted: false, files: { ...samples.codexSafe.files, [`${HOME}/.codex/config.toml`]: 'approval_policy = "on-request"\n' } }
const browser = await launch()
if (tab === 'start') {
  for (const width of [1280, 360]) {
    for (const state of ['list', 'wrong', 'none', 'report']) {
      const o = await openApp(browser, appMachine({ projects: state !== 'none' }).base, { viewport: { width, height: 800 } })
      if (state === 'wrong') await o.page.fill('#path', '~/code/recipe-bx')
      if (state === 'wrong') await o.page.click('.go'), await o.page.waitForSelector('#path-error:not([hidden])')
      if (state === 'report') await o.page.click('.project:has-text("recipe-box")'), await o.page.waitForSelector('#fix')
      await o.page.screenshot({ path: join(folder, `start-${state}-${width}.png`) })
      if (o.trouble.length) console.log(state, width, o.trouble)
      await o.close()
    }
  }
  await browser.close()
  process.exit()
}
if (tab === 'changed') {
  const { after, before } = changed()
  for (const width of [1280, 360]) {
    const o = await open(browser, after, { viewport: { width, height: 900 } })
    await o.page.click('#tab-changed')
    await o.page.screenshot({ path: join(folder, `changed-first-${width}.png`), fullPage: true })
    for (const [name, text] of [['wrong', 'x'], ['more', saved(before)], ['same', saved(after)]] as const) {
      await o.page.setInputFiles('#saved', { name: 'before.json', mimeType: 'application/json', buffer: Buffer.from(text) })
      await o.page.waitForSelector(name === 'wrong' ? '.wrong' : name === 'more' ? '.diff' : 'h1:has-text("Nothing changed")')
      await o.page.screenshot({ path: join(folder, `changed-${name}-${width}.png`), fullPage: true })
    }
    if (o.trouble.length) console.log(width, o.trouble)
    await o.close()
  }
  await browser.close()
  process.exit()
}
if (tab === 'readme') {
  const o = await open(browser, both, { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1.5 })
  await o.page.waitForTimeout(300) // Lets the button finish changing colour.
  await o.page.screenshot({ path: join(folder, 'report.png') })
  await o.close()
  await browser.close()
  process.exit()
}
await Promise.all([['both', both], ['guess', guess], ['clean', samples.claudeSafe], ['broken', { files: { ...samples.claudeBroken.files, ...samples.codexSafe.files } }], ['none', samples.empty]].flatMap(([name, sample]) =>
  [1280, 360].map(async (width) => {
    const o = await open(browser, sample as Sample, { viewport: { width, height: 900 } })
    if (tab === 'access' && name !== 'none') {
      await o.page.click('#tab-access')
      await o.page.locator('td button').nth(name === 'guess' ? 4 : 0).click()
    }
    await o.page.screenshot({ path: join(folder, `${tab}-${name}-${width}.png`), fullPage: true })
    if (o.trouble.length) console.log(name, width, o.trouble)
    await o.close()
  })))
await browser.close()

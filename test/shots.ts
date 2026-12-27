// Takes screenshots of made-up data: node test/shots.ts <folder> [report|access|readme]
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { launch, open } from './browser.ts'
import { HOME, samples, type Sample } from './samples.ts'

const [folder = 'shots', tab = 'report'] = process.argv.slice(2)
mkdirSync(folder, { recursive: true })
const both: Sample = { files: { ...samples.claudeRisky.files, ...samples.codexMerged.files } }
// Nothing sets a sandbox for Codex, so its access is a guess.
const guess: Sample = { trusted: false, files: { ...samples.codexSafe.files, [`${HOME}/.codex/config.toml`]: 'approval_policy = "on-request"\n' } }
const browser = await launch()
if (tab === 'readme') {
  const o = await open(browser, both, { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1.5 })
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

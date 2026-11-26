import { chromium } from '@playwright/test'

/** Captures full-page screenshots for visual review: node tests/e2e/shoot.mjs <outDir> <path> [path...] */
const [outDir, ...paths] = process.argv.slice(2)
const base = process.env.WEB_URL ?? 'http://localhost:3100'
const browser = await chromium.launch()
for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['mobile', { width: 390, height: 844 }],
]) {
  const page = await browser.newPage({ viewport })
  for (const path of paths) {
    const response = await page.goto(`${base}${path}`, { waitUntil: 'networkidle' })
    const file = `${outDir}/${name}${path.replaceAll('/', '_') || '_home'}.png`
    await page.screenshot({ path: file, fullPage: true })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    console.log(`${response?.status()} ${name} ${path} -> ${file}${overflow ? ' HORIZONTAL OVERFLOW' : ''}`)
  }
  await page.close()
}
await browser.close()

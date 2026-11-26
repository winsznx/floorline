import { expect, test } from '@playwright/test'

const shots = process.env.EVIDENCE_DIR

/** Curated judge path A+B+C: assign, accept, change, stale tap refused, reconfirm, complete. Staged transport only. */
test('demo loop: a stale tap is refused and only the current version is confirmed', async ({ page }) => {
  const snap = async (name: string) => {
    if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true })
  }
  await page.goto('/demo')
  await page.getByRole('button', { name: 'Start a staged event' }).click()
  const group = page.getByRole('region', { name: 'Staged group chat' })
  const lens = page.getByRole('region', { name: 'Sam’s glasses' })
  const log = page.getByRole('region', { name: 'Maya, coordinator' })

  await page.getByRole('button', { name: /Assign the next speaker escort/ }).click()
  await expect(group).toContainText('FL-0001 · v1')
  await expect(lens.getByRole('button', { name: 'ACCEPT' })).toBeEnabled()
  await snap('01-assigned')

  await lens.getByRole('button', { name: 'ACCEPT' }).click()
  await expect(group).toContainText('FL-0001 · v1 accepted by Sam (speaker liaison) via Floorline.')

  await page.getByRole('button', { name: /Move it to Room B/ }).click()
  await expect(lens).toContainText('Was: Room A')
  await expect(lens).toContainText('Now: Room B')
  await expect(lens.getByRole('button', { name: 'CONFIRM VERSION 2' })).toBeEnabled()
  await expect(group).toContainText('Previous acceptance applies to v1 only.')
  await snap('02-changed')

  await page.getByRole('button', { name: /Replay a tap on the old version/ }).click()
  await expect(log).toContainText('409 STALE_REVISION')
  await expect(group).not.toContainText('v2 accepted')
  await snap('03-stale-refused')

  await lens.getByRole('button', { name: 'CONFIRM VERSION 2' }).click()
  await expect(group).toContainText('FL-0001 · v2 accepted by Sam (speaker liaison) via Floorline.')

  await lens.getByRole('button', { name: 'MARK COMPLETE' }).click()
  await expect(group).toContainText(
    'FL-0001 · v2 completed by Sam (speaker liaison) (self-reported) via Floorline.',
  )
  await snap('04-completed')
})

test('public pages render without horizontal overflow on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  for (const path of ['/', '/docs', '/demo', '/privacy', '/terms', '/sign-in']) {
    const res = await page.goto(path)
    expect(res?.status(), path).toBe(200)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflow, `${path} overflows`).toBe(false)
  }
})

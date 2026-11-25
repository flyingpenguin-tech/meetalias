import { expect, test } from '@playwright/test'

test('weekly hours still show the saved times after saving and after a reload', async ({ page }) => {
  await page.goto('/api/auth/test-login?email=hours@hooli.test')
  await page.goto('/settings')
  await page.getByRole('switch', { name: 'Tuesday' }).check()
  await page.getByLabel('Tuesday start').selectOption('08:30')
  await page.getByRole('button', { name: 'Save hours' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  // React resets a form after its action; the selects must not fall back to their first option (00:00)
  await expect(page.getByLabel('Tuesday start')).toHaveValue(String(8 * 60 + 30))
  await expect(page.getByLabel('Tuesday end')).toHaveValue(String(17 * 60))
  await page.reload()
  await expect(page.getByLabel('Tuesday start')).toHaveValue(String(8 * 60 + 30))
})

test('changing weekly hours changes the times on the booking page', async ({ page, request }) => {
  await page.goto('/api/auth/test-login?email=rehours@hooli.test')
  await page.goto('/settings')
  const save = async (start: string, end: string) => {
    await page.getByRole('switch', { name: 'Monday' }).check()
    await page.getByLabel('Monday start').selectOption(start)
    await page.getByLabel('Monday end').selectOption(end)
    await page.getByRole('button', { name: 'Copy Monday to all days' }).click()
    await page.getByRole('button', { name: 'Save hours' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  }
  await save('09:00', '10:00')
  await page.getByRole('button', { name: 'New meeting type' }).click()
  await page.getByLabel(/^Booking page/).fill('rehours')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Chat')
  await page.getByRole('button', { name: 'Add meeting type' }).click()
  await expect(page.getByText('/rehours/chat')).toBeVisible()

  const hours = async () => {
    const from = new Date(Date.now() + 2 * 86400_000), to = new Date(Date.now() + 9 * 86400_000)
    const r = await request.get(`/api/slots?handle=rehours&type=chat&from=${from.toISOString()}&to=${to.toISOString()}`)
    const { slots } = await r.json()
    return [...new Set((slots as string[]).map((s) => new Date(s).getUTCHours()))].sort()
  }
  const before = await hours()
  expect(before.length).toBeGreaterThan(0)

  await save('13:00', '15:00')
  await expect.poll(hours, { timeout: 10_000 }).toHaveLength(2)

  // and a second change from the same page, without a reload
  await page.getByLabel('Monday start').selectOption('16:00')
  await page.getByLabel('Monday end').selectOption('17:00')
  await page.getByRole('button', { name: 'Copy Monday to all days' }).click()
  await page.getByRole('button', { name: 'Save hours' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  await expect.poll(hours).toHaveLength(1)
})

test('turning a day off stays off after saving', async ({ page }) => {
  await page.goto('/api/auth/test-login?email=dayoff@hooli.test')
  await page.goto('/settings')
  await page.getByRole('switch', { name: 'Monday' }).check()
  await page.getByRole('button', { name: 'Copy Monday to all days' }).click()
  await page.getByRole('button', { name: 'Save hours' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  await page.getByRole('switch', { name: 'Wednesday' }).uncheck()
  // the first "Saved" is still showing, so wait for this save's server action itself before reloading
  const saving = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/settings')
  await page.getByRole('button', { name: 'Save hours' }).click()
  await saving
  await expect(page.getByRole('switch', { name: 'Wednesday' })).not.toBeChecked()
  await page.reload()
  await expect(page.getByRole('switch', { name: 'Wednesday' })).not.toBeChecked()
})

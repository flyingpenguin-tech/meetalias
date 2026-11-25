import { expect, test, type Page } from '@playwright/test'
import { confirmLink } from './db'

const FP = 'http://localhost:3100'
const OPS = 'http://northwind.localhost:3100'
const PERSONAL = 'http://personal.localhost:3100'

/** Signs in on one brand's domain and opens an all-day "Intro call" there. */
async function openBooking(page: Page, origin: string) {
  await page.goto(`${origin}/api/auth/test-login?email=multi@hooli.test`)
  await page.goto(`${origin}/settings`)
  await page.getByRole('switch', { name: 'Monday' }).check()
  await page.getByLabel('Monday start').selectOption('00:00')
  await page.getByLabel('Monday end').selectOption('24:00')
  await page.getByRole('button', { name: 'Copy Monday to all days' }).click()
  await page.getByRole('button', { name: 'Save hours' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  await page.getByRole('button', { name: 'New meeting type' }).click()
  await page.getByLabel(/^Booking page/).fill('multi')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Intro call')
  await page.getByText('More options').click()
  await page.getByLabel('Minimum notice').fill('0')
  await page.getByRole('button', { name: 'Add meeting type' }).click()
  await expect(page.getByText('/multi/intro-call')).toBeVisible()
}

test('a slot booked on Northwind disappears from the same person’s Hooli page', async ({ page, browser }) => {
  await openBooking(page, FP)
  await openBooking(page, OPS)
  await expect(page.getByRole('banner').getByRole('img', { name: 'Northwind' })).toBeVisible()

  const client = await (await browser.newContext()).newPage()
  await client.goto(`${OPS}/multi/intro-call`)
  const day = client.locator('.bk-slots')
  const dayLabel = (await day.getAttribute('aria-label'))!
  const slot = day.getByRole('button').first()
  const time = (await slot.textContent())!
  await slot.click()
  await client.getByLabel('Your name').fill('Jane Doe')
  await client.getByLabel('Email').fill('jane@initech.com')
  await client.getByRole('button', { name: 'Confirm booking' }).click()
  await expect(client.getByRole('status')).toContainText('Check your email')
  await client.goto(`${OPS}${await confirmLink()}`)
  await client.getByRole('button', { name: 'Confirm booking' }).click()
  await expect(client.getByRole('status')).toContainText('You’re booked!')
  await expect(client.getByRole('link', { name: /^http:\/\/northwind\.localhost:3100\/m\// })).toBeVisible()

  await client.goto(`${FP}/multi/intro-call`)
  const sameDay = client.getByRole('group', { name: dayLabel })
  await expect(sameDay.getByRole('button').first()).toBeVisible()
  await expect(sameDay.getByRole('button', { name: time, exact: true })).toHaveCount(0)

  // every dashboard lists all sites, tagged; the meeting itself opens on its own site
  await page.goto(`${OPS}/`)
  await expect(page.locator('.mlist').getByRole('link', { name: 'Intro call: Jane Doe' })).toBeVisible()
  await page.goto(`${FP}/api/auth/test-login?email=multi@hooli.test`)
  const row = page.locator('.mitem', { hasText: 'Intro call: Jane Doe' })
  await expect(row.locator('.site-tag')).toHaveText('Northwind')
  await expect(row.getByRole('link', { name: 'Intro call: Jane Doe' })).toHaveAttribute('href', new RegExp(`^${OPS}/meetings/\\d+$`))
  await page.getByLabel('Site').selectOption({ label: 'Hooli' })
  await expect(page).toHaveURL(/site=hooli/)
  await expect(page.locator('.mlist').getByRole('link', { name: 'Intro call: Jane Doe' })).toHaveCount(0)

  // a booking link opened on a domain where this person has no pages goes to the right one
  await client.goto(`${PERSONAL}/multi`)
  await expect(client).toHaveURL(`${FP}/multi`)
})

test('only the owner can sign in on the personal domain', async ({ page }) => {
  const refused = await page.goto(`${PERSONAL}/api/auth/test-login?email=ana@hooli.test`)
  expect(refused?.status()).toBe(403)
  await page.goto(`${PERSONAL}/`)
  await expect(page).toHaveURL(`${PERSONAL}/login`)

  await page.goto(`${PERSONAL}/api/auth/test-login?email=admin@hooli.test`)
  await expect(page).toHaveURL(`${PERSONAL}/`)
  await expect(page.getByRole('banner')).toContainText('Mira Novak Meetings')
})

test('an admin renames a brand, changes its colour and logo; public pages show it at once; staff cannot get in', async ({ page, browser }) => {
  const staff = await browser.newPage()
  await staff.goto(`${FP}/api/auth/test-login?email=ana@hooli.test`)
  expect((await staff.goto(`${FP}/admin/brands`))?.status()).toBe(404)

  await page.goto(`${PERSONAL}/api/auth/test-login?email=admin@hooli.test`)
  await page.goto(`${PERSONAL}/admin/brands`)
  const row = page.getByRole('listitem').filter({ hasText: 'Mira Novak' })
  await expect(row.getByRole('link', { name: new RegExp(PERSONAL.replace(/^https?:\/\//, '')) })).toBeVisible() // the domain is shown, not editable
  await page.getByRole('button', { name: 'Edit Mira Novak' }).click()
  await row.getByLabel('Name', { exact: true }).fill('Mira Test')
  await row.getByLabel('Accent colour').fill('#14532d')
  await row.getByRole('button', { name: 'Save brand' }).click()
  await expect(page.getByRole('button', { name: 'Edit Mira Test' })).toBeVisible() // saved: the form closes, the row follows the new name
  await page.getByRole('button', { name: 'Edit Mira Test' }).click()
  const renamed = page.getByRole('listitem').filter({ hasText: 'Mira Test' })
  await renamed.getByLabel(/^Logo/).setInputFiles('e2e/brands/logo.png')
  await renamed.getByRole('button', { name: 'Upload logo' }).click()
  await expect(renamed.getByRole('img', { name: 'Mira Test logo' })).toBeVisible()

  const visitor = await browser.newPage()
  await visitor.goto(`${PERSONAL}/m/nope`) // a public page
  await expect(visitor.getByRole('banner')).toContainText('Mira Test Meetings')
  await expect(visitor.locator('header.top .brand img')).toBeVisible() // decorative (alt="") next to the name
  expect(await visitor.evaluate(() => getComputedStyle(document.body).getPropertyValue('--accent').trim())).toBe('#14532d')
})

test('an admin adds a brand: it waits for DNS with the records to create, Verify says what is missing, and it can be deleted', async ({ page }) => {
  await page.goto(`${FP}/api/auth/test-login?email=admin@hooli.test`)
  await page.getByRole('link', { name: 'Brands' }).click()
  await page.getByRole('button', { name: 'New brand' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Vandelay')
  await page.getByLabel(/^Domain/).fill('meet.vandelay.invalid')
  await page.getByRole('button', { name: 'Add brand' }).click()

  const row = page.getByRole('listitem').filter({ hasText: 'Vandelay' })
  await expect(row.getByText('Waiting for DNS')).toBeVisible()
  await expect(row.getByRole('cell', { name: '_meetings.meet.vandelay.invalid' })).toBeVisible()
  await expect(row.getByRole('cell', { name: /^[0-9a-f]{32}$/ })).toBeVisible()
  await row.getByRole('button', { name: 'Verify Vandelay' }).click()
  await expect(row.getByRole('alert')).toContainText('TXT record _meetings.meet.vandelay.invalid')

  // not live: unknown to the rest of the app
  await page.goto(`${FP}/new`)
  await expect(page.getByText('Vandelay')).toHaveCount(0)

  await page.goto(`${FP}/admin/brands`)
  await page.getByRole('button', { name: 'Delete Vandelay' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Vandelay' })).toHaveCount(0)
})

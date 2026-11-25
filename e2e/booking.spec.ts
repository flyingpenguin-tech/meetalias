import { expect, test } from '@playwright/test'
import { confirmLink } from './db'

test('host sets up booking; a client books, reschedules and cancels via the emailed link', async ({ page, browser }) => {
  // host: profile, hours (all day, every day, so there are always slots), one meeting type
  await page.goto('/api/auth/test-login?email=host@hooli.test')
  await page.getByRole('link', { name: 'Booking settings' }).click()
  await page.getByRole('switch', { name: 'Monday' }).check()
  await page.getByLabel('Monday start').selectOption('00:00')
  await page.getByLabel('Monday end').selectOption('24:00')
  await page.getByRole('button', { name: 'Copy Monday to all days' }).click()
  await page.getByRole('button', { name: 'Save hours' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()

  await page.getByRole('button', { name: 'New meeting type' }).click()
  await page.getByLabel(/^Booking page/).fill('host')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Intro call')
  await expect(page.getByRole('textbox', { name: 'Link', exact: true })).toHaveValue('intro-call')
  await page.getByText('More options').click()
  await page.getByLabel('Minimum notice').fill('0')
  await page.getByRole('button', { name: 'Add meeting type' }).click()
  await expect(page.getByText('/host/intro-call')).toBeVisible()

  await page.getByRole('button', { name: 'Edit page host' }).click()
  await page.getByLabel(/^Title/).fill('Quick intro calls')
  await page.getByLabel(/^Intro/).fill('Pick a time that suits you.')
  await page.getByRole('button', { name: 'Save', exact: true }).first().click()
  await expect(page.getByText('Quick intro calls')).toBeVisible()

  // client: fresh browser, not logged in
  const client = await (await browser.newContext()).newPage()
  await client.goto('/host')
  await expect(client.getByRole('heading', { name: 'Quick intro calls' })).toBeVisible()
  await expect(client.getByRole('link', { name: 'MeetAlias' })).toHaveAttribute('href', 'https://meetalias.com')
  await expect(client.getByText('Pick a time that suits you.')).toBeVisible()
  await client.getByRole('link', { name: 'Intro call' }).click()
  // a later day, not today: late in the evening today may have only a few slots left
  await client.locator('.bk-day.free').nth(1).click()
  await client.locator('.bk-slot').nth(2).click()
  await client.getByLabel('Your name').fill('Jane Doe')
  await client.getByLabel('Email').fill('jane@globex.com')
  await client.getByLabel(/^Company/).fill('Globex')
  await client.getByRole('button', { name: 'Confirm booking' }).click()
  await expect(client.getByRole('status')).toContainText('Check your email')

  // host sees it waiting, not yet a meeting
  await page.goto('/')
  await expect(page.getByText('waiting for confirmation')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Confirm Jane Doe <jane@globex.com>' })).toBeVisible()

  // client opens the emailed link; opening alone books nothing, the button does
  await client.goto(await confirmLink())
  await expect(client.getByRole('heading', { name: 'Confirm your booking' })).toBeVisible()
  await client.getByRole('button', { name: 'Confirm booking' }).click()
  await expect(client.getByRole('status')).toContainText('You’re booked!')
  // the client sees a fixed title, never their own typed text; the link name ends in a random suffix
  await expect(client.getByRole('heading', { name: 'Intro call with host' })).toBeVisible()
  await expect(client.getByRole('link', { name: /\/m\/jane-doe-intro-call-[a-z2-9]{4}$/ })).toBeVisible()

  // reschedule from the manage page
  await client.getByText('Need to change plans?').click()
  await client.locator('.bk-day.free').nth(2).click()
  await client.locator('.bk-slot').nth(5).click()
  await client.getByRole('button', { name: 'Move to this time' }).click()
  await expect(client.getByRole('status')).toContainText('Moved')

  // host sees the booking, linked to the new client
  await page.goto('/')
  await expect(page.locator('.mlist').getByRole('link', { name: 'Intro call: Jane Doe' })).toBeVisible()
  await expect(page.locator('.mmeta', { hasText: 'Globex' })).toBeVisible()
  await expect(page.getByText('rescheduled', { exact: true })).toBeVisible()

  // cancel
  await client.getByText('Need to change plans?').click()
  await client.getByLabel(/^Reason/).fill('Plans changed')
  await client.getByRole('button', { name: 'Cancel meeting' }).click()
  await client.getByRole('dialog').getByRole('button', { name: 'Cancel meeting' }).click()
  await expect(client.getByRole('status')).toContainText('Cancelled')
  await expect(client.getByText('This meeting has been cancelled.')).toBeVisible()

  await client.goto('/b/not-a-token')
  await expect(client.getByRole('heading', { name: 'Link not valid' })).toBeVisible()
})

test('reserved and unknown handles', async ({ page }) => {
  await page.goto('/nobody-here')
  await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible()
  await page.goto('/api/auth/test-login?email=ana@hooli.test')
  await page.goto('/settings')
  await page.getByRole('button', { name: 'New meeting type' }).click()
  await page.getByLabel(/^Booking page/).fill('clients')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Intro call')
  await page.getByRole('button', { name: 'Add meeting type' }).click()
  await expect(page.getByText('“clients” is reserved, pick another.')).toBeVisible()
})

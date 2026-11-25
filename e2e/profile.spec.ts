import { expect, test } from '@playwright/test'

test.use({ timezoneId: 'Europe/Zagreb' })

test('profile: name and headline show on the booking page; the browser timezone is suggested', async ({ page, browser }) => {
  await page.goto('/api/auth/test-login?email=prof@hooli.test')
  await page.getByRole('link', { name: /Your profile/ }).click()
  await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible()

  // new users start on UTC; the computer's timezone is offered
  await expect(page.getByLabel(/^Your timezone/)).toHaveValue('UTC')
  await page.getByRole('button', { name: 'Use it' }).click()
  await expect(page.getByLabel(/^Your timezone/)).toHaveValue('Europe/Zagreb')
  await page.getByRole('button', { name: 'Save' }).nth(1).click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  await expect(page.getByLabel(/^Your timezone/)).toHaveValue('Europe/Zagreb') // still shown after React's form reset
  await expect(page.getByRole('button', { name: 'Use it' })).toHaveCount(0)

  await page.getByLabel(/^Name/).fill('Professor Prof')
  await page.getByLabel(/^Headline/).fill('Head of testing')
  await page.getByRole('button', { name: 'Save' }).first().click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' }).first()).toBeVisible()

  // signing in again keeps the chosen name
  await page.goto('/api/auth/test-login?email=prof@hooli.test')
  await page.goto('/settings')
  await page.getByRole('button', { name: 'New meeting type' }).click()
  await page.getByLabel(/^Booking page/).fill('prof')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Intro')
  await page.getByRole('button', { name: 'Add meeting type' }).click()
  await page.getByText('/prof/intro').waitFor()

  const visitor = await (await browser.newContext()).newPage()
  await visitor.goto('/prof')
  await expect(visitor.getByText('Professor Prof')).toBeVisible()
  await expect(visitor.getByText('Head of testing')).toBeVisible()
})

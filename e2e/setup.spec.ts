import { expect, test } from '@playwright/test'
import { E2E_MS_SETUP_DB, setupLink } from './db'

const SITE = 'http://localhost:3101' // a fresh install: no Google settings, no brands

test('a fresh install: setup link, Google test sign-in, first brand, then a meeting; teammates can sign in', async ({ page, browser }) => {
  await page.goto(`${SITE}/`)
  await expect(page.getByRole('heading', { name: 'Not set up yet' })).toBeVisible()
  await page.goto(`${SITE}/clients`)
  await expect(page.getByRole('heading', { name: 'Not set up yet' })).toBeVisible() // every page, not only /

  const link = await setupLink()
  await page.goto(`${SITE}${link}`)
  await expect(page.getByRole('heading', { name: 'Set up Meetings' })).toBeVisible()
  await expect(page.getByText(`${SITE}/api/auth/callback`)).toBeVisible() // the redirect URI to paste into Google

  // a personal account is refused, nothing is saved
  await page.getByLabel('Client ID').fill('meetings-test.apps.googleusercontent.com')
  await page.getByLabel(/^Client secret/).fill('GOCSPX-test-secret')
  await page.getByLabel(/^Test account/).fill('someone@gmail.com')
  await page.getByRole('button', { name: 'Test sign-in with Google' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'not a personal Gmail' })).toBeVisible()
  await expect(page.getByLabel(/^Client secret/)).toHaveValue('') // never filled back in

  await page.getByLabel('Client ID').fill('meetings-test.apps.googleusercontent.com')
  await page.getByLabel(/^Client secret/).fill('GOCSPX-test-secret')
  await page.getByLabel(/^Test account/).fill('owner@acme.test')
  await page.getByRole('button', { name: 'Test sign-in with Google' }).click()
  await expect(page.getByText('Google is connected for @acme.test')).toBeVisible()

  await page.getByLabel(/^Name/).fill('Acme')
  await page.getByRole('button', { name: 'Finish setup' }).click()
  await expect(page.getByRole('heading', { name: 'All meetings' })).toBeVisible() // signed in, as admin
  await expect(page.getByRole('banner')).toContainText('Acme Meetings')

  // the link is used up
  const reuse = await browser.newPage()
  await reuse.goto(`${SITE}${link}`)
  await expect(reuse).toHaveURL(`${SITE}/login`) // set up now: it just goes to the site

  await page.goto(`${SITE}/new`)
  await page.getByLabel('Title').fill('First meeting')
  await page.getByLabel(/^Start/).fill('2030-05-06T10:00')
  await page.getByRole('button', { name: 'Create and send invites' }).click()
  await expect(page.getByRole('status')).toHaveText('Meeting created and invites sent.')

  // the signer is admin; a teammate from the same Workspace can sign in
  await page.goto(`${SITE}/profile`)
  await expect(page.getByRole('heading', { name: 'Team access' })).toBeVisible()
  const mate = await browser.newPage()
  await mate.goto(`${SITE}/api/auth/test-login?email=mate@acme.test`)
  await expect(mate.getByRole('heading', { name: 'My meetings' })).toBeVisible()
  expect((await mate.goto(`${SITE}/api/auth/test-login?email=x@other.test`))?.status()).toBe(403)
})

test('a fresh install set up with Microsoft 365: the Entra steps, a refused guest, then the site and a Teams meeting', async ({ page, browser }) => {
  const MS = 'http://localhost:3102'
  const link = await setupLink(E2E_MS_SETUP_DB)
  await page.goto(`${MS}${link}`)
  await page.getByRole('link', { name: 'Microsoft 365' }).click()
  await expect(page.getByText('Grant admin consent for')).toBeVisible()
  await expect(page.getByText(`${MS}/api/auth/callback`)).toBeVisible()
  await expect(page.getByText('Calendars.ReadWrite', { exact: true })).toBeVisible()

  const fill = async (fail = '') => {
    await page.getByLabel('Directory (tenant) ID').fill('11111111-2222-3333-4444-555555555555')
    await page.getByLabel('Application (client) ID').fill('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
    await page.getByLabel(/^Client secret value/).fill('ms~test-secret-value')
    await page.getByLabel(/^Secret expires/).fill(new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10))
    await page.getByLabel(/^Test account/).fill('owner@contoso.test')
    await page.getByLabel(/^Make it fail/).selectOption(fail)
    await page.getByRole('button', { name: 'Test sign-in with Microsoft' }).click()
  }
  // the secret ID instead of its value is caught before anything happens
  await page.getByLabel('Directory (tenant) ID').fill('11111111-2222-3333-4444-555555555555')
  await page.getByLabel('Application (client) ID').fill('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
  await page.getByLabel(/^Client secret value/).fill('0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0')
  await page.getByLabel(/^Secret expires/).fill('2099-01-01')
  await page.getByRole('button', { name: 'Test sign-in with Microsoft' }).click()
  await expect(page.getByText('That’s the Secret ID')).toBeVisible()

  await fill('guest')
  await expect(page.getByRole('alert').filter({ hasText: 'Guest accounts can’t sign in' })).toBeVisible()

  await fill()
  await expect(page.getByText('Microsoft 365 is connected')).toBeVisible()
  await page.getByLabel(/^Name/).fill('Contoso')
  await page.getByRole('button', { name: 'Finish setup' }).click()
  await expect(page.getByRole('heading', { name: 'All meetings' })).toBeVisible()

  await page.goto(`${MS}/new`)
  await page.getByLabel('Title').fill('First Teams meeting')
  await page.getByLabel(/^Start/).fill('2030-05-06T10:00')
  await page.getByRole('button', { name: /^Create/ }).click()
  await expect(page.getByRole('status')).toContainText('Meeting created')

  // the connection page shows the tenant and the expiry, never the secret
  await page.goto(`${MS}/admin/google`)
  await expect(page.getByRole('heading', { name: 'Microsoft connection' })).toBeVisible()
  await expect(page.getByText('11111111-2222-3333-4444-555555555555')).toBeVisible()
  await expect(page.locator('body')).not.toContainText('ms~test-secret-value')

  // a colleague on another domain of the tenant signs in, and the sign-in page talks Microsoft
  const out = await browser.newPage()
  await out.goto(`${MS}/login`)
  await expect(out.getByRole('link', { name: 'Sign in with Microsoft' })).toBeVisible()
  await out.goto(`${MS}/api/auth/test-login?email=mate@fabrikam.test`)
  await expect(out.getByRole('heading', { name: 'My meetings' })).toBeVisible()
})

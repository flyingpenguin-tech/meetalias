import { expect, test } from '@playwright/test'

test('create a client with a contact, book a recurring meeting for it, see it in the client history', async ({ page }) => {
  await page.goto('/api/auth/test-login?email=mira@hooli.test')
  await page.getByRole('link', { name: 'Clients' }).click()

  await page.locator('summary', { hasText: 'New client' }).click()
  await page.getByLabel('Company name').fill('Acme')
  await page.getByRole('button', { name: 'Add client' }).click()
  await expect(page.getByRole('heading', { name: 'Acme' })).toBeVisible()

  await page.getByRole('button', { name: 'Add contact' }).click()
  await page.getByLabel('Email').last().fill('wile@acme.com')
  await page.getByLabel('Name', { exact: true }).last().fill('Wile')
  await page.getByRole('button', { name: 'Add contact' }).click()
  await expect(page.getByRole('link', { name: 'wile@acme.com' })).toBeVisible()

  await page.getByRole('link', { name: 'New meeting with Acme' }).click()
  await page.getByLabel('Title').fill('Weekly sync')
  await page.getByLabel('Client').selectOption({ label: 'Acme' })
  await expect(page.getByRole('list', { name: 'Chosen attendees' }).getByRole('listitem')).toHaveText([/Wile.*wile@acme\.com/])
  await expect(page.getByText('/m/acme-weekly-sync')).toBeVisible() // slug suggestion uses client + title
  await page.getByLabel(/^Start/).fill('2030-05-06T10:00')
  await page.getByLabel('Repeats').selectOption('Weekly')
  await page.getByRole('button', { name: 'Create and send invites' }).click()

  await expect(page.getByRole('status')).toHaveText('Meeting created and invites sent.')
  await expect(page.getByRole('heading', { name: 'Weekly sync Weekly' })).toBeVisible()
  await page.getByRole('link', { name: 'Acme', exact: true }).click()

  await expect(page.getByRole('heading', { name: 'Upcoming meetings' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Weekly sync' })).toBeVisible()

  // search finds the client by contact email
  await page.goto('/clients?q=wile')
  await expect(page.getByRole('link', { name: 'Acme', exact: true })).toBeVisible()

  // delete: back to the list, client gone
  await page.getByRole('link', { name: 'Acme', exact: true }).click()
  await page.getByText('Delete', { exact: true }).click()
  await page.getByRole('button', { name: 'Delete client' }).click()
  await expect(page).toHaveURL(/\/clients$/)
  await expect(page.getByRole('link', { name: 'Acme', exact: true })).toHaveCount(0)
})

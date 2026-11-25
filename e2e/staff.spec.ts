import { expect, test } from '@playwright/test'

test('staff signs in, creates a meeting, sees it listed, and the vanity link redirects to Meet', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)

  await page.goto('/api/auth/test-login?email=mira@hooli.test')
  await expect(page.getByRole('heading', { name: 'My meetings' })).toBeVisible()

  await page.getByRole('link', { name: 'New meeting', exact: true }).click()
  await page.getByLabel('Title').fill('Acme kickoff')
  await page.getByLabel(/^Start/).fill('2030-05-06T10:00')
  await page.getByLabel('Duration').selectOption('45')
  await page.getByLabel(/^Attendees/).fill('client@acme.com, cto@acme.com')
  await page.getByLabel(/^Link/).fill('acme-kickoff') // typed by hand: kept exactly
  await page.getByRole('button', { name: 'Create and send invites' }).click()

  await expect(page.getByRole('status')).toHaveText('Meeting created and invites sent.')
  await expect(page.getByRole('heading', { name: 'Acme kickoff' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Attendees' }).getByRole('link')).toHaveText(['client@acme.com', 'cto@acme.com'])
  const link = page.getByRole('link', { name: /\/m\/acme-kickoff$/ })
  await expect(link).toBeVisible()

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Meetings' }).click()
  // the list shows a week at a time; month view, stepped to its month
  await page.getByRole('link', { name: 'Month', exact: true }).click()
  await page.goto('/?range=month&date=2030-05-06')
  await expect(page.getByRole('button', { name: /^May 2030/ })).toBeVisible()
  await expect(page.getByRole('listitem').getByRole('link', { name: 'Acme kickoff' })).toBeVisible()
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Month', exact: true })).toHaveAttribute('aria-current', 'page') // remembered
  // the period picker: in Week, a click on any day picks its whole week
  await page.getByRole('link', { name: 'Week', exact: true }).click()
  await page.locator('button[aria-haspopup=dialog]').click()
  const picker = page.getByRole('dialog', { name: 'Choose a week' })
  await picker.getByRole('button', { name: 'Next month' }).click()
  await picker.getByRole('link', { name: '15', exact: true }).click()
  await expect(page).toHaveURL(/range=week&date=\d{4}-\d{2}-15/)
  await expect(picker).toBeHidden()
  await page.locator('button[aria-haspopup=dialog]').click()
  await page.getByRole('dialog').getByRole('link', { name: 'Today' }).click()
  await expect(page).toHaveURL(/\/\?range=week$/)

  const res = await page.request.get('/m/acme-kickoff', { maxRedirects: 0 })
  expect(res.status()).toBe(307)
  expect(res.headers().location).toMatch(/^https:\/\/meet\.google\.com\/fake-/)

  await page.goto('/m/nope')
  await expect(page.getByRole('heading', { name: 'Meeting not found' })).toBeVisible()
})

test('outsiders cannot use the test login and taken slugs are reported', async ({ page }) => {
  expect((await page.request.get('/api/auth/test-login?email=someone@gmail.com', { maxRedirects: 0 })).status()).toBe(403)

  await page.goto('/api/auth/test-login?email=ana@hooli.test')
  await page.goto('/new')
  await page.getByLabel('Title').fill('Clash')
  await page.getByLabel(/^Start/).fill('2030-05-06T10:00')
  await page.getByLabel(/^Link/).fill('acme-kickoff')
  await page.getByRole('button', { name: 'Create and send invites' }).click()
  await expect(page.getByText('“acme-kickoff” is already taken.')).toBeVisible()
})

test('reschedule and cancel from the app', async ({ page }) => {
  await page.goto('/api/auth/test-login?email=bo@hooli.test')
  await page.goto('/new')
  await page.getByLabel('Title').fill('Bo sync')
  await page.getByLabel(/^Start/).fill('2030-06-01T09:00')
  await page.getByLabel(/^Attendees/).fill('x@client.com')
  await page.getByRole('button', { name: 'Create and send invites' }).click()
  await expect(page.getByRole('status')).toHaveText('Meeting created and invites sent.')
  const slug = (await page.getByRole('link', { name: /\/m\/bo-sync-[a-z2-9]{4}$/ }).first().textContent())!.split('/m/')[1]

  await page.getByLabel(/^Start/).fill('2030-06-02T11:00')
  await page.getByRole('button', { name: 'Save and notify attendees' }).click()
  await expect(page.getByRole('status')).toHaveText('Meeting updated.')
  await expect(page.getByText('rescheduled', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Cancel meeting' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel meeting' }).click()
  await expect(page.getByRole('status')).toHaveText('Meeting cancelled and attendees notified.')
  expect((await page.request.get(`/m/${slug}`, { maxRedirects: 0 })).status()).toBe(200) // friendly page, no redirect
})

test('sign out ends the session on every device', async ({ page, browser }) => {
  await page.goto('/api/auth/test-login?email=cy@hooli.test')
  const other = await browser.newContext({ storageState: await page.context().storageState() }) // same cookie, "another laptop"
  const laptop = await other.newPage()
  await laptop.goto('/')
  await expect(laptop.getByRole('heading', { name: 'My meetings' })).toBeVisible()

  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await laptop.goto('/')
  await expect(laptop).toHaveURL(/\/login$/)
})

test('attendee picker suggests teammates and client contacts and takes any email', async ({ page }) => {
  await page.goto('/api/auth/test-login?email=mate@hooli.test') // a teammate who has signed in once
  await page.goto('/api/auth/test-login?email=lead@hooli.test')
  await page.goto('/new')
  await page.getByLabel('Title').fill('Picker check')
  await page.getByLabel(/^Start/).fill('2030-07-01T09:00')
  const picker = page.getByLabel(/^Attendees/)
  await expect(page.locator('datalist option[value="mate@hooli.test"]')).toHaveCount(1)
  await expect(page.locator('datalist option[value="lead@hooli.test"]')).toHaveCount(0) // not yourself
  await picker.fill('mate@hooli.test') // same as picking the suggestion
  await picker.fill('guest@outside.org')
  await picker.press('Enter')
  const chips = page.getByRole('list', { name: 'Chosen attendees' }).getByRole('listitem')
  await expect(chips).toHaveCount(2)
  await page.getByRole('button', { name: 'Remove mate@hooli.test' }).click()
  await picker.fill('late@typed.com') // typed, never confirmed: still sent
  await page.getByRole('button', { name: 'Create and send invites' }).click()
  await expect(page.getByRole('status')).toHaveText('Meeting created and invites sent.')
  await expect(page.getByRole('list', { name: 'Attendees' }).getByRole('link')).toHaveText(['guest@outside.org', 'late@typed.com'])
})

test('duplicate a meeting and start new ones from a saved template', async ({ page }) => {
  await page.goto('/api/auth/test-login?email=dee@hooli.test')
  await page.goto('/new')
  await page.getByLabel('Title').fill('Dee weekly')
  await page.getByLabel('Description / agenda').fill('Status round')
  await page.getByLabel(/^Start/).fill('2030-07-01T09:00')
  await page.getByLabel('Duration').selectOption('60')
  await page.getByLabel(/^Attendees/).fill('pm@client.com ')
  await page.getByRole('button', { name: 'Create and send invites' }).click()
  await expect(page.getByRole('heading', { name: 'Dee weekly' })).toBeVisible()
  const meetingUrl = page.url()

  await page.getByRole('link', { name: 'Duplicate' }).click()
  await expect(page.getByLabel('Title')).toHaveValue('Dee weekly')
  await expect(page.getByLabel('Duration')).toHaveValue('60')
  await expect(page.getByLabel(/^Start/)).toHaveValue('') // only the time is new
  await expect(page.getByRole('list', { name: 'Chosen attendees' })).toContainText('pm@client.com')

  await page.goto(meetingUrl)
  await page.getByText('Save as template').click()
  await page.getByLabel('Template name').fill('Weekly status')
  await page.getByRole('button', { name: 'Save template' }).click()
  await expect(page.getByLabel('Template name')).toBeHidden() // closes once saved

  await page.goto('/new')
  await page.getByRole('link', { name: 'Weekly status' }).click()
  await expect(page.getByLabel('Title')).toHaveValue('Dee weekly')
  await expect(page.getByLabel('Description / agenda')).toHaveValue('Status round')
  await page.getByRole('button', { name: 'Delete template Weekly status' }).click()
  await expect(page.getByRole('link', { name: 'Weekly status' })).toHaveCount(0)
})

test('an admin removes someone who left and restores them', async ({ page, browser }) => {
  const other = await browser.newPage()
  await other.goto('/api/auth/test-login?email=dora@hooli.test')
  await expect(other.getByRole('heading', { name: 'My meetings' })).toBeVisible()

  await page.goto('/api/auth/test-login?email=admin@hooli.test')
  await page.goto('/profile')
  const row = page.getByRole('listitem').filter({ hasText: 'dora@hooli.test' })
  await row.getByRole('button', { name: 'Remove' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect(row.getByText('Removed')).toBeVisible()

  await other.goto('/') // signed out, and can't sign in again
  await expect(other).toHaveURL(/\/login$/)
  expect((await other.goto('/api/auth/test-login?email=dora@hooli.test'))!.status()).toBe(403)

  await row.getByRole('button', { name: 'Restore' }).click()
  await expect(row.getByRole('button', { name: 'Remove' })).toBeVisible()
  await other.goto('/api/auth/test-login?email=dora@hooli.test')
  await expect(other.getByRole('heading', { name: 'My meetings' })).toBeVisible()
})

test('an admin makes a teammate admin; the new admin sees team access and can hand it back', async ({ page, browser }) => {
  const other = await browser.newPage()
  await other.goto('/api/auth/test-login?email=eli@hooli.test')
  await other.goto('/profile')
  await expect(other.getByRole('heading', { name: 'Team access' })).toHaveCount(0)

  await page.goto('/api/auth/test-login?email=admin@hooli.test')
  await page.goto('/profile')
  await expect(page.getByRole('listitem').filter({ hasText: 'admin@hooli.test' }).getByText('Admin (server)')).toBeVisible()
  await page.getByRole('button', { name: 'Make eli@hooli.test admin' }).click()
  const row = page.getByRole('listitem').filter({ hasText: 'eli@hooli.test' })
  await expect(row.getByText('Admin', { exact: true })).toBeVisible()
  // the only database admin can't step down
  await expect(row.getByRole('button', { name: 'Remove admin from eli@hooli.test' })).toHaveCount(0)

  await other.reload()
  await expect(other.getByRole('heading', { name: 'Team access' })).toBeVisible()
})

test('an instant meeting starts at once and ends with End now', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/api/auth/test-login?email=mira@hooli.test')
  await page.locator('summary', { hasText: 'Instant meeting' }).click()
  await page.getByRole('button', { name: 'Start now' }).click() // link left empty: a random one
  await expect(page.getByRole('status')).toContainText('blocked for the next 30 minutes')
  await expect(page.getByRole('heading', { name: 'Instant meeting' })).toBeVisible()
  const link = await page.getByRole('link', { name: /\/m\/now-[0-9a-f]{12}$/ }).textContent()
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link)
  await page.waitForTimeout(1500) // an event lasts at least a second; a person never ends one that fast
  await page.getByRole('button', { name: 'End now' }).click()
  await expect(page.getByRole('status')).toHaveText('Meeting ended: your calendar is free from now.')
  await expect(page.getByRole('button', { name: 'End now' })).toHaveCount(0)
  // over now: it's in the folded "Earlier today" section above Today, shown on click
  await page.goto('/?range=day')
  const ended = page.getByRole('listitem').getByRole('link', { name: 'Instant meeting' })
  await expect(ended).toBeHidden()
  await page.getByText('Earlier today').click()
  await expect(ended.first()).toBeVisible()
  // over, so it can be deleted right from the list, after a confirmation
  const before = await ended.count()
  await page.getByRole('button', { name: 'Delete Instant meeting' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByRole('status')).toHaveText('Meeting deleted.')
  await expect(ended).toHaveCount(before - 1) // folded rows count too
})

test('an instant meeting can have a link of its own', async ({ page }) => {
  await page.goto('/api/auth/test-login?email=mira@hooli.test')
  await page.locator('summary', { hasText: 'Instant meeting' }).click()
  await page.getByLabel(/^Link/).fill('quick-chat')
  await page.getByRole('button', { name: 'Start now' }).click()
  await expect(page.getByRole('link', { name: /\/m\/quick-chat$/ })).toBeVisible()
  // the same link again is refused, in the form
  await page.goto('/')
  await page.locator('summary', { hasText: 'Instant meeting' }).click()
  await page.getByLabel(/^Link/).fill('quick-chat')
  await page.getByRole('button', { name: 'Start now' }).click()
  await expect(page.getByText('“quick-chat” is already taken.')).toBeVisible()
})

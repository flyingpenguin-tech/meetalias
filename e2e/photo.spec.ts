import { expect, test } from '@playwright/test'

test('upload a profile photo: it shows in the header and on the public booking page, and can be removed; deleting the meeting type takes the page down', async ({ page, browser }) => {
  await page.goto('/api/auth/test-login?email=pic@hooli.test')
  await page.goto('/profile')
  await expect(page.getByRole('button', { name: 'Use Google photo' })).toHaveCount(0) // the fake Google account has none
  await page.getByLabel('Photo file').setInputFiles('e2e/brands/logo.png')
  const headerPhoto = page.locator('header .me img')
  await expect(headerPhoto).toHaveAttribute('src', /^\/api\/photo\/\d+\?v=1$/)
  const res = await page.request.get((await headerPhoto.getAttribute('src'))!)
  expect(res.headers()['content-type']).toBe('image/jpeg') // cropped and re-encoded in the browser

  await page.goto('/settings')
  await page.getByRole('button', { name: 'New meeting type' }).click()
  await page.getByLabel(/^Booking page/).fill('pic')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Intro')
  await page.getByRole('button', { name: 'Add meeting type' }).click()
  await page.getByText('/pic/intro').waitFor()
  const visitor = await (await browser.newContext()).newPage()
  await visitor.goto('/pic')
  await expect(visitor.locator('img.bk-avatar')).toHaveAttribute('src', /^\/api\/photo\/\d+\?v=1$/)

  await page.goto('/profile')
  await page.getByRole('button', { name: 'Remove' }).click()
  await expect(headerPhoto).toHaveCount(0)
  await visitor.reload()
  await expect(visitor.locator('img.bk-avatar')).toHaveCount(0)

  // a meeting type can be deleted; its page goes with it
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Edit Intro' }).click()
  await page.getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('/pic/intro')).toHaveCount(0)
  await visitor.reload()
  await expect(visitor.getByRole('heading', { name: 'Not found' })).toBeVisible()
})

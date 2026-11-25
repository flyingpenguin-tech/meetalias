import { expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test'
import postgres from 'postgres'
import { buildInviteEmail } from '../src/lib/invite'
import { E2E_DB, E2E_MS_SETUP_DB, setupLink } from './db'

// The screenshots in docs/assets/screens/, made with demo data on the fake provider: `npm run screenshots`.
// Skipped in the normal e2e run.
test.skip(!process.env.SCREENSHOTS, 'run with npm run screenshots')

const ctx = { viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'Europe/Zagreb' }
test.use({ ...ctx, colorScheme: 'light', launchOptions: { args: ['--lang=en-GB'] } }) // --lang: date and time fields

/** Saves the page as docs/assets/screens/<name>.png: real-looking https domains, no fake-provider test fields. */
async function shot(page: Page, name: string, full = false) {
  await page.waitForLoadState('networkidle')
  await page.mouse.move(0, 0) // no hover highlight left from the last click
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur()
    document.querySelectorAll('label').forEach((l) => { if (l.textContent?.includes('fake sign-in only')) l.closest('.row')?.remove() })
    // the test sites run on http://*.localhost:31xx. Rewritten only now, after React has taken over the page (earlier
    // breaks hydration), and kept rewritten if the app renders the text again before the screenshot
    const real = (t: string) => t
      .replace(/(https?:\/\/)?northwind\.localhost:31\d\d/g, (_, p) => `${p ? 'https://' : ''}meet.northwind.com`)
      .replace(/(https?:\/\/)?personal\.localhost:31\d\d/g, (_, p) => `${p ? 'https://' : ''}meet.miranovak.com`)
      .replace(/(https?:\/\/)?localhost:31\d\d/g, (_, p) => `${p ? 'https://' : ''}meet.hooli.com`)
      .replaceAll('http://', 'https://')
    const fix = () => {
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) { const t = real(n.textContent!); if (t !== n.textContent) n.textContent = t }
    }
    fix()
    new MutationObserver(fix).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  if (full) await page.evaluate(() => window.scrollTo(0, 0)) // else the sticky menu is drawn wherever the page was scrolled to
  await page.waitForTimeout(300)
  await page.screenshot({ path: `docs/assets/screens/${name}.png`, fullPage: full, animations: 'disabled' })
}

const newPage = async (browser: Browser, opts: BrowserContextOptions) => (await browser.newContext(opts)).newPage()

// next Monday, so the week view is full and nothing is in the past
const monday = new Date()
monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7 || 7))
const day = (offset: number, time: string) => {
  const d = new Date(monday)
  d.setDate(d.getDate() + offset)
  return `${d.toLocaleDateString('sv')}T${time}`
}

async function meeting(page: Page, m: { title: string; client?: string; start: string; attendees?: string; repeat?: string }) {
  await page.goto('/new')
  await page.getByLabel('Title').fill(m.title)
  if (m.client) await page.getByLabel('Client').selectOption({ label: m.client })
  await page.getByLabel(/^Start/).fill(m.start)
  if (m.attendees) await page.getByLabel(/^Attendees/).fill(m.attendees)
  if (m.repeat) await page.getByLabel('Repeats').selectOption(m.repeat)
  await page.getByRole('button', { name: 'Create and send invites' }).click()
  await expect(page.getByRole('status')).toHaveText('Meeting created and invites sent.')
}

async function client(page: Page, name: string, contacts: [string, string][]) {
  await page.goto('/clients')
  await page.locator('summary', { hasText: 'New client' }).click()
  await page.getByLabel('Company name').fill(name)
  await page.getByRole('button', { name: 'Add client' }).click()
  for (const [email, person] of contacts) {
    await page.getByRole('button', { name: 'Add contact' }).click()
    await page.getByLabel('Email').last().fill(email)
    await page.getByLabel('Name', { exact: true }).last().fill(person)
    await page.getByRole('button', { name: 'Add contact' }).click()
    await expect(page.getByRole('link', { name: email })).toBeVisible()
  }
}

test('docs screenshots', async ({ page, browser }) => {
  test.setTimeout(180_000)
  const db = postgres(E2E_DB, { onnotice: () => {} })

  await page.goto('/login')
  await shot(page, 'login')

  await page.goto('/api/auth/test-login?email=mira@hooli.test')
  await db`UPDATE users SET name = 'Mira Novak', headline = 'Partner, Hooli', timezone = 'Europe/Zagreb', is_admin = true, name_custom = true WHERE email = 'mira@hooli.test'`
  await page.goto('/api/auth/test-login?email=admin@hooli.test')
  await db`UPDATE users SET name = 'Leo Marić', timezone = 'Europe/Zagreb', name_custom = true WHERE email = 'admin@hooli.test'`
  await page.goto('/api/auth/test-login?email=mira@hooli.test')

  // clients and meetings
  await client(page, 'Globex', [['hank@globex.test', 'Hank Scorpio'], ['lisa@globex.test', 'Lisa Park']])
  await client(page, 'Initech', [['bill@initech.test', 'Bill Lumbergh']])
  await shot(page, 'client')
  await meeting(page, { title: 'Weekly sync', client: 'Globex', start: day(0, '10:00'), repeat: 'Weekly' })
  await meeting(page, { title: 'Quarterly review', client: 'Initech', start: day(1, '14:00') })
  await meeting(page, { title: 'Design kickoff', start: day(2, '09:30'), attendees: 'ana@acme.test, tom@acme.test' })
  await meeting(page, { title: 'Contract call', client: 'Initech', start: day(3, '16:00') })
  await shot(page, 'meeting', true)

  await page.goto(`/?range=week&date=${day(0, '').slice(0, 10)}`)
  await shot(page, 'meetings')

  await page.goto('/new')
  await page.getByLabel('Title').fill('Roadmap workshop')
  await page.getByLabel('Client').selectOption({ label: 'Globex' })
  await page.getByLabel(/^Start/).fill(day(4, '11:00'))
  await shot(page, 'new-meeting', true)

  await page.goto('/clients')
  await shot(page, 'clients')

  // booking settings: hours, a page, a meeting type
  await page.goto('/settings')
  await page.getByRole('switch', { name: 'Monday' }).check()
  await page.getByLabel('Monday start').selectOption('09:00')
  await page.getByLabel('Monday end').selectOption('17:00')
  await page.getByRole('button', { name: 'Copy Monday to all days' }).click()
  for (const d of ['Saturday', 'Sunday']) await page.getByRole('switch', { name: d }).uncheck()
  await page.getByRole('button', { name: 'Save hours' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  await page.getByRole('button', { name: 'New meeting type' }).click()
  await page.getByLabel(/^Booking page/).fill('mira')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Intro call')
  await page.getByRole('button', { name: 'Add meeting type' }).click()
  await expect(page.getByText('/mira/intro-call')).toBeVisible()
  await page.getByRole('button', { name: 'Edit page mira' }).click()
  await page.getByLabel(/^Title/).fill('Talk to Mira')
  await page.getByLabel(/^Intro/).fill('Thirty minutes to see whether we can help. Pick a time that suits you.')
  await page.getByRole('button', { name: 'Save', exact: true }).first().click()
  await expect(page.getByText('Talk to Mira')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Edit Intro call' }).click() // shows a type's form, with Delete
  await shot(page, 'booking-settings', true)

  // what a client sees
  const visitor = await newPage(browser, ctx)
  await visitor.goto('/mira')
  await shot(visitor, 'booking-page')
  await visitor.getByRole('link', { name: 'Intro call' }).click()
  await visitor.locator('.bk-day.free').nth(1).click()
  await visitor.locator('.bk-slot').nth(2).click()
  await visitor.getByLabel('Your name').fill('Jane Doe')
  await visitor.getByLabel('Email').fill('jane@globex.test')
  await shot(visitor, 'booking-form', true)

  // the invite email, as the fake provider would have sent it
  const mime = buildInviteEmail({
    kind: 'invite', brandName: 'Hooli', accent: '#3776f5',
    organizer: { name: 'Mira Novak', email: 'mira@hooli.test' }, to: ['hank@globex.test'],
    meeting: { title: 'Weekly sync', description: 'Agenda: launch dates and the pilot.', startsAt: new Date(day(0, '10:00')), endsAt: new Date(day(0, '10:30')),
      timezone: 'Europe/Zagreb', vanityUrl: 'https://meet.hooli.test/m/globex-weekly-sync', icalUid: 'x', sequence: 0 },
  })
  const html = Buffer.from(mime.split('text/html; charset=UTF-8')[1].split('\r\n\r\n')[1].split('\r\n--')[0], 'base64').toString()
  await visitor.setViewportSize({ width: 640, height: 420 })
  await visitor.setContent(html)
  await shot(visitor, 'invite-email')

  // admin: brands, team
  await page.goto('/api/auth/test-login?email=admin@hooli.test')
  await page.goto('/admin/brands')
  await shot(page, 'brands', true)
  await page.goto('/profile')
  await shot(page, 'team', true)

  // phone
  const phone = await newPage(browser, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'en-GB', timezoneId: 'Europe/Zagreb' })
  await phone.goto('/api/auth/test-login?email=mira@hooli.test')
  await phone.goto(`/?range=week&date=${day(0, '').slice(0, 10)}`)
  await shot(phone, 'mobile')

  // setup wizard, on the fresh Microsoft install (3102); nothing is submitted, so the e2e test of it still starts clean
  const wizard = await newPage(browser, ctx)
  await wizard.goto(`http://localhost:3102${await setupLink(E2E_MS_SETUP_DB)}`)
  await expect(wizard.getByRole('heading', { name: 'Set up Meetings' })).toBeVisible()
  await shot(wizard, 'setup-google', true)
  await wizard.goto('http://localhost:3102/setup?provider=microsoft') // fresh page: the shot above changed this one's text
  await shot(wizard, 'setup-microsoft', true)

  await db.end()
})

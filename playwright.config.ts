import { defineConfig } from '@playwright/test'
import { E2E_DB, E2E_MS_SETUP_DB, E2E_SECRET, E2E_SETUP_DB } from './e2e/db'

const PORT = 3100

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  use: { baseURL: `http://localhost:${PORT}` },
  webServer: [{
    // the same standalone server.js the production image runs, bound to loopback only
    command: `node e2e/setup-db.mjs && npx next build && cp -r .next/static .next/standalone/.next/ && PORT=${PORT} HOSTNAME=127.0.0.1 node .next/standalone/server.js`,
    url: `http://127.0.0.1:${PORT}/login`,
    timeout: 240_000,
    reuseExistingServer: false,
    env: {
      DATABASE_URL: E2E_DB,
      GOOGLE_FAKE: '1',
      SECRET_KEY: E2E_SECRET,
      // *.localhost resolves to this machine in Chromium, so one server (port 3100) can play all three brands
      BRANDS_FILE: `${process.cwd()}/e2e/brands/brands.json`,
      ALLOWED_DOMAIN: 'hooli.test',
      ADMIN_EMAILS: 'admin@hooli.test',
    },
  }, {
    // a fresh install for the setup wizard: no Google settings, no brands file, its own database; reuses the build above
    command: `node e2e/setup-db.mjs && PORT=3101 HOSTNAME=127.0.0.1 node .next/standalone/server.js`,
    url: 'http://127.0.0.1:3101/api/health',
    timeout: 240_000,
    reuseExistingServer: false,
    // blank: Playwright passes its own environment through, and a fresh install must not import anything
    env: { DATABASE_URL: E2E_SETUP_DB, GOOGLE_FAKE: '1', SECRET_KEY: E2E_SECRET, BRANDS_FILE: `${process.cwd()}/e2e/no-brands.json`, ALLOWED_DOMAIN: '', ADMIN_EMAILS: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  }, {
    // another fresh install, set up as Microsoft
    command: `node e2e/setup-db.mjs && PORT=3102 HOSTNAME=127.0.0.1 node .next/standalone/server.js`,
    url: 'http://127.0.0.1:3102/api/health',
    timeout: 240_000,
    reuseExistingServer: false,
    env: { DATABASE_URL: E2E_MS_SETUP_DB, GOOGLE_FAKE: '1', SECRET_KEY: E2E_SECRET, BRANDS_FILE: `${process.cwd()}/e2e/no-brands.json`, ALLOWED_DOMAIN: '', ADMIN_EMAILS: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  }],
})

import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

// Same server and credentials as DATABASE_URL in .env, different database.
function dbUrl(name: string) {
  let base = process.env.DATABASE_URL
  if (!base && existsSync('.env')) base = parseEnv(readFileSync('.env', 'utf8')).DATABASE_URL
  const u = new URL(base ?? 'postgres://meetings:meetings@localhost:5432/meetings')
  u.pathname = '/' + name
  return u.toString()
}

// globalSetup runs in this process and reads it too
process.env.TEST_DATABASE_URL ??= dbUrl('meetings_test')

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: './tests/global-setup.ts',
    setupFiles: ['./tests/setup.ts'],
    fileParallelism: false, // tests share one database
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      GOOGLE_FAKE: '1',
      SECRET_KEY: 'test-secret-key-test-secret-key-0123456789',
      ALLOWED_DOMAIN: 'hooli.test',
      ADMIN_EMAILS: 'admin@hooli.test',
      BRANDS_FILE: 'tests/brands.json',
    },
  },
})

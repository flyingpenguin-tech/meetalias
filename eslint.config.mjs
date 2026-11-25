import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'

export default defineConfig([
  ...nextVitals,
  {
    rules: {
      '@next/next/no-img-element': 'off', // small avatars and logos from our own routes; next/image's optimizer isn't worth it
      'react/no-unescaped-entities': 'off', // apostrophes in JSX text render fine
    },
  },
  globalIgnores(['.next/**', 'next-env.d.ts', 'site/**', '.venv-docs/**', 'test-results/**', 'playwright-report/**']),
])

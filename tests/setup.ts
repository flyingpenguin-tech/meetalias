import { beforeAll } from 'vitest'
import { importBrandsFromFile, loadBrands } from '@/lib/brands-db'
import { refreshSetupDone } from '@/lib/setup'

// what the server does at startup: import tests/brands.json once, load the brands, and mark the site set up
beforeAll(async () => {
  await importBrandsFromFile(process.env)
  await loadBrands()
  await refreshSetupDone()
})

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { configProblems, brandProblems, refuse } = await import('./lib/config-guard')
  const problems = configProblems(process.env)
  if (problems.length) refuse(problems)

  const { importFromEnv } = await import('./lib/install')
  const imported = await importFromEnv(process.env)
  if (imported.length) console.log(`Imported ${imported.join(', ')} from the environment into the database; from now on these env values are ignored (ADMIN_EMAILS still grants admin).`)

  const { importBrandsFromFile, loadBrands } = await import('./lib/brands-db')
  const keys = await importBrandsFromFile(process.env)
  if (keys.length) console.log(`Imported brands ${keys.join(', ')} from the brands file into the database; from now on the file is ignored.`)
  const brands = await loadBrands()
  const bad = brandProblems(brands, process.env)
  if (bad.length) refuse(bad)
  const { hasValidSetupToken, issueSetupToken, refreshSetupDone } = await import('./lib/setup')
  if (!(await refreshSetupDone())) {
    if (await hasValidSetupToken()) console.log('Not set up yet. A setup link was issued earlier; for a new one run: node scripts/setup-link.mjs https://<this site>')
    else console.log(`Not set up yet. Open this setup link (works once, for 24 hours):\nhttps://<this site>/setup/start?token=${await issueSetupToken()}`)
  }
  const { brandWarnings } = await import('./lib/brands-config')
  for (const w of brandWarnings(brands)) console.warn(`Warning: ${w}`)
  // the fake Google (tests) has nothing to sync
  if (process.env.GOOGLE_FAKE === '1') return
  const { startSyncLoop } = await import('./lib/sync')
  startSyncLoop()
}

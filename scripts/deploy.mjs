import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'

async function main() {
  if (Date.now() >= Date.parse('2026-12-10T22:00:00+06:00')) {
    throw new Error('The contest deadline has passed. Deployment is locked for evaluation.')
  }
  const args = process.argv.slice(2)
  const [mode = 'deploy'] = args
  if (args.length > 1 || !['deploy', 'migrate', 'provision'].includes(mode)) {
    throw new Error('Usage: ./deploy.sh [deploy|migrate|provision]')
  }

  const credentials = parseEnv(await readFile('.env', 'utf8'))
  const { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: token } = credentials
  if (!/^[a-f0-9]{32}$/i.test(accountId ?? '') || !token) {
    throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env')
  }

  const env = {
    ...process.env,
    CLOUDFLARE_ACCOUNT_ID: accountId,
    CLOUDFLARE_API_TOKEN: token,
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
    CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false',
    WRANGLER_SEND_METRICS: 'false',
  }
  const apiRoot = `https://api.cloudflare.com/client/v4/accounts/${accountId}`

  async function request(resource, { body, missingCode } = {}) {
    const method = body ? 'POST' : 'GET'
    const response = await fetch(apiRoot + resource, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    })
    const payload = await response.json().catch(() => ({}))
    if (response.ok && payload.success) return payload.result

    const codes = (payload.errors ?? []).map(({ code }) => code)
    if (response.status === 404 && missingCode && codes.includes(missingCode)) return null
    const path = resource.split('?')[0]
    throw new Error(`Cloudflare ${method} ${path} failed (HTTP ${response.status}, codes: ${codes.join(', ') || 'none'})`)
  }

  function wrangler(...args) {
    const result = spawnSync('./node_modules/.bin/wrangler', args, { env, stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`Wrangler ${args[0]} failed`)
  }

  if (mode === 'migrate') {
    wrangler('d1', 'migrations', 'apply', 'DB', '--remote')
    return
  }

  const configPath = 'wrangler.jsonc'
  const config = JSON.parse(await readFile(configPath, 'utf8'))
  const d1 = config.d1_databases.find(({ binding }) => binding === 'DB')
  const r2 = config.r2_buckets.find(({ binding }) => binding === 'STORAGE')

  async function findDatabase() {
    const databases = await request(`/d1/database?name=${encodeURIComponent(d1.database_name)}`)
    const matches = databases.filter(({ name }) => name === d1.database_name)
    if (matches.length > 1) throw new Error(`Multiple D1 databases named ${d1.database_name}`)
    return matches[0]
  }

  async function ensureDatabase() {
    const database = await findDatabase()
    if (d1.database_id && database?.uuid !== d1.database_id) {
      throw new Error(`Configured D1 ID does not match ${d1.database_name} in the selected account`)
    }
    if (database) return database

    try {
      return await request('/d1/database', {
        body: { name: d1.database_name, primary_location_hint: 'apac' },
      })
    } catch (error) {
      const existing = await findDatabase()
      if (existing) return existing
      throw error
    }
  }

  function findBucket() {
    return request(`/r2/buckets/${encodeURIComponent(r2.bucket_name)}`, { missingCode: 10006 })
  }

  async function ensureBucket() {
    const bucket = await findBucket()
    if (bucket) return bucket

    try {
      return await request('/r2/buckets', {
        body: { name: r2.bucket_name, locationHint: 'apac' },
      })
    } catch (error) {
      const existing = await findBucket()
      if (existing) return existing
      throw error
    }
  }

  const [database, bucket] = await Promise.all([ensureDatabase(), ensureBucket()])
  if (!database?.uuid || bucket?.name !== r2.bucket_name) {
    throw new Error('Cloudflare returned incomplete resource details')
  }
  if (!d1.database_id) {
    d1.database_id = database.uuid
    await writeFile(configPath, JSON.stringify(config, null, 2) + '\n')
  }
  console.log(`D1 ${d1.database_name}: ${database.uuid}`)
  console.log(`R2 ${bucket.name}: ${bucket.location ?? 'location unavailable'}`)

  if (mode === 'provision') return
  wrangler('d1', 'migrations', 'apply', 'DB', '--remote')
  if (Date.now() >= Date.parse('2026-12-10T22:00:00+06:00')) throw new Error('Contest deployment deadline has passed')
  wrangler('deploy')
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})

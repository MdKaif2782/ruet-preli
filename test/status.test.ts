import assert from 'node:assert/strict'
import { test } from 'node:test'
import app from '../src/index.ts'

function bindings(options: { databaseFails?: boolean; storageFails?: boolean; databaseValue?: number } = {}) {
  const calls = { database: 0, storage: 0 }
  const env = {
    DB: {
      prepare(sql: string) {
        assert.equal(sql, 'SELECT 1 AS ok')
        calls.database++
        if (options.databaseFails) throw new Error('internal database error')
        return {
          async first(column: string) {
            assert.equal(column, 'ok')
            return options.databaseValue ?? 1
          },
        }
      },
    },
    STORAGE: {
      async list(listOptions: R2ListOptions) {
        assert.deepEqual(listOptions, { limit: 1 })
        calls.storage++
        if (options.storageFails) throw new Error('internal bucket error')
        return { objects: [], truncated: false, delimitedPrefixes: [] }
      },
    },
  } as unknown as Env

  return { env, calls }
}

test('GET /health reports liveness without touching either binding', async () => {
  const { env, calls } = bindings({ databaseFails: true, storageFails: true })
  const response = await app.request('/health', {}, env)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { status: 'healthy', service: 'ruet-preli-triplets' })
  assert.deepEqual(calls, { database: 0, storage: 0 })
})

test('GET /hello succeeds when D1 and an empty R2 bucket respond', async () => {
  const { env, calls } = bindings()
  const response = await app.request('/hello', {}, env)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  assert.deepEqual(await response.json(), {
    status: 'ok',
    message: 'Hello! The database is working and so is the storage.',
    database: 'connected',
    storage: 'connected',
  })
  assert.deepEqual(calls, { database: 1, storage: 1 })
})

for (const [scenario, options, database, storage] of [
  ['D1 throws', { databaseFails: true }, 'unavailable', 'connected'],
  ['D1 returns an unexpected value', { databaseValue: 0 }, 'unavailable', 'connected'],
  ['R2 rejects', { storageFails: true }, 'connected', 'unavailable'],
  ['both fail', { databaseFails: true, storageFails: true }, 'unavailable', 'unavailable'],
] as const) {
  test(`GET /hello reports component statuses when ${scenario}`, async () => {
    const { env, calls } = bindings(options)
    const response = await app.request('/hello', {}, env)
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { status: 'unavailable', database, storage })
    assert.deepEqual(calls, { database: 1, storage: 1 })
  })
}

test('CORS preflight allows GET without touching either binding', async () => {
  const response = await app.request('/hello', {
    method: 'OPTIONS',
    headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'GET' },
  })
  assert.equal(response.status, 204)
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  assert.match(response.headers.get('access-control-allow-methods') ?? '', /\bGET\b/)
})

test('unknown route returns a JSON 404', async () => {
  const response = await app.request('/missing')
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), { status: 'error', message: 'Not found' })
})

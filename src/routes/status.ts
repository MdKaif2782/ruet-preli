import { Hono } from 'hono'

export const statusRoutes = new Hono<{ Bindings: Env }>()

statusRoutes.get('/health', (c) => {
  return c.json({ status: 'healthy', service: 'ruet-preli-triplets' })
})

statusRoutes.get('/hello', async (c) => {
  // A one-object listing works even if the bucket is empty.
  const [database, storage] = await Promise.allSettled([
    (async () => {
      const result = await c.env.DB.prepare('SELECT 1 AS ok').first<number>('ok')
      return result === 1
    })(),
    (async () => {
      await c.env.STORAGE.list({ limit: 1 })
    })(),
  ])

  if (database.status === 'fulfilled' && database.value && storage.status === 'fulfilled') {
    return c.json({
      status: 'ok',
      message: 'Hello! The database is working and so is the storage.',
      database: 'connected',
      storage: 'connected',
    })
  }

  return c.json({
    status: 'unavailable',
    database: database.status === 'fulfilled' && database.value ? 'connected' : 'unavailable',
    storage: storage.status === 'fulfilled' ? 'connected' : 'unavailable',
  }, 503)
})

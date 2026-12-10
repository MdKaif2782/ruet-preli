import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { decideRoutes } from './api/decide.ts'
export { NightSession } from './session/object.ts'
import { statusRoutes } from './routes/status.ts'

const app = new Hono<{ Bindings: Env }>()

app.use('*', async (c, next) => {
  const startedAt = Date.now()
  c.header('Cache-Control', 'no-store')
  await next()
  console.info('request', {
    method: c.req.method,
    status: c.res.status,
    durationMs: Date.now() - startedAt,
  })
})

app.use('*', cors({ allowMethods: ['GET', 'HEAD', 'POST', 'OPTIONS'] }))

app.onError((_error, c) => {
  console.error('Unhandled request error')
  return c.json({ status: 'error', message: 'Internal server error' }, 500)
})

app.notFound((c) => c.json({ status: 'error', message: 'Not found' }, 404))
app.route('/', statusRoutes)
app.route('/', decideRoutes)

export default app

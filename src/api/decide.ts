import { Hono } from 'hono'
import { validateEvent } from '../validation/index.ts'

export const decideRoutes = new Hono<{ Bindings: Env }>()

decideRoutes.post('/decide', async c => {
  let event: unknown
  try { event = await c.req.json() } catch { return c.json({ error: 'MALFORMED_JSON' }, 400) }
  const error = validateEvent(event)
  if (error) return c.json({ error }, 400)
  const sessionId = (event as { session_id: string }).session_id
  const id = c.env.SESSIONS.idFromName(sessionId)
  return c.env.SESSIONS.get(id).fetch(new Request('https://session/decide', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event),
  }))
})

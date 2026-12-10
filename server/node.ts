/**
 * Self-hosted entry point. The HTTP app and NightSession run unchanged; this file
 * supplies the storage and namespace APIs they use, with one SQLite file per session.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import app from '../src/index.ts'
import { NightSession } from '../src/session/object.ts'

const port = Number(process.env.PORT ?? 3777)
const dataDir = process.env.DATA_DIR ?? process.env.STATE_DIRECTORY ?? '.tmp/vps-data'
const IDLE_MS = 15 * 60_000
const MAX_BODY = 8 * 1024 * 1024
mkdirSync(join(dataDir, 'sessions'), { recursive: true })

interface Open { session: NightSession; db: DatabaseSync; used: number; active: number }
const open = new Map<string, Open>()

function openSession(name: string): Open {
  const existing = open.get(name)
  if (existing) return existing
  const db = new DatabaseSync(join(dataDir, 'sessions', createHash('sha256').update(name).digest('hex') + '.db'))
  // WAL with synchronous=NORMAL survives a process crash or restart.
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL')
  const statements = new Map<string, StatementSync>()
  const ctx = {
    storage: {
      sql: {
        exec(query: string, ...params: any[]) {
          let statement = statements.get(query)
          if (!statement) statements.set(query, statement = db.prepare(query))
          const rows = statement.all(...params)
          return { toArray: () => rows }
        },
      },
      transactionSync<T>(work: () => T): T {
        db.exec('BEGIN')
        try {
          const result = work()
          db.exec('COMMIT')
          return result
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      },
      // The in-process timer drives gap expiry; a restarted process reschedules on reopen.
      setAlarm: async () => {},
    },
    waitUntil(promise: Promise<unknown>) { promise.catch(() => console.error('Background task failed')) },
  }
  const entry = { session: new NightSession(ctx as any, {} as any), db, used: Date.now(), active: 0 }
  open.set(name, entry)
  return entry
}

// Idle sessions are closed like an evicted object; state is reloaded on the next request.
setInterval(() => {
  for (const [name, entry] of open) {
    if (entry.active === 0 && Date.now() - entry.used > IDLE_MS) {
      entry.db.close()
      open.delete(name)
    }
  }
}, 60_000).unref()

const diagnostics = new DatabaseSync(join(dataDir, 'diagnostics.db'))
const env: any = {
  SESSIONS: {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      async fetch(request: Request) {
        const entry = openSession(name)
        entry.active++
        try { return await entry.session.fetch(request) }
        finally {
          entry.active--
          entry.used = Date.now()
        }
      },
    }),
  },
  // GET /hello reports the local database and disk.
  DB: { prepare: (query: string) => ({ first: async (column: string) => (diagnostics.prepare(query).get() as any)?.[column] }) },
  STORAGE: { list: async () => ({ objects: readdirSync(dataDir).slice(0, 1) }) },
}

const server = createServer(async (incoming, outgoing) => {
  try {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of incoming) {
      size += chunk.length
      if (size > MAX_BODY) {
        outgoing.writeHead(413, { 'Content-Type': 'application/json' }).end('{"error":"INVALID_FIELD"}')
        return
      }
      chunks.push(chunk)
    }
    const headers = new Headers()
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (typeof value === 'string') headers.set(name, value)
    }
    const hasBody = incoming.method !== 'GET' && incoming.method !== 'HEAD'
    const response = await app.fetch(new Request('http://localhost' + incoming.url, {
      method: incoming.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined,
    }), env)
    const body = Buffer.from(await response.arrayBuffer())
    const out: Record<string, string> = Object.fromEntries(response.headers)
    out['content-length'] = String(body.length)
    outgoing.writeHead(response.status, out).end(body)
  } catch (error) {
    console.error('Unhandled server error', error)
    if (!outgoing.headersSent) outgoing.writeHead(500, { 'Content-Type': 'application/json' })
    outgoing.end('{"status":"error"}')
  }
})
server.keepAliveTimeout = 75_000
server.headersTimeout = 80_000
server.listen(port, '127.0.0.1', () => console.log('listening on', port, 'data', dataDir))
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0))

import { DurableObject } from 'cloudflare:workers'
import { initialState, processEvent, type SessionState } from '../ledger/index.ts'
import { validateEvent, validateAccounts } from '../validation/index.ts'

type Result = { status: number; body: unknown }
type Pending = { seq: number; payload: string; arrived: number }

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

export class NightSession extends DurableObject<Env> {
  private timer: ReturnType<typeof setTimeout> | undefined
  private waiters = new Map<number, Array<(result: Result) => void>>()
  private draining = false

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS session (id INTEGER PRIMARY KEY CHECK(id=1), next_seq INTEGER NOT NULL, state TEXT NOT NULL)')
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS pending (seq INTEGER PRIMARY KEY, payload TEXT NOT NULL, arrived REAL NOT NULL)')
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS responses (seq INTEGER PRIMARY KEY, payload TEXT NOT NULL, status INTEGER NOT NULL, body TEXT NOT NULL)')
    this.schedule()
  }

  async fetch(request: Request): Promise<Response> {
    let event: any
    try { event = await request.json() } catch { return Response.json({ error: 'MALFORMED_JSON' }, { status: 400 }) }
    const invalid = validateEvent(event)
    if (invalid) return Response.json({ error: invalid }, { status: 400 })
    // received_at is network metadata: a re-delivered copy of the same event may carry another one.
    const { received_at: _receivedAt, ...identity } = event
    const payload = canonical(identity)
    const cached = this.ctx.storage.sql.exec<{ payload: string; status: number; body: string }>('SELECT payload,status,body FROM responses WHERE seq=?', event.seq).toArray()[0]
    if (cached) {
      if (cached.payload !== payload) return Response.json({ error: 'PAYLOAD_MISMATCH' }, { status: 409 })
      return new Response(cached.body, { status: cached.status, headers: { 'Content-Type': 'application/json' } })
    }
    const session = this.ctx.storage.sql.exec<{ next_seq: number; state: string }>('SELECT next_seq,state FROM session WHERE id=1').toArray()[0]
    if (!session && (event.type !== 'SESSION_START' || event.seq !== 1)) return Response.json({ error: 'UNKNOWN_SESSION' }, { status: 400 })
    if (session) {
      if (event.seq < session.next_seq) return Response.json({ error: 'STALE_SEQ' }, { status: 409 })
      const error = validateAccounts(event, (JSON.parse(session.state) as SessionState).config)
      if (error) return Response.json({ error }, { status: 400 })
    }
    const pending = this.ctx.storage.sql.exec<Pending>('SELECT seq,payload,arrived FROM pending WHERE seq=?', event.seq).toArray()[0]
    if (pending && pending.payload !== payload) return Response.json({ error: 'PAYLOAD_MISMATCH' }, { status: 409 })
    if (!pending) this.ctx.storage.sql.exec('INSERT INTO pending(seq,payload,arrived) VALUES(?,?,?)', event.seq, payload, Date.now())
    const result = new Promise<Result>(resolve => {
      const listeners = this.waiters.get(event.seq) ?? []
      listeners.push(resolve)
      this.waiters.set(event.seq, listeners)
    })
    this.drain()
    const response = await result
    return Response.json(response.body, { status: response.status })
  }

  private drain(): void {
    if (this.draining) return
    this.draining = true
    try {
      for (;;) {
        const pending = this.ctx.storage.sql.exec<Pending>('SELECT seq,payload,(SELECT MIN(arrived) FROM pending) AS arrived FROM pending ORDER BY seq LIMIT 1').toArray()[0]
        if (!pending) break
        const stored = this.ctx.storage.sql.exec<{ next_seq: number; state: string }>('SELECT next_seq,state FROM session WHERE id=1').toArray()[0]
        const event = JSON.parse(pending.payload)
        const state = stored ? JSON.parse(stored.state) as SessionState : initialState(event)
        const next = stored?.next_seq ?? 1
        if (pending.seq > next && Date.now() < pending.arrived + state.config.gap_timeout_ms) break
        // Recover history from the committed event rows, keeping the state row bounded.
        if (stored) state.history = this.ctx.storage.sql.exec<{ payload: string }>('SELECT payload FROM responses ORDER BY seq').toArray().map(row => JSON.parse(row.payload))
        let result!: Result
        this.ctx.storage.transactionSync(() => {
          result = processEvent(state, event)
          this.ctx.storage.sql.exec('INSERT OR REPLACE INTO session(id,next_seq,state) VALUES(1,?,?)', event.seq + 1, JSON.stringify({ ...state, history: [] }))
          this.ctx.storage.sql.exec('INSERT INTO responses(seq,payload,status,body) VALUES(?,?,?,?)', event.seq, pending.payload, result.status, JSON.stringify(result.body))
          this.ctx.storage.sql.exec('DELETE FROM pending WHERE seq=?', event.seq)
        })
        for (const resolve of this.waiters.get(event.seq) ?? []) resolve(result)
        this.waiters.delete(event.seq)
      }
    } finally {
      this.draining = false
      this.schedule()
    }
  }

  private schedule(): void {
    clearTimeout(this.timer)
    const pending = this.ctx.storage.sql.exec<Pending>('SELECT seq,payload,(SELECT MIN(arrived) FROM pending) AS arrived FROM pending ORDER BY seq LIMIT 1').toArray()[0]
    if (!pending) return
    const stored = this.ctx.storage.sql.exec<{ state: string }>('SELECT state FROM session WHERE id=1').toArray()[0]
    const timeout = stored ? JSON.parse(stored.state).config.gap_timeout_ms : 1500
    const deadline = Math.max(Date.now() + 1, pending.arrived + timeout)
    this.timer = setTimeout(() => this.drain(), deadline - Date.now())
    this.ctx.waitUntil(this.ctx.storage.setAlarm(deadline))
  }

  async alarm(): Promise<void> { this.drain() }
}

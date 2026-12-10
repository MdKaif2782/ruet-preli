// Latency benchmark. Usage: node scripts/bench.mjs <base-url> [rounds]
// Uses fresh session ids only. Gap waits are not exercised.
import fs from 'node:fs'
import https from 'node:https'
import { performance } from 'node:perf_hooks'

const base = new URL(process.argv[2] ?? 'https://ruet-preli-triplets.cseju.cloud')
const rounds = Number(process.argv[3] ?? 3)
const night = JSON.parse(fs.readFileSync(new URL('../specs/Night_Watch_Night_0.json', import.meta.url)))
// RESOLVE=<ip> connects to that address (skipping DNS and any proxy) while keeping the host name.
const lookup = process.env.RESOLVE
  ? (_host, options, done) => (options.all ? done(null, [{ address: process.env.RESOLVE, family: 4 }]) : done(null, process.env.RESOLVE, 4))
  : undefined
const agent = new https.Agent({ keepAlive: true, maxSockets: 40 })

function post(path, body, options = {}) {
  return new Promise((resolve, reject) => {
    const data = body && JSON.stringify(body)
    const started = performance.now()
    const mark = {}
    const request = https.request(new URL(path, base), {
      method: data ? 'POST' : 'GET', agent: options.agent ?? agent, lookup,
      headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {},
    }, (response) => {
      mark.ttfb = performance.now() - started
      response.resume()
      response.on('end', () => resolve({ ...mark, total: performance.now() - started, status: response.statusCode, ray: response.headers['cf-ray'] }))
    })
    request.on('socket', (socket) => {
      socket.once('lookup', () => { mark.dns = performance.now() - started })
      socket.once('connect', () => { mark.tcp = performance.now() - started })
      socket.once('secureConnect', () => { mark.tls = performance.now() - started })
    })
    request.on('error', reject)
    request.end(data)
  })
}

const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (p) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))])
  return { n: sorted.length, p50: at(0.5), p90: at(0.9), p95: at(0.95), p99: at(0.99), max: Math.round(sorted.at(-1)) }
}

function sessionStart() {
  const event = structuredClone(night.deliveries[0].event)
  event.session_id = 'bench-' + crypto.randomUUID()
  event.config.rules = structuredClone(night.deliveries[4].event.rules)
  return event
}
function money(session, seq) {
  const minute = String(Math.floor(seq / 60)).padStart(2, '0'), second = String(seq % 60).padStart(2, '0')
  const at = `2026-12-10T23:${minute}:${second}+06:00`
  return { ...structuredClone(night.deliveries[5].event), session_id: session, seq, amount: 10, ts: at, received_at: at }
}

const samples = { freshHealth: [], warmHealth: [], newSession: [], sequential: [], concurrent: [] }
const handshake = { dns: [], tcp: [], tls: [], ttfb: [] }
const colos = new Set()
const note = (result) => { if (result.status !== 200) throw new Error('HTTP ' + result.status); colos.add(String(result.ray).split('-')[1]); return result.total }

for (let i = 0; i < 10; i++) {
  const result = await post('/health', null, { agent: new https.Agent({ keepAlive: false }) })
  samples.freshHealth.push(note(result))
  for (const key of Object.keys(handshake)) if (result[key] !== undefined) handshake[key].push(result[key])
}
for (let i = 0; i < 20; i++) samples.warmHealth.push(note(await post('/health')))

async function runNight() {
  const start = sessionStart()
  samples.newSession.push(note(await post('/decide', start)))
  let seq = 2
  for (let i = 0; i < 20; i++) samples.sequential.push(note(await post('/decide', money(start.session_id, seq++))))
  for (let wave = 0; wave < 2; wave++) {
    const events = Array.from({ length: 30 }, () => money(start.session_id, seq++)).sort(() => Math.random() - 0.5)
    for (const result of await Promise.all(events.map((event) => post('/decide', event)))) samples.concurrent.push(note(result))
  }
}
for (let round = 0; round < rounds; round++) await Promise.all([runNight(), runNight(), runNight()])
agent.destroy()

console.log(JSON.stringify({
  base: base.origin, colos: [...colos],
  handshake_ms: Object.fromEntries(Object.entries(handshake).map(([k, v]) => [k, v.length ? stats(v).p50 : null])),
  decide_all: stats([...samples.newSession, ...samples.sequential, ...samples.concurrent]),
  ...Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, stats(v)])),
}))

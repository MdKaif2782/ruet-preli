// Persistence across a service restart. Run `before`, restart the service, then run `after`.
// Usage: node scripts/restart-check.mjs before|after <base-url> <state-file>
import fs from 'node:fs'
import assert from 'node:assert/strict'

const [phase, base, file] = process.argv.slice(2)
const night = JSON.parse(fs.readFileSync(new URL('../specs/Night_Watch_Night_0.json', import.meta.url)))
const send = async (event) => {
  const response = await fetch(base + '/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event) })
  return { status: response.status, body: await response.json() }
}
const money = (session, seq, amount) => {
  const at = `2026-12-10T23:30:${String(seq).padStart(2, '0')}+06:00`
  return { ...structuredClone(night.deliveries[5].event), session_id: session, seq, amount, ts: at, received_at: at }
}

if (phase === 'before') {
  const start = structuredClone(night.deliveries[0].event)
  start.session_id = 'restart-' + crypto.randomUUID()
  start.config.rules.rules = [{ id: 'hold-big', priority: 1, enabled: true,
    text: 'If the amount is at least 1000, hold it for the analysts as mule activity, and keep checking the rest.' }]
  assert.equal((await send(start)).status, 200)
  const held = money(start.session_id, 2, 5000)
  const response = await send(held)
  assert.equal(response.body.decision, 'HOLD')
  assert.equal(response.body.balance_after, 75000)
  fs.writeFileSync(file, JSON.stringify({ held, response }))
  console.log('before: hold stored, balance 75000')
} else {
  const { held, response } = JSON.parse(fs.readFileSync(file))
  assert.deepEqual(await send(held), response)
  const small = await send(money(held.session_id, 3, 10))
  assert.equal(small.body.balance_after, 74990)
  const verdict = { session_id: held.session_id, seq: 4, type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'FRAUD',
    ts: '2026-12-10T23:30:04+06:00', received_at: '2026-12-10T23:30:04+06:00' }
  assert.equal((await send(verdict)).body.decision, 'ACK')
  assert.equal((await send(money(held.session_id, 5, 10))).body.balance_after, 79980)
  console.log('after: cached reply, rules, balance and open hold survived the restart')
}

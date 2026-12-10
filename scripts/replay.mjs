import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'

const base = process.argv[2] ?? 'http://localhost:8787'
const fixture = JSON.parse(await readFile(new URL('../specs/Night_Watch_Night_0.json', import.meta.url)))
const session = `replay-${randomUUID()}`
const latency = []
async function deliver(delivery) {
  const started = performance.now()
  const response = await fetch(base+'/decide', {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({...delivery.event,session_id:session}), signal: AbortSignal.timeout(7900),
  })
  latency.push(performance.now()-started)
  assert.equal(response.status,delivery.status,`seq ${delivery.event.seq} HTTP status`)
  const actual = await response.json()
  for (const [key,value] of Object.entries(delivery.body)) {
    if (key !== 'explanation') assert.deepEqual(actual[key],value,`seq ${delivery.event.seq} ${key}`)
  }
  if ('amount' in delivery.event) assert.equal(typeof actual.explanation,'string')
}
const health = await fetch(base+'/health')
assert.equal(health.status,200)
assert.deepEqual(await health.json(),{status:'ok'})
const handled = new Set()
for (const delivery of fixture.deliveries) {
  if (delivery.wave === 'seq') { await deliver(delivery); continue }
  if (handled.has(delivery.block)) continue
  handled.add(delivery.block)
  const wave = fixture.waves[delivery.block]
  const group = wave.order.map(seq => fixture.deliveries.find(d=>d.block===delivery.block&&d.event.seq===seq))
  await Promise.all(group.map(async (item,index)=>{ await setTimeout(index*25); await deliver(item) }))
}
console.log(JSON.stringify({base,session,passed:fixture.deliveries.length,latency_ms:{min:Math.min(...latency),max:Math.max(...latency),mean:latency.reduce((a,b)=>a+b,0)/latency.length}},null,2))

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const base = process.argv[2] ?? 'http://localhost:8787'
const fixture = JSON.parse(await readFile(new URL('../specs/Night_Watch_Night_0.json',import.meta.url)))
const latencies = []
function start() {
  const event = structuredClone(fixture.deliveries[0].event)
  event.session_id = 'smoke-'+randomUUID()
  event.config.rules.rules = []
  event.config.accounts[0].balance = 100
  return event
}
function payment(initial,seq,amount=10) {
  return {...structuredClone(fixture.deliveries[5].event),session_id:initial.session_id,seq,amount,
    ts:`2026-12-10T23:20:${String(seq).padStart(2,'0')}+06:00`,received_at:`2026-12-10T23:21:${String(seq).padStart(2,'0')}+06:00`}
}
async function send(event) {
  const began=performance.now()
  const response=await fetch(base+'/decide',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(event),signal:AbortSignal.timeout(7900)})
  latencies.push(performance.now()-began)
  return {status:response.status,body:await response.json()}
}
const initial=start(), other=start()
for(const result of await Promise.all([send(initial),send(other)])) assert.equal(result.status,200)
const burst=Array.from({length:30},(_,i)=>payment(initial,i+2)).reverse()
const results=await Promise.all(burst.map(send))
assert.ok(results.every(r=>r.status===200))
assert.equal(results.filter(r=>r.body.decision==='APPROVE').length,10)
assert.equal(results.filter(r=>r.body.decision==='DECLINE').length,20)
assert.equal(results[0].body.balance_after,0)
assert.deepEqual(await send(burst.at(-1)),results.at(-1))
assert.deepEqual(await send({...burst.at(-1),amount:11}),{status:409,body:{error:'PAYLOAD_MISMATCH'}})
assert.equal((await send(payment(other,2,60))).body.balance_after,40)
const gap=start()
await send(gap)
const began=performance.now()
const fifth=payment(gap,5)
const pending=send(fifth)
const duplicate=send(fifth)
const gapResult=await pending
const elapsed=performance.now()-began
assert.ok(elapsed>=1400&&elapsed<7900)
assert.equal(gapResult.body.balance_after,90)
assert.deepEqual(await duplicate,gapResult)
assert.deepEqual(await send(payment(gap,2)),{status:409,body:{error:'STALE_SEQ'}})
assert.deepEqual(await send({...payment(gap,6),amount:-10}),{status:400,body:{error:'INVALID_FIELD'}})
assert.equal((await send(payment(gap,6))).body.balance_after,80)
console.log(JSON.stringify({base,passed:['30-request funds race','independent sessions','cached duplicate','payload mismatch','1500ms gap','pending duplicate','stale seq','invalid correction'],gap_ms:elapsed,latency_ms:{min:Math.min(...latencies),max:Math.max(...latencies),mean:latencies.reduce((a,b)=>a+b,0)/latencies.length}},null,2))

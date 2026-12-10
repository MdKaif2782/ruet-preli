import { env, exports } from 'cloudflare:workers'
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import fixture from '../specs/Night_Watch_Night_0.json'

function start(session = crypto.randomUUID()) {
  const event = structuredClone(fixture.deliveries[0].event) as any
  event.session_id = session
  event.config.rules.rules = []
  event.config.accounts[0].balance = 100
  return event
}
function payment(initial: any, seq: number, amount = 10) {
  return { ...structuredClone(fixture.deliveries[5].event), session_id: initial.session_id, seq, amount,
    ts: `2026-12-10T23:20:${String(seq).padStart(2,'0')}+06:00`, received_at: `2026-12-10T23:21:${String(seq).padStart(2,'0')}+06:00` }
}
async function send(event: unknown) {
  const response = await exports.default.fetch('https://example.com/decide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event) })
  return { status: response.status, body: await response.json() as any }
}

test('Night 0 including reversed concurrent delivery wave', async () => {
  const id = crypto.randomUUID()
  const deliveries = fixture.deliveries.map(d => ({...d,event:{...d.event,session_id:id}}))
  const actual = []
  actual[0] = await send(deliveries[0].event)
  actual[1] = await send(deliveries[1].event)
  const fourth = send(deliveries[3].event)
  const third = send(deliveries[2].event)
  ;[actual[3],actual[2]] = await Promise.all([fourth,third])
  for (let i=4;i<deliveries.length;i++) actual[i] = await send(deliveries[i].event)
  for (let i=0;i<deliveries.length;i++) {
    expect(actual[i].status).toBe(deliveries[i].status)
    const {explanation: _ignored,...expected} = deliveries[i].body as any
    expect(actual[i].body).toMatchObject(expected)
  }
})

test('30 reversed concurrent requests serialize funds and cache duplicates', async () => {
  const initial = start()
  await send(initial)
  const events = Array.from({length:30},(_,i)=>payment(initial,i+2))
  const replies = await Promise.all([...events].reverse().map(send))
  expect(replies.every(r=>r.status===200)).toBe(true)
  expect(replies.filter(r=>r.body.decision==='APPROVE')).toHaveLength(10)
  expect(replies.filter(r=>r.body.decision==='DECLINE')).toHaveLength(20)
  expect(replies[0].body.balance_after).toBe(0)
  expect(await send(events[0])).toEqual(replies.at(-1))
})

test('gap skips consecutive missing slots and rejects late arrivals', async () => {
  const initial = start()
  await send(initial)
  const begun = Date.now()
  expect((await send(payment(initial,5))).body.balance_after).toBe(90)
  expect(Date.now()-begun).toBeGreaterThanOrEqual(1400)
  expect(Date.now()-begun).toBeLessThan(7000)
  expect(await send(payment(initial,2))).toEqual({status:409,body:{error:'STALE_SEQ'}})
})

test('pending identical and conflicting duplicates, invalid correction', async () => {
  const initial = start()
  await send(initial)
  const third = payment(initial,3)
  const pending = send(third)
  const duplicate = send({...third})
  expect(await send({...third,amount:11})).toEqual({status:409,body:{error:'PAYLOAD_MISMATCH'}})
  expect(await send({...payment(initial,2),amount:-1})).toEqual({status:400,body:{error:'INVALID_FIELD'}})
  await send(payment(initial,2))
  expect(await pending).toEqual(await duplicate)
  expect((await send(third)).body.balance_after).toBe(80)
})

test('independent sessions retain state and responses after object eviction', async () => {
  const first = start(), second = start()
  await Promise.all([send(first),send(second)])
  const event = payment(first,2,50)
  const original = await send(event)
  const stub = env.SESSIONS.get(env.SESSIONS.idFromName(first.session_id))
  await evictDurableObject(stub)
  expect(await send(event)).toEqual(original)
  expect((await send(payment(first,3,60))).body.reason_codes).toEqual(['INSUFFICIENT_FUNDS'])
  expect((await send(payment(second,2,60))).body.balance_after).toBe(40)
  const rows = await runInDurableObject(stub, (_instance,state)=>state.storage.sql.exec('SELECT next_seq FROM session').toArray())
  expect(rows[0].next_seq).toBe(4)
})

test('malformed requests and unknown sessions have exact errors', async () => {
  const response = await exports.default.fetch('https://example.com/decide',{method:'POST',body:'{'})
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({error:'MALFORMED_JSON'})
  expect(await send([])).toEqual({status:400,body:{error:'MALFORMED_JSON'}})
  expect(await send(payment(start(),2))).toEqual({status:400,body:{error:'UNKNOWN_SESSION'}})
})

test('failed compilation consumes sequence and persists default-only rules and original error', async () => {
  const initial = start()
  initial.config.rules.rules = [{id:'broken',priority:1,enabled:true,text:null}]
  const original = await send(initial)
  expect(original).toEqual({status:422,body:{error:'COMPILATION_FAILED'}})
  expect((await send(payment(initial,2))).body.balance_after).toBe(90)
  const stub = env.SESSIONS.get(env.SESSIONS.idFromName(initial.session_id))
  await evictDurableObject(stub)
  expect(await send(initial)).toEqual(original)
  const update = {...payment(initial,3),type:'RULES_UPDATE',rules:initial.config.rules}
  expect(await send(update)).toEqual({status:422,body:{error:'COMPILATION_FAILED'}})
  expect((await send(payment(initial,4))).body.balance_after).toBe(80)
})

test('stored history spans eviction and a rules update', async () => {
  const initial = start()
  const customer = structuredClone(fixture.deliveries[1].event.customer)
  await send(initial)
  await send({...payment(initial,2),type:'SIM_SWAP',customer})
  const stub = env.SESSIONS.get(env.SESSIONS.idFromName(initial.session_id))
  await evictDurableObject(stub)
  const rules = {version:'new',default:{decision:'APPROVE',reason:'NONE'},rules:[{
    id:'swap',priority:1,enabled:true,text:"If the customer's SIM was swapped 60 minutes ago or less, hold it as an account takeover, and don't check any further rules.",
  }]}
  expect((await send({...payment(initial,3),type:'RULES_UPDATE',rules})).status).toBe(200)
  const result = await send(payment(initial,4))
  expect(result.body.decision).toBe('HOLD')
  expect(result.body.facts).toEqual({'f.mins_since_sim_swap':0})
})

test('open INTERNAL holds, captures, freezes and cached responses survive eviction', async () => {
  const initial = start()
  initial.config.accounts.push({account_id:'A-2',customer_id:'C-2',balance:0})
  initial.config.rules.rules = [{id:'hold',priority:1,enabled:true,text:"If all of an empty list of conditions are met, which is always true, hold it as mule activity, and don't check any further rules."}]
  expect((await send(initial)).status).toBe(200)
  const transfer = {...payment(initial,2,50),rail:'INTERNAL',counterparty:{account_id:'A-2',bank:'Byte City',name:'Receiver',first_seen:null}}
  expect((await send(transfer)).body.balance_after).toBe(50)
  const stub = env.SESSIONS.get(env.SESSIONS.idFromName(initial.session_id))
  await evictDurableObject(stub)
  expect((await send({...payment(initial,3),type:'ANALYST_VERDICT',ref_seq:2,verdict:'LEGIT'})).body.decision).toBe('ACK')
  const receiver = {...payment(initial,4,50),account_id:'A-2',customer:{...transfer.customer,id:'C-2'}}
  expect((await send(receiver)).body.decision).toBe('HOLD')
  expect((await send(receiver)).body.balance_after).toBe(0)
  await send({...payment(initial,5),type:'ANALYST_VERDICT',ref_seq:2,verdict:'LEGIT'})
  expect((await send({...receiver,seq:6})).body.reason_codes).toEqual(['INSUFFICIENT_FUNDS'])
  const rules = {...initial.config.rules,rules:[{id:'freeze',priority:1,enabled:true,text:"If all of an empty list of conditions are met, which is always true, decline it as mule activity and freeze the account, and don't check any further rules."}]}
  await send({...payment(initial,7),type:'RULES_UPDATE',rules})
  expect((await send(payment(initial,8))).body.actions).toEqual([{type:'FREEZE',account_id:transfer.account_id}])
  await evictDurableObject(stub)
  expect((await send(payment(initial,9))).body.reason_codes).toEqual(['ACCOUNT_FROZEN'])
})

test('a re-delivered copy with another received_at replays the first response', async () => {
  const initial = start()
  await send(initial)
  const first = await send(payment(initial,2))
  expect(await send({...payment(initial,2),received_at:'2026-12-10T23:59:59+06:00'})).toEqual(first)
  expect((await send({...payment(initial,2,11)})).body).toEqual({error:'PAYLOAD_MISMATCH'})
})

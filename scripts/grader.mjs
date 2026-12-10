// Independent synthetic grader for Night Watch.
// Usage: node scripts/grader.mjs [baseUrl]   (default http://localhost:8787)
//
// Every expected value below was computed by hand from the Problem Statement and the
// Rule Language. Nothing is imported from src/. Each check is tagged with one of the
// nine scoring dimensions.
import { randomUUID } from 'node:crypto'

const base = (process.argv[2] ?? 'http://localhost:8787').replace(/\/$/, '')
const DIMS = ['facts', 'rules', 'concurrency', 'ooo', 'consequences', 'ledger', 'idempotency', 'validation', 'isolation']
const DIM_NAMES = {
  facts: 'Facts & features', rules: 'Rule engine', concurrency: 'Concurrency', ooo: 'Out-of-order',
  consequences: 'Consequences', ledger: 'Ledger', idempotency: 'Idempotency', validation: 'Validation', isolation: 'Isolation',
}
const results = []
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---------- helpers ----------
const t = (hm, day = '10', sec = '00') => `2026-12-${day}T${hm}:${sec}+06:00`
const sid = tag => `grader-${tag}-${randomUUID()}`

function customer(n, extra = {}) {
  return { id: `C-${n}`, segment: 'SALARIED', age_band: '26-35', account_age_days: 1000, last_active_days: 2,
    avg_monthly_out: 20000, home_geo: 'Rajshahi', ...extra }
}
function start(session, ts, accounts, rules, extra = {}) {
  return { session_id: session, seq: 1, type: 'SESSION_START', ts, received_at: ts,
    config: { night_start: ts, night_end: t('04:00', '11'), hold_capacity_per_hour: 10, gap_timeout_ms: 1500,
      accounts, rules, ...extra } }
}
function ruleset(version, rules, def = { decision: 'APPROVE', reason: 'NONE' }) {
  return { version, default: def, rules }
}
function transfer(session, seq, ts, cust, account, amount, cp, extra = {}) {
  return { session_id: session, seq, type: 'TRANSFER', ts, received_at: ts, customer: cust, account_id: account, amount,
    rail: 'NPSB', device_id: 'D-1', geo: 'Rajshahi', counterparty: { bank: 'Eastern Bank', name: 'Payee', first_seen: null, ...cp }, ...extra }
}
function ev(session, seq, type, ts, fields = {}) {
  return { session_id: session, seq, type, ts, received_at: ts, ...fields }
}
const ACK = { status: 200, decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] }
const FREEZE = a => [{ type: 'FREEZE', account_id: a }]

async function send(event, raw = false) {
  const began = performance.now()
  try {
    const res = await fetch(base + '/decide', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: raw ? event : JSON.stringify(event), signal: AbortSignal.timeout(8000) })
    const text = await res.text()
    let body
    try { body = JSON.parse(text) } catch { body = { __nonjson: text.slice(0, 200) } }
    return { status: res.status, body, ms: performance.now() - began }
  } catch (e) {
    return { status: 0, body: { __error: String(e) }, ms: performance.now() - began }
  }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function check(dim, name, expected, actual) {
  results.push({ dim, name, pass: same(expected, actual), expected, actual })
}

// exp: {status, error} or {status:200, decision, reason_codes, matched_rules, actions, balance_after?, facts?, forbidden?}
// dim: dimension for status/decision/etc. factsDim: dimension for facts values.
function expect(dim, label, res, exp, factsDim = 'facts') {
  const b = res.body ?? {}
  check(dim, `${label} status`, exp.status, res.status)
  if (exp.error !== undefined) { check(dim, `${label} error`, exp.error, b.error); return }
  for (const k of ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after'])
    if (k in exp) check(dim, `${label} ${k}`, exp[k], b[k] ?? null)
  if (exp.facts) for (const [k, v] of Object.entries(exp.facts))
    check(factsDim, `${label} facts[${k}]`, v, b.facts && k in b.facts ? b.facts[k] : '<absent>')
  if (exp.forbidden) for (const k of exp.forbidden)
    check(factsDim, `${label} facts must not contain ${k}`, '<absent or null>',
      b.facts && k in b.facts && b.facts[k] !== null ? b.facts[k] : '<absent or null>')
}
async function sendSeq(events) { const out = []; for (const e of events) out.push(await send(e)); return out }

// ======================================================================
// Night A: rule engine + facts (ties, stop, multi-match, disabled rules, RULES_UPDATE boundary, freeze)
// ======================================================================
async function nightA() {
  const S = sid('A'), c1 = customer(1), c2 = customer(2)
  const r1 = ruleset('R-1', [
    { id: 'R-B', priority: 10, enabled: true, text: 'If the amount is 70000 Taka or more, hold it for the analysts as an account takeover, and keep checking the rest.' },
    { id: 'R-A', priority: 10, enabled: true, text: "If the customer's SIM was swapped 30 minutes ago or less, decline it as an account takeover and don't check any further rules." },
    { id: 'R-C', priority: 20, enabled: true, text: "If it's a transfer to a payee this customer has never paid before, hold it for the analysts as mule activity, and keep checking the rest." },
    { id: 'R-D', priority: 5, enabled: false, text: "If the customer has failed to log in 1 or more times in the 20 minutes before this event, decline it as an account takeover and don't check any further rules." },
    { id: 'R-F', priority: 40, enabled: true, text: 'If the customer first paid this payee 30 days ago or more, counted on a calendar in Dhaka, approve it with no fraud reason and keep checking the rest.' },
  ])
  const r2 = ruleset('R-2', [
    { id: 'S-1', priority: 2, enabled: true, text: 'If the customer has failed to log in 1 or more times in the 60 minutes before this event, hold it for the analysts as an account takeover, and keep checking the rest.' },
    { id: 'S-2', priority: 1, enabled: true, text: "Decline it as mule activity and freeze the account when this account already made 2 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 30 minutes before this one. Once that matches, don't check any further rules." },
    { id: 'S-3', priority: 3, enabled: false, text: 'If the largest transfer from this account in the 60 minutes before this one is 1000 Taka or more, decline it as mule activity and keep checking the rest.' },
  ])
  const acc = [{ account_id: 'A-1', customer_id: 'C-1', balance: 100000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 50000 }]
  const R1F = ['f.failed_logins_20m']
  const r = await sendSeq([
    start(S, t('22:00'), acc, r1),
    ev(S, 2, 'LOGIN', t('22:05'), { customer: c1, device_id: 'D-1', geo: 'Dhaka', success: false }),
    transfer(S, 3, t('22:10'), c1, 'A-1', 1000, { account_id: 'X-1', first_seen: '2026-11-10' }),
    transfer(S, 4, t('22:20'), c1, 'A-1', 75000, { account_id: 'X-2' }),
    ev(S, 5, 'SIM_SWAP', t('22:25'), { customer: c1 }),
    ev(S, 6, 'SALARY_CREDIT', t('22:27'), { customer: c1, account_id: 'A-1', amount: 100000, source: 'Byte Corp' }),
    transfer(S, 7, t('22:30'), c1, 'A-1', 80000, { account_id: 'X-2' }),
    ev(S, 8, 'RULES_UPDATE', t('22:40'), { rules: r2 }),
    transfer(S, 9, t('22:50'), c1, 'A-1', 500, { account_id: 'X-1', first_seen: '2026-11-10' }),
    transfer(S, 10, t('22:55'), c1, 'A-1', 10, { account_id: 'X-1', first_seen: '2026-11-10' }),
    ev(S, 11, 'REMITTANCE_IN', t('23:00'), { customer: c1, account_id: 'A-1', amount: 5000, source_country: 'MY' }),
    transfer(S, 12, t('23:05'), c2, 'A-2', 100, { account_id: 'X-3', first_seen: '2026-12-01' }),
    ev(S, 13, 'SESSION_END', t('23:30')),
  ])
  expect('rules', 'A#1 SESSION_START', r[0], ACK)
  expect('rules', 'A#2 LOGIN', r[1], ACK)
  expect('rules', 'A#3 first_seen 30d -> R-F approve', r[2], { status: 200, decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: ['R-F'], actions: [], balance_after: 99000,
    facts: { 'f.mins_since_sim_swap': null, 'counterparty.is_new': false, 'counterparty.first_seen_days': 30 }, forbidden: R1F })
  expect('rules', 'A#4 two HOLD rules match', r[3], { status: 200, decision: 'HOLD', reason_codes: ['ACCOUNT_TAKEOVER', 'MULE_ACTIVITY'], matched_rules: ['R-B', 'R-C'], actions: [], balance_after: 24000,
    facts: { 'f.mins_since_sim_swap': null, 'counterparty.is_new': true, 'counterparty.first_seen_days': null }, forbidden: R1F })
  expect('ledger', 'A#6 SALARY_CREDIT', r[5], { status: 200, decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 124000 })
  expect('rules', 'A#7 priority tie by id + stop', r[6], { status: 200, decision: 'DECLINE', reason_codes: ['ACCOUNT_TAKEOVER'], matched_rules: ['R-A'], actions: [], balance_after: 124000,
    facts: { 'f.mins_since_sim_swap': 5, 'counterparty.is_new': true, 'counterparty.first_seen_days': null }, forbidden: R1F })
  expect('rules', 'A#8 RULES_UPDATE', r[7], ACK)
  expect('rules', 'A#9 stop rule w/ freeze; inclusive 30m window; features across update', r[8], { status: 200, decision: 'DECLINE', reason_codes: ['MULE_ACTIVITY'], matched_rules: ['S-2'], actions: FREEZE('A-1'), balance_after: 124000,
    facts: { 'f.failed_logins_60m': 1, 'f.out_count_30m': 2 },
    forbidden: ['f.tr_max_60m', 'f.mins_since_sim_swap', 'counterparty.is_new', 'counterparty.first_seen_days', 'f.failed_logins_20m'] })
  expect('ledger', 'A#10 frozen account', r[9], { status: 200, decision: 'DECLINE', reason_codes: ['ACCOUNT_FROZEN'], matched_rules: [], actions: [], balance_after: 124000 })
  expect('ledger', 'A#11 credit into frozen account', r[10], { status: 200, decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 129000 })
  expect('rules', 'A#12 nothing matches -> default', r[11], { status: 200, decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 49900,
    facts: { 'f.failed_logins_60m': 0, 'f.out_count_30m': 0 } })
  expect('rules', 'A#13 SESSION_END', r[12], ACK)
}

// ======================================================================
// Night A2: txn.hour in Dhaka across midnight, first_seen_days on Dhaka calendar, non-APPROVE default
// ======================================================================
async function nightA2() {
  const S = sid('A2'), c = customer(60)
  const rs = ruleset('T-1', [
    { id: 'T-1', priority: 1, enabled: true, text: 'If the hour shown on a clock in Dhaka when this happened is less than 6, hold it for the analysts as a dormant reactivation, and keep checking the rest.' },
    // Never matches (max 2 days below); present so counterparty.first_seen_days is graded in facts.
    { id: 'T-2', priority: 2, enabled: true, text: 'If the customer first paid this payee 3 days ago or more, decline it as mule activity and keep checking the rest.' },
  ], { decision: 'DECLINE', reason: 'MULE_ACTIVITY' })
  const r = await sendSeq([
    start(S, t('22:00'), [{ account_id: 'A-60', customer_id: 'C-60', balance: 50000 }], rs),
    transfer(S, 2, t('23:59', '10', '59'), c, 'A-60', 1000, { account_id: 'X-60', first_seen: '2026-12-10' }),
    transfer(S, 3, t('00:30', '11'), c, 'A-60', 2000, { account_id: 'X-60', first_seen: '2026-12-10' }),
    transfer(S, 4, t('05:59', '11'), c, 'A-60', 3000, { account_id: 'X-61', first_seen: '2026-12-09' }),
    ev(S, 5, 'SESSION_END', t('06:00', '11')),
  ])
  expect('rules', 'A2#1 SESSION_START', r[0], ACK)
  expect('rules', 'A2#2 hour 23 -> default DECLINE (no freeze)', r[1], { status: 200, decision: 'DECLINE', reason_codes: ['MULE_ACTIVITY'], matched_rules: [], actions: [], balance_after: 50000,
    facts: { 'txn.hour': 23, 'counterparty.first_seen_days': 0 } })
  expect('rules', 'A2#3 00:30 Dhaka -> hour 0, 1 day', r[2], { status: 200, decision: 'HOLD', reason_codes: ['DORMANT_REACTIVATION'], matched_rules: ['T-1'], actions: [], balance_after: 48000,
    facts: { 'txn.hour': 0, 'counterparty.first_seen_days': 1 } })
  expect('rules', 'A2#4 05:59 Dhaka -> hour 5, 2 days', r[3], { status: 200, decision: 'HOLD', reason_codes: ['DORMANT_REACTIVATION'], matched_rules: ['T-1'], actions: [], balance_after: 45000,
    facts: { 'txn.hour': 5, 'counterparty.first_seen_days': 2 } })
}

// ======================================================================
// Night B: ledger (holds, LEGIT capture incl. INTERNAL credit, FRAUD release, capacity) + consequences
// ======================================================================
async function nightB() {
  const S = sid('B'), c10 = customer(10), c11 = customer(11), c12 = customer(12)
  const rs = ruleset('H', [
    { id: 'H-1', priority: 10, enabled: true, text: 'If the amount is 1000 Taka or more, hold it for the analysts as a social engineering scam, and keep checking the rest.' },
    { id: 'H-2', priority: 20, enabled: true, text: "If the bank's analysts have confirmed this payee as a fraudster, decline it as mule activity and don't check any further rules." },
  ])
  const acc = [{ account_id: 'A-10', customer_id: 'C-10', balance: 100000 }, { account_id: 'A-11', customer_id: 'C-11', balance: 20000 }, { account_id: 'A-12', customer_id: 'C-12', balance: 0 }]
  const internal = { account_id: 'A-12', bank: 'Byte City Bank', name: 'Sister', first_seen: '2026-12-01' }
  const r = await sendSeq([
    start(S, t('22:00'), acc, rs, { hold_capacity_per_hour: 2 }),
    transfer(S, 2, t('22:05'), c10, 'A-10', 5000, internal, { rail: 'INTERNAL' }),
    transfer(S, 3, t('22:10'), c10, 'A-10', 3000, { account_id: 'X-99' }),
    transfer(S, 4, t('22:15'), c10, 'A-10', 2000, { account_id: 'X-98' }),
    ev(S, 5, 'ANALYST_VERDICT', t('22:20'), { ref_seq: 2, verdict: 'LEGIT' }),
    ev(S, 6, 'ANALYST_VERDICT', t('22:25'), { ref_seq: 3, verdict: 'FRAUD' }),
    ev(S, 7, 'ANALYST_VERDICT', t('22:26'), { ref_seq: 3, verdict: 'LEGIT' }),
    transfer(S, 8, t('22:30'), c12, 'A-12', 500, { account_id: 'X-50' }),
    transfer(S, 9, t('22:35'), c11, 'A-11', 100, { account_id: 'X-99' }),
    transfer(S, 10, t('22:40'), c10, 'A-10', 500, { account_id: 'X-99' }),
    ev(S, 11, 'ANALYST_VERDICT', t('22:45'), { ref_seq: 4, verdict: 'FRAUD' }),
    transfer(S, 12, t('22:50'), c11, 'A-11', 50, { account_id: 'X-98' }),
    transfer(S, 13, t('23:00'), c10, 'A-10', 1500, { account_id: 'X-97' }),
    ev(S, 14, 'MFS_CASHOUT', t('23:05'), { customer: c11, account_id: 'A-11', amount: 1000, agent_id: 'AG-1', geo: 'Dhaka' }),
    transfer(S, 15, t('23:10'), c11, 'A-11', 25000, { account_id: 'X-1' }),
    transfer(S, 16, t('23:15'), c12, 'A-12', 400, { account_id: 'A-11', bank: 'Byte City Bank', name: 'Friend', first_seen: '2026-12-01' }, { rail: 'INTERNAL' }),
    ev(S, 17, 'MFS_CASHOUT', t('23:20'), { customer: c11, account_id: 'A-11', amount: 19400, agent_id: 'AG-2', geo: 'Dhaka' }),
    ev(S, 18, 'SESSION_END', t('23:30')),
  ])
  const ok = (dec, rc, mr, bal, cf, dim = 'ledger') => ({ status: 200, decision: dec, reason_codes: rc, matched_rules: mr, actions: [], balance_after: bal, facts: { 'counterparty.confirmed_fraud': cf } })
  expect('ledger', 'B#1 SESSION_START', r[0], ACK)
  expect('ledger', 'B#2 INTERNAL HOLD reserves', r[1], ok('HOLD', ['SOCIAL_ENGINEERING_SCAM'], ['H-1'], 95000, false))
  expect('ledger', 'B#3 HOLD reserves', r[2], ok('HOLD', ['SOCIAL_ENGINEERING_SCAM'], ['H-1'], 92000, false))
  expect('ledger', 'B#4 capacity used -> APPROVE HOLD_CAPACITY_EXCEEDED', r[3], ok('APPROVE', ['HOLD_CAPACITY_EXCEEDED'], ['H-1'], 90000, false))
  expect('ledger', 'B#5 verdict ACK', r[4], ACK)
  expect('consequences', 'B#6 verdict ACK', r[5], ACK)
  expect('ledger', 'B#7 repeat verdict ACK', r[6], ACK)
  expect('ledger', 'B#8 LEGIT INTERNAL credited receiver', r[7], ok('APPROVE', ['NONE'], [], 4500, false))
  expect('consequences', 'B#9 payee confirmed fraud -> decline', r[8], ok('DECLINE', ['MULE_ACTIVITY'], ['H-2'], 20000, true), 'consequences')
  expect('ledger', 'B#10 FRAUD released hold (balance 93000)', r[9], ok('DECLINE', ['MULE_ACTIVITY'], ['H-2'], 93000, true))
  expect('consequences', 'B#12 FRAUD on approved transfer still marks payee', r[11], ok('DECLINE', ['MULE_ACTIVITY'], ['H-2'], 20000, true), 'consequences')
  expect('ledger', 'B#13 new Dhaka hour -> fresh capacity', r[12], ok('HOLD', ['SOCIAL_ENGINEERING_SCAM'], ['H-1'], 91500, false))
  expect('ledger', 'B#14 MFS HOLD (2nd of hour 23)', r[13], ok('HOLD', ['SOCIAL_ENGINEERING_SCAM'], ['H-1'], 19000, null))
  expect('ledger', 'B#15 insufficient funds', r[14], { status: 200, decision: 'DECLINE', reason_codes: ['INSUFFICIENT_FUNDS'], matched_rules: [], actions: [], balance_after: 19000 })
  expect('ledger', 'B#16 approved INTERNAL', r[15], ok('APPROVE', ['NONE'], [], 4100, false))
  expect('ledger', 'B#17 receiver credited immediately; capacity exceeded', r[16], ok('APPROVE', ['HOLD_CAPACITY_EXCEEDED'], ['H-1'], 0, null))
}

// ======================================================================
// Night G: broad feature coverage (all rules APPROVE/NONE so decisions are unambiguous)
// ======================================================================
async function nightG() {
  const S = sid('G'), c50 = customer(50, { avg_monthly_out: 30000 }), c51 = customer(51)
  const ap = 'approve it with no fraud reason and keep checking the rest.'
  const rs = ruleset('G', [
    { id: 'G-01', priority: 1, enabled: true, text: `If the customer's latest device change was 38 minutes ago or more, ${ap}` },
    { id: 'G-02', priority: 2, enabled: true, text: `If the new device of the customer's latest device change is "D-2", ${ap}` },
    { id: 'G-03', priority: 3, enabled: true, text: `If this customer last added this payee as a beneficiary 37 minutes ago or more, ${ap}` },
    { id: 'G-04', priority: 4, enabled: true, text: `If the method of the customer's latest password reset is "CALL_CENTER", ${ap}` },
    { id: 'G-05', priority: 5, enabled: true, text: `If the number of different accounts that sent transfers to this payee in the 15 minutes before this one, counting this one, is 2 or more, ${ap}` },
    { id: 'G-06', priority: 6, enabled: true, text: `If the number of different MFS agents used by MFS cash-outs from this account in the 90 minutes before this event, counting this one, is 2 or more, ${ap}` },
    { id: 'G-07', priority: 7, enabled: true, text: `If whether the payment was made in the customer's usual city or district is false, ${ap}` },
    { id: 'G-08', priority: 8, enabled: true, text: `If the amount as a percentage of the customer's average monthly outgoing amount is 150 or more, ${ap}` },
    { id: 'G-09', priority: 9, enabled: true, text: `If what the customer could still spend from this account just before this payment is 194870 Taka or more, ${ap}` },
    { id: 'G-10', priority: 10, enabled: true, text: `If the memo of this account's latest earlier transfer or MFS cash-out is missing or null, ${ap}` },
    { id: 'G-11', priority: 11, enabled: true, text: `If the memo contains any of these, ignoring case: "urgent", "PATHAO", ${ap}` },
    { id: 'G-12', priority: 12, enabled: true, text: `If the number of card payments of 100 Taka or less on the same card in the 10 minutes before this one is 2 or more, ${ap}` },
    { id: 'G-13', priority: 13, enabled: true, text: `If the total amount of this customer's transfers and logins in the 60 minutes before this one is 0 Taka or less, ${ap}` },
    { id: 'G-14', priority: 14, enabled: false, text: 'If the largest transfer from this account in the 60 minutes before this one is 1 Taka or more, decline it as mule activity and keep checking the rest.' },
    { id: 'G-15', priority: 15, enabled: true, text: "If the customer's risk score is 50 or more, decline it as mule activity and keep checking the rest." },
    { id: 'G-16', priority: 16, enabled: true, text: `If the number of different customers who logged in or made transfers from this device in the 60 minutes before this one is 1 or more, ${ap}` },
  ])
  const acc = [{ account_id: 'A-50', customer_id: 'C-50', balance: 200000 }, { account_id: 'A-51', customer_id: 'C-51', balance: 50000 }]
  const merchant = { id: 'M-1', category: 'GROCERY', country: 'BD' }
  const r = await sendSeq([
    start(S, t('22:00'), acc, rs),
    ev(S, 2, 'DEVICE_CHANGE', t('22:02'), { customer: c50, old_device_id: 'D-1', new_device_id: 'D-2' }),
    ev(S, 3, 'BENEFICIARY_ADD', t('22:03'), { customer: c50, beneficiary: { account_id: 'X-500', bank: 'City Bank', name: 'Karim' } }),
    ev(S, 4, 'PASSWORD_RESET', t('22:04'), { customer: c50, device_id: 'D-2', method: 'CALL_CENTER' }),
    ev(S, 5, 'LOGIN', t('22:05'), { customer: c50, device_id: 'D-2', geo: 'Dhaka', success: true }),
    ev(S, 6, 'MFS_CASHOUT', t('22:10'), { customer: c50, account_id: 'A-50', amount: 2000, agent_id: 'AG-1', geo: 'Dhaka', memo: 'Cash' }),
    ev(S, 7, 'MFS_CASHOUT', t('22:20'), { customer: c50, account_id: 'A-50', amount: 3000, agent_id: 'AG-2', geo: 'Dhaka' }),
    transfer(S, 8, t('22:25'), c51, 'A-51', 1000, { account_id: 'X-500' }, { device_id: 'D-9' }),
    ev(S, 9, 'CARD_TXN', t('22:30'), { customer: c50, account_id: 'A-50', amount: 50, card_id: 'K-1', merchant, entry_mode: 'ONLINE' }),
    ev(S, 10, 'CARD_TXN', t('22:32'), { customer: c50, account_id: 'A-50', amount: 80, card_id: 'K-1', merchant, entry_mode: 'ONLINE' }),
    transfer(S, 11, t('22:40'), c50, 'A-50', 45000, { account_id: 'X-500' }, { device_id: 'D-2', geo: 'Dhaka', memo: 'Bhai, URGENT taka pathao' }),
    ev(S, 12, 'SESSION_END', t('23:00')),
  ])
  expect('facts', 'G#1 SESSION_START', r[0], ACK)
  expect('facts', 'G#6 MFS approve', r[5], { status: 200, decision: 'APPROVE', balance_after: 198000 })
  expect('facts', 'G#7 MFS approve', r[6], { status: 200, decision: 'APPROVE', balance_after: 195000 })
  expect('facts', 'G#8 other customer transfer', r[7], { status: 200, decision: 'APPROVE', balance_after: 49000 })
  expect('facts', 'G#9 card approve', r[8], { status: 200, decision: 'APPROVE', balance_after: 194950 })
  expect('facts', 'G#10 card txn features', r[9], { status: 200, decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: ['G-02', 'G-04', 'G-06', 'G-09', 'G-10', 'G-13'], actions: [], balance_after: 194870,
    facts: { 'f.mins_since_device_change': 30, 'f.new_device': 'D-2', 'counterparty.mins_since_beneficiary_add': null, 'f.last_reset_method': 'CALL_CENTER',
      'f.senders_15m': null, 'f.agents_90m': 2, 'txn.geo_is_home': null, 'txn.amount_pct_of_monthly_avg': 0, 'account.balance': 194950,
      'f.last_out_memo': null, 'f.small_card_10m': 1, 'f.cust_amt_60m': 0, 'f.dev_people_60m': null }, forbidden: ['f.tr_max_60m'] })
  expect('facts', 'G#11 transfer features', r[10], { status: 200, decision: 'APPROVE', reason_codes: ['NONE'],
    matched_rules: ['G-01', 'G-02', 'G-03', 'G-04', 'G-05', 'G-06', 'G-07', 'G-08', 'G-09', 'G-10', 'G-11', 'G-13', 'G-16'], actions: [], balance_after: 149870,
    facts: { 'f.mins_since_device_change': 38, 'f.new_device': 'D-2', 'counterparty.mins_since_beneficiary_add': 37, 'f.last_reset_method': 'CALL_CENTER',
      'f.senders_15m': 2, 'f.agents_90m': 2, 'txn.geo_is_home': false, 'txn.amount_pct_of_monthly_avg': 150, 'account.balance': 194870,
      'f.last_out_memo': null, 'f.small_card_10m': null, 'f.cust_amt_60m': 0, 'f.dev_people_60m': 1 }, forbidden: ['f.tr_max_60m'] })
}

// ======================================================================
// Night C: idempotency + validation
// ======================================================================
async function nightC() {
  const S = sid('C'), c = customer(20)
  const r1 = ruleset('I-1', [
    { id: 'I-1', priority: 1, enabled: true, text: 'If both the amount is 500 Taka or more and this account already made 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 15 minutes before this one, hold it for the analysts as card testing, and keep checking the rest.' },
  ])
  const r2 = ruleset('J-1', [
    { id: 'J-1', priority: 1, enabled: true, text: 'If the amount is 100 Taka or more, decline it as card testing and keep checking the rest.' },
  ])
  const st = start(S, t('22:00'), [{ account_id: 'A-20', customer_id: 'C-20', balance: 10000 }], r1)
  expect('idempotency', 'C#1 SESSION_START', await send(st), ACK)
  const tx2 = transfer(S, 2, t('22:05'), c, 'A-20', 600, { account_id: 'X-1' })
  const first = await send(tx2)
  expect('idempotency', 'C#2 first', first, { status: 200, decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 9400, facts: { 'f.out_count_15m': 0 } })
  expect('idempotency', 'C#3 RULES_UPDATE', await send(ev(S, 3, 'RULES_UPDATE', t('22:06'), { rules: r2 })), ACK)
  const dup = await send(tx2)
  check('idempotency', 'C#2 duplicate after RULES_UPDATE: status', first.status, dup.status)
  for (const k of ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after', 'facts'])
    check('idempotency', `C#2 duplicate after RULES_UPDATE: ${k}`, first.body[k], dup.body[k])
  expect('idempotency', 'C#2 conflicting payload', await send({ ...tx2, amount: 601 }), { status: 409, error: 'PAYLOAD_MISMATCH' })
  expect('idempotency', 'C#1 duplicate SESSION_START', await send(st), ACK)

  // Validation: each invalid seq-4 event must be 400 and must not consume seq 4.
  const good4 = transfer(S, 4, t('22:10'), c, 'A-20', 200, { account_id: 'X-2' })
  const bad = [
    ['MALFORMED_JSON (not JSON)', '{"session_id":', 'MALFORMED_JSON', true],
    ['MALFORMED_JSON (array)', '[1,2,3]', 'MALFORMED_JSON', true],
    ['MISSING_FIELD (amount absent)', (() => { const e = structuredClone(good4); delete e.amount; return e })(), 'MISSING_FIELD'],
    ['MISSING_FIELD (counterparty null)', { ...good4, counterparty: null }, 'MISSING_FIELD'],
    ['MISSING_FIELD (customer absent)', (() => { const e = structuredClone(good4); delete e.customer; return e })(), 'MISSING_FIELD'],
    ['INVALID_FIELD (negative amount)', { ...good4, amount: -5 }, 'INVALID_FIELD'],
    ['INVALID_FIELD (fractional amount)', { ...good4, amount: 10.5 }, 'INVALID_FIELD'],
    ['INVALID_FIELD (amount string)', { ...good4, amount: '200' }, 'INVALID_FIELD'],
    ['INVALID_FIELD (unknown rail)', { ...good4, rail: 'SWIFT' }, 'INVALID_FIELD'],
    ['INVALID_FIELD (bad ts)', { ...good4, ts: '2026-12-10 22:10' }, 'INVALID_FIELD'],
    ['UNKNOWN_TYPE', { ...good4, type: 'WIRE' }, 'UNKNOWN_TYPE'],
    ['UNKNOWN_SESSION', { ...good4, session_id: sid('nosuch') }, 'UNKNOWN_SESSION'],
    ['UNKNOWN_ACCOUNT (account_id)', { ...good4, account_id: 'A-999' }, 'UNKNOWN_ACCOUNT'],
    ['UNKNOWN_ACCOUNT (INTERNAL counterparty)', { ...good4, rail: 'INTERNAL', counterparty: { account_id: 'A-998', bank: 'Byte City Bank', name: 'Ghost', first_seen: null } }, 'UNKNOWN_ACCOUNT'],
  ]
  for (const [name, body, code, raw] of bad) expect('validation', `C#4 ${name}`, await send(body, raw), { status: 400, error: code })
  expect('validation', 'C#4 valid replacement after invalid ones (J-1 live)', await send(good4), { status: 200, decision: 'DECLINE', reason_codes: ['CARD_TESTING'], matched_rules: ['J-1'], actions: [], balance_after: 9400 }, 'validation')

  // Duplicate of a RULES_UPDATE (possibly 422) must repeat the first answer.
  const weird = ev(S, 5, 'RULES_UPDATE', t('22:20'), { rules: ruleset('W', [
    { id: 'W-1', priority: 1, enabled: true, text: 'Zorp the flibber whenever the quux glimmers, then frobnicate it thrice.' }]) })
  const w1 = await send(weird), w2 = await send(weird)
  check('idempotency', `C#5 duplicate RULES_UPDATE repeats first answer (first status ${w1.status})`, { s: w1.status, b: w1.body }, { s: w2.status, b: w2.body })
  if (w1.status === 422) check('idempotency', 'C#5 422 body', { error: 'COMPILATION_FAILED' }, w1.body)
  expect('idempotency', 'C#6 SESSION_END', await send(ev(S, 6, 'SESSION_END', t('22:30'))), ACK)
}

// ======================================================================
// Night D: concurrency (30 concurrent money-out requests on one account)
// ======================================================================
async function nightD() {
  const S = sid('D'), c = customer(30)
  const rs = ruleset('K', [
    { id: 'K-1', priority: 1, enabled: true, text: 'If both the amount is 1000 Taka or more and this account already made 100 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, decline it as mule activity, and keep checking the rest.' },
  ])
  expect('concurrency', 'D#1 SESSION_START', await send(start(S, t('22:00'), [{ account_id: 'A-30', customer_id: 'C-30', balance: 10000 }], rs)), ACK)
  // seq 2..30: 1500 Taka each; seq 31: 1000 Taka. All at 22:10:SS.
  const evs = []
  for (let seq = 2; seq <= 31; seq++)
    evs.push(transfer(S, seq, t('22:10', '10', String(seq).padStart(2, '0')), c, 'A-30', seq === 31 ? 1000 : 1500, { account_id: 'X-30' }))
  const order = [...evs].sort(() => Math.random() - 0.5)
  const replies = await Promise.all(order.map(e => send(e)))
  const bySeq = new Map(order.map((e, i) => [e.seq, replies[i]]))
  for (let seq = 2; seq <= 31; seq++) {
    const res = bySeq.get(seq)
    if (seq <= 7) expect('concurrency', `D#${seq}`, res, { status: 200, decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 10000 - 1500 * (seq - 1), facts: { 'f.out_count_10m': seq - 2 } }, 'concurrency')
    else if (seq <= 30) expect('concurrency', `D#${seq}`, res, { status: 200, decision: 'DECLINE', reason_codes: ['INSUFFICIENT_FUNDS'], matched_rules: [], actions: [], balance_after: 1000 })
    else expect('concurrency', `D#${seq} small one still affordable`, res, { status: 200, decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 0, facts: { 'f.out_count_10m': 29 } }, 'concurrency')
  }
  check('concurrency', 'D invariant: approve count', 7, replies.filter(r => r.body.decision === 'APPROVE').length)
  const credit = await send(ev(S, 32, 'SALARY_CREDIT', t('22:20'), { customer: c, account_id: 'A-30', amount: 1, source: 'Byte Corp' }))
  check('concurrency', 'D invariant: final balance after +1 credit', 1, credit.body.balance_after)
}

// ======================================================================
// Night F: out-of-order wave, gap expiry, STALE_SEQ late copy
// ======================================================================
async function nightF() {
  const S = sid('F'), c = customer(40)
  const rs = ruleset('O', [
    { id: 'O-1', priority: 1, enabled: true, text: "If both the customer's SIM was swapped 10 minutes ago or less and the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from this account in the 30 minutes before this one is 3000 Taka or more, decline it as an account takeover, and keep checking the rest." },
  ])
  expect('ooo', 'F#1 SESSION_START', await send(start(S, t('22:00'), [{ account_id: 'A-40', customer_id: 'C-40', balance: 10000 }], rs)), ACK)
  const tr = (seq, hm, amt) => transfer(S, seq, t(hm), c, 'A-40', amt, { account_id: 'X-40', first_seen: '2026-12-01' })
  const wave = [
    ev(S, 2, 'SIM_SWAP', t('22:01'), { customer: c }), tr(3, '22:03', 1000), tr(4, '22:04', 2000), tr(5, '22:05', 3000),
    ev(S, 6, 'LOGIN', t('22:06'), { customer: c, device_id: 'D-1', geo: 'Dhaka', success: false }), tr(7, '22:07', 500),
  ]
  const rev = [...wave].reverse()
  const replies = await Promise.all(rev.map((e, i) => sleep(i * 20).then(() => send(e))))
  const by = new Map(rev.map((e, i) => [e.seq, replies[i]]))
  const tx = (dec, rc, mr, bal, sim, sum) => ({ status: 200, decision: dec, reason_codes: rc, matched_rules: mr, actions: [], balance_after: bal, facts: { 'f.mins_since_sim_swap': sim, 'f.out_sum_30m': sum } })
  expect('ooo', 'F#2 SIM_SWAP', by.get(2), ACK)
  expect('ooo', 'F#3', by.get(3), tx('APPROVE', ['NONE'], [], 9000, 2, 0), 'ooo')
  expect('ooo', 'F#4', by.get(4), tx('APPROVE', ['NONE'], [], 7000, 3, 1000), 'ooo')
  expect('ooo', 'F#5', by.get(5), tx('DECLINE', ['ACCOUNT_TAKEOVER'], ['O-1'], 7000, 4, 3000), 'ooo')
  expect('ooo', 'F#6 LOGIN', by.get(6), ACK)
  expect('ooo', 'F#7 (declined events still in history)', by.get(7), tx('DECLINE', ['ACCOUNT_TAKEOVER'], ['O-1'], 7000, 6, 6000), 'ooo')
  // gap: seq 8 lost, seq 9 must be answered after ~gap_timeout_ms
  const seq8 = tr(8, '22:08', 100)
  const r9 = await send(tr(9, '22:09', 400))
  check('ooo', 'F#9 answered after gap timeout (>=1400ms, <8000ms)', true, r9.ms >= 1400 && r9.ms < 8000)
  expect('ooo', 'F#9 after gap', r9, tx('DECLINE', ['ACCOUNT_TAKEOVER'], ['O-1'], 7000, 8, 6500), 'ooo')
  await sleep(4200)
  expect('ooo', 'F#8 late copy >=4s after give-up', await send(seq8), { status: 409, error: 'STALE_SEQ' })
  expect('ooo', 'F#10 continues normally', await send(tr(10, '22:30', 100)), tx('APPROVE', ['NONE'], [], 6900, 29, 6900), 'ooo')
  // idempotency of a duplicate after the gap
  const dup5 = await send(wave[3])
  for (const k of ['decision', 'reason_codes', 'matched_rules', 'balance_after']) check('idempotency', `F#5 duplicate ${k}`, by.get(5).body[k], dup5.body[k])
}

// ======================================================================
// Night E1/E2: isolation — same account ids, interleaved concurrently
// ======================================================================
async function nightE() {
  const S1 = sid('E1'), S2 = sid('E2'), c = customer(1)
  const rs = ruleset('E', [
    { id: 'E-1', priority: 1, enabled: true, text: "If the customer's SIM was swapped 30 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest." },
  ])
  const [s1, s2] = await Promise.all([
    send(start(S1, t('22:00'), [{ account_id: 'A-1', customer_id: 'C-1', balance: 5000 }], rs)),
    send(start(S2, t('22:00'), [{ account_id: 'A-1', customer_id: 'C-1', balance: 7000 }], rs)),
  ])
  expect('isolation', 'E1#1', s1, ACK); expect('isolation', 'E2#1', s2, ACK)
  const mk = S => [
    S === S1 ? ev(S, 2, 'SIM_SWAP', t('22:01'), { customer: c }) : ev(S, 2, 'LOGIN', t('22:01'), { customer: c, device_id: 'D-1', geo: 'Dhaka', success: true }),
    ...[3, 4, 5].map(seq => transfer(S, seq, t(`22:0${seq + 2}`), c, 'A-1', 1000, { account_id: 'X-1', first_seen: '2026-12-01' })),
  ]
  const all = [...mk(S1), ...mk(S2)].sort(() => Math.random() - 0.5)
  const replies = await Promise.all(all.map(e => send(e)))
  const get = (S, seq) => replies[all.findIndex(e => e.session_id === S && e.seq === seq)]
  for (const seq of [3, 4, 5]) {
    expect('isolation', `E1#${seq}`, get(S1, seq), { status: 200, decision: 'HOLD', reason_codes: ['ACCOUNT_TAKEOVER'], matched_rules: ['E-1'], actions: [], balance_after: 5000 - 1000 * (seq - 2), facts: { 'f.mins_since_sim_swap': seq + 1 } }, 'isolation')
    expect('isolation', `E2#${seq}`, get(S2, seq), { status: 200, decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 7000 - 1000 * (seq - 2), facts: { 'f.mins_since_sim_swap': null } }, 'isolation')
  }
}

// ======================================================================
// Night P: one-rule nights with other spec-conformant (§1.7) wordings and operator edge cases
// ======================================================================
async function nightP() {
  const hold = 'hold it for the analysts as mule activity and keep checking the rest.'
  const cases = [
    // [name, text, matches?, facts]
    ['singular "1 day ago"', `If the customer first paid this payee 1 day ago or more, ${hold}`, true, { 'counterparty.first_seen_days': 1 }],
    ['first_seen_days w/ calendar qualifier', `If the customer first paid this payee 1 day ago or more, counted on a calendar in Dhaka, ${hold}`, true, { 'counterparty.first_seen_days': 1 }],
    ['f.dev_people_60m wording', `If the number of different customers who logged in or made transfers from this device in the 60 minutes before this one is 1 or more, ${hold}`, true, { 'f.dev_people_60m': 1 }],
    ['contains_any Bangla + case', `If the memo contains any of these, ignoring case: "টাকা", "zzz", ${hold}`, true, {}],
    ['neq rail', `If the transfer rail is something other than RTGS, ${hold}`, true, {}],
    ['is_missing on present memo', `If the memo is missing or null, ${hold}`, false, {}],
    ['type mismatch: the number 1', `If whether the payee is new equals the number 1, ${hold}`, false, { 'counterparty.is_new': false }],
    ['not over missing fact', `If it is not the case that the merchant's category is one of these: "GROCERY", ${hold}`, true, {}],
    ['empty in-list', `If the customer's segment is one of an empty list of values, which is never true, ${hold}`, false, {}],
    ['empty all', `If all of an empty list of conditions are met, which is always true, ${hold}`, true, {}],
    ['not_in over missing fact', `If the merchant's country is none of these: "BD", ${hold}`, false, {}],
    ['string vs number', `If the amount is the string "1000", ${hold}`, false, {}],
    ['failed logins 20m', `If the customer has failed to log in 1 or more times in the 20 minutes before this event, ${hold}`, true, { 'f.failed_logins_20m': 1 }],
  ]
  const c = customer(1)
  await Promise.all(cases.map(async ([name, text, match, facts]) => {
    const S = sid('P')
    const r = await sendSeq([
      start(S, t('22:00'), [{ account_id: 'A-1', customer_id: 'C-1', balance: 5000 }], ruleset('P', [{ id: 'P-1', priority: 1, enabled: true, text }])),
      ev(S, 2, 'LOGIN', t('22:05'), { customer: c, device_id: 'D-1', geo: 'Dhaka', success: false }),
      transfer(S, 3, t('22:10'), c, 'A-1', 1000, { account_id: 'X-1', first_seen: '2026-12-09' }, { geo: 'Dhaka', memo: 'টাকা পাঠাও URGENT' }),
    ])
    expect('rules', `P[${name}] start`, r[0], ACK)
    expect('rules', `P[${name}]`, r[2], match
      ? { status: 200, decision: 'HOLD', reason_codes: ['MULE_ACTIVITY'], matched_rules: ['P-1'], actions: [], balance_after: 4000, facts }
      : { status: 200, decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 4000, facts })
  }))
}

// ---------- run ----------
const health = await fetch(base + '/health').then(r => r.json()).catch(e => ({ error: String(e) }))
console.log(`Grading ${base}  health=${JSON.stringify(health)}`)
const began = performance.now()
// Independent nights run in parallel (several nights at once, as the real grader does).
const nights = { nightA, nightA2, nightB, nightG, nightC, nightD, nightF, nightE, nightP }
await Promise.all(Object.entries(nights).map(([n, f]) => f().catch(e => results.push({ dim: 'rules', name: `${n} crashed`, pass: false, expected: 'no crash', actual: String(e?.stack ?? e) }))))

console.log('\nDimension            checks  passed  rate')
let tc = 0, tp = 0
for (const d of DIMS) {
  const rs = results.filter(r => r.dim === d), p = rs.filter(r => r.pass).length
  tc += rs.length; tp += p
  console.log(`${DIM_NAMES[d].padEnd(20)} ${String(rs.length).padStart(6)}  ${String(p).padStart(6)}  ${rs.length ? (100 * p / rs.length).toFixed(1) + '%' : '-'}`)
}
console.log(`${'TOTAL'.padEnd(20)} ${String(tc).padStart(6)}  ${String(tp).padStart(6)}  ${(100 * tp / tc).toFixed(1)}%   (${((performance.now() - began) / 1000).toFixed(1)}s)`)
const fails = results.filter(r => !r.pass)
if (fails.length) {
  console.log(`\nFAILURES (${fails.length}):`)
  for (const f of fails) console.log(`  [${f.dim}] ${f.name}\n      expected: ${JSON.stringify(f.expected)}\n      actual:   ${JSON.stringify(f.actual)}`)
}
process.exitCode = fails.length ? 1 : 0

/**
 * Independent compiler corpus.
 *
 * Every expected AST below was written by hand from the Night Watch Rule Language
 * spec (§1.3–§1.7 and the §2 keyword table), NOT derived from the compiler's output.
 *
 * Comparison is structural after a semantics-preserving normalisation
 * (nested all-in-all / any-in-any are flattened, single-child all/any collapse to
 * the child, double negation is removed, is_missing values are ignored).
 * A leaf whose expected fact is `UNKNOWN` must compile to a fact that is NOT a
 * keyword of the table (so it reads as missing), with the expected op and value.
 *
 * Cases flagged `knownFailure: true` are compiler bugs found by this corpus.
 * They run as `it.fails` so the suite stays green and flips red once fixed.
 * Set CORPUS_STRICT=1 to run every case as a normal test (ignores the flags).
 */
import { describe, expect, it } from 'vitest'
import { compileRule } from '../src/compiler/index.ts'
import type { Condition, Decision, Operator, Reason } from '../src/compiler/types.ts'

// ---------------------------------------------------------------------------
// Keyword table (§2), transcribed independently from the spec.
// ---------------------------------------------------------------------------
const EVENT_FIELDS = [
  'type', 'amount', 'account_id', 'customer.id', 'customer.segment', 'customer.age_band',
  'customer.account_age_days', 'customer.last_active_days', 'customer.avg_monthly_out',
  'customer.home_geo', 'geo', 'device_id', 'rail', 'memo', 'counterparty.account_id',
  'counterparty.bank', 'counterparty.name', 'counterparty.first_seen', 'agent_id', 'card_id',
  'merchant.id', 'merchant.category', 'merchant.country', 'entry_mode', 'biller_category',
  'source', 'source_country', 'success', 'old_device_id', 'new_device_id', 'method',
  'beneficiary.account_id', 'beneficiary.bank', 'beneficiary.name', 'ref_seq', 'verdict',
].map((field) => 'event.' + field)
const BUILTINS = [
  'account.balance', 'txn.hour', 'txn.geo_is_home', 'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new', 'counterparty.first_seen_days', 'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
]
const FEATURES = [
  'f.agents_90m', 'f.bills_20m', 'f.card_30m', 'f.card_cnt_5m', 'f.card_count_10m', 'f.card_max_120m',
  'f.card_max_30m', 'f.card_txn_15m', 'f.cash_count_60m', 'f.cash_max_45m', 'f.cashouts_10m',
  'f.cp_senders_30m', 'f.cust_amt_60m', 'f.dev_big_60m', 'f.dev_fail_30m', 'f.dev_people_60m',
  'f.devices_60m', 'f.failed_25m', 'f.failed_logins_20m', 'f.failed_logins_30m', 'f.failed_logins_45m',
  'f.failed_logins_60m', 'f.last_memo', 'f.last_out_memo', 'f.last_reset_method',
  'f.mins_since_device_change', 'f.mins_since_fail', 'f.mins_since_login', 'f.mins_since_out',
  'f.mins_since_reset', 'f.mins_since_sim_swap', 'f.new_device', 'f.out_cnt_60m',
  'f.out_count_10m', 'f.out_count_15m', 'f.out_count_20m', 'f.out_count_25m', 'f.out_count_30m',
  'f.out_new_sum_90m', 'f.out_sum_30m_inc', 'f.out_sum_15m', 'f.out_sum_30m', 'f.out_sum_60m',
  'f.out_sum_90m', 'f.payers_60m', 'f.senders_15m', 'f.senders_to_cp_60m', 'f.small_card_10m',
  'f.tr_max_60m',
]
const KEYWORDS = new Set([...EVENT_FIELDS, ...BUILTINS, ...FEATURES])
const UNKNOWN = '<not a keyword>'

// ---------------------------------------------------------------------------
// AST builders and normalisation
// ---------------------------------------------------------------------------
const L = (fact: string, op: Operator, value: unknown): Condition => ({ fact, op, value })
const U = (op: Operator, value: unknown): Condition => ({ fact: UNKNOWN, op, value })
const MISSING = (fact: string): Condition => ({ fact, op: 'is_missing', value: null })
const all = (...children: Condition[]): Condition => ({ all: children })
const any = (...children: Condition[]): Condition => ({ any: children })
const not = (child: Condition): Condition => ({ not: child })
const then = (decision: Decision, reason: Reason, freeze = false) => ({ decision, reason, freeze })

function normalize(condition: Condition, mapUnknown: boolean): Condition {
  if ('all' in condition || 'any' in condition) {
    const kind = 'all' in condition ? 'all' : 'any'
    const source = 'all' in condition ? condition.all : condition.any
    const children: Condition[] = []
    for (const child of source.map((c) => normalize(c, mapUnknown))) {
      if (kind in child) children.push(...(child as Record<string, Condition[]>)[kind])
      else children.push(child)
    }
    if (children.length === 1) return children[0]
    return kind === 'all' ? { all: children } : { any: children }
  }
  if ('not' in condition) {
    const child = normalize(condition.not, mapUnknown)
    return 'not' in child ? child.not : { not: child }
  }
  const fact = mapUnknown && !KEYWORDS.has(condition.fact) ? UNKNOWN : condition.fact
  return { fact, op: condition.op, value: condition.op === 'is_missing' ? null : condition.value }
}

interface Case {
  text: string
  when: Condition
  then: ReturnType<typeof then>
  stop: boolean
  knownFailure?: true
}

const STOP = true
const GO = false

// ---------------------------------------------------------------------------
// The corpus
// ---------------------------------------------------------------------------
const CASES: Case[] = [
  // ----- Operators on the amount -----------------------------------------
  { text: "If the amount is 50000 Taka or more, then decline it as an account takeover and don't check any further rules.",
    when: L('event.amount', 'gte', 50000), then: then('DECLINE', 'ACCOUNT_TAKEOVER'), stop: STOP },
  { text: 'Hold it for the analysts as mule activity if the amount is more than 20000, and keep checking the rest.',
    when: L('event.amount', 'gt', 20000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the amount is less than 100 Taka, approve it with no fraud reason and keep checking the rest.',
    when: L('event.amount', 'lt', 100), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "When the amount is no more than 500, approve it with no fraud reason and don't check any further rules.",
    when: L('event.amount', 'lte', 500), then: then('APPROVE', 'NONE'), stop: STOP },
  { text: "If the amount is at least 5000000000 Taka, decline it as mule activity, freeze the account, and don't check any further rules.",
    when: L('event.amount', 'gte', 5000000000), then: then('DECLINE', 'MULE_ACTIVITY', true), stop: STOP },
  { text: 'If the amount is not equal to 7000, hold it as card testing and keep checking the rest.',
    when: L('event.amount', 'neq', 7000), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If the amount is something other than 0, approve it with no fraud reason and keep checking the rest.',
    when: L('event.amount', 'neq', 0), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the amount equals the string "7000", decline it as card testing and keep checking the rest.',
    when: L('event.amount', 'eq', '7000'), then: then('DECLINE', 'CARD_TESTING'), stop: GO },
  { text: 'If the amount is missing or null, hold it with no fraud reason and keep checking the rest.',
    when: MISSING('event.amount'), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If the amount is one of 100, 200 and 300, hold it as card testing and keep checking the rest.',
    when: L('event.amount', 'in', [100, 200, 300]), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "If the amount is none of these: 1, 2 and 3, decline it as card testing and don't check any further rules.",
    when: L('event.amount', 'not_in', [1, 2, 3]), then: then('DECLINE', 'CARD_TESTING'), stop: STOP },
  { text: 'If the amount is 9999 Taka or less, approve it with no fraud reason and keep checking the rest.',
    when: L('event.amount', 'lte', 9999), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the amount equals 0, decline it with no fraud reason and keep checking the rest.',
    when: L('event.amount', 'eq', 0), then: then('DECLINE', 'NONE'), stop: GO },

  // ----- Event type --------------------------------------------------------
  { text: 'If the event is a card payment and the amount is more than 10000, hold it as card testing and keep checking the rest.',
    when: all(L('event.type', 'eq', 'CARD_TXN'), L('event.amount', 'gt', 10000)), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If the event type is one of transfer, MFS cash-out and bill payment, hold it with no fraud reason and keep checking the rest.',
    when: L('event.type', 'in', ['TRANSFER', 'MFS_CASHOUT', 'BILL_PAY']), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If it is an incoming remittance and the amount is at least 200000 Taka, hold it for the analysts as mule activity and keep checking the rest.',
    when: all(L('event.type', 'eq', 'REMITTANCE_IN'), L('event.amount', 'gte', 200000)), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: "If the event is a salary credit, approve it with no fraud reason and don't check any further rules.",
    when: L('event.type', 'eq', 'SALARY_CREDIT'), then: then('APPROVE', 'NONE'), stop: STOP },
  { text: 'If the event type is none of these: login, SIM swap and password reset, approve it with no fraud reason and keep checking the rest.',
    when: L('event.type', 'not_in', ['LOGIN', 'SIM_SWAP', 'PASSWORD_RESET']), then: then('APPROVE', 'NONE'), stop: GO },

  // ----- Event fields ------------------------------------------------------
  { text: `If the customer's own account at the bank equals "ACC-0042", decline it as mule activity, freeze the account and don't check any further rules.`,
    when: L('event.account_id', 'eq', 'ACC-0042'), then: then('DECLINE', 'MULE_ACTIVITY', true), stop: STOP },
  { text: `If the customer's ID is one of "C-1" and "C-2", hold it as an account takeover and keep checking the rest.`,
    when: L('event.customer.id', 'in', ['C-1', 'C-2']), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the customer is in the elderly segment and the amount is at least 10000 Taka, hold it for the analysts as a social engineering scam and keep checking the rest.',
    when: all(L('event.customer.segment', 'eq', 'ELDERLY'), L('event.amount', 'gte', 10000)), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: "If the customer's segment is one of student and expat family, hold it as mule activity and keep checking the rest.",
    when: L('event.customer.segment', 'in', ['STUDENT', 'EXPAT_FAMILY']), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: "If the customer's segment is something other than business, approve it with no fraud reason and keep checking the rest.",
    when: L('event.customer.segment', 'neq', 'BUSINESS'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "Hold it as a social engineering scam when the customer is aged 60 or more and it's a transfer to a payee they have never paid before, and keep checking the rest.",
    when: all(L('event.customer.age_band', 'eq', '60+'), L('counterparty.is_new', 'eq', true)), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: "If the customer's age band is 18-25, hold it as mule activity and keep checking the rest.",
    when: L('event.customer.age_band', 'eq', '18-25'), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: "If the customer's age band is none of these: 26-35, 36-45 and 46-59, hold it with no fraud reason and keep checking the rest.",
    when: L('event.customer.age_band', 'not_in', ['26-35', '36-45', '46-59']), then: then('HOLD', 'NONE'), stop: GO },
  { text: "If the number of days since the customer's account was opened is less than 30, hold it as mule activity and keep checking the rest.",
    when: L('event.customer.account_age_days', 'lt', 30), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of days since the customer was last active before tonight is at least 180 and the amount is at least 20000 Taka, hold it as a dormant reactivation and keep checking the rest.',
    when: all(L('event.customer.last_active_days', 'gte', 180), L('event.amount', 'gte', 20000)), then: then('HOLD', 'DORMANT_REACTIVATION'), stop: GO },
  { text: "If the customer's average monthly outgoing amount is less than 5000 Taka, hold it as a dormant reactivation and keep checking the rest.",
    when: L('event.customer.avg_monthly_out', 'lt', 5000), then: then('HOLD', 'DORMANT_REACTIVATION'), stop: GO },
  { text: `If the customer's usual city or district equals "Dhaka", approve it with no fraud reason and keep checking the rest.`,
    when: L('event.customer.home_geo', 'eq', 'Dhaka'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: `If the place where this event was made is one of "Cox's Bazar" and "Teknaf", hold it as mule activity and keep checking the rest.`,
    when: L('event.geo', 'in', ["Cox's Bazar", 'Teknaf']), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the device used equals "DEV-999", decline it as an account takeover, freeze the account, and don't check any further rules.`,
    when: L('event.device_id', 'eq', 'DEV-999'), then: then('DECLINE', 'ACCOUNT_TAKEOVER', true), stop: STOP },
  { text: 'If the transfer is sent by RTGS and the amount is at least 1000000 Taka, hold it for the analysts with no fraud reason and keep checking the rest.',
    when: all(L('event.rail', 'eq', 'RTGS'), L('event.amount', 'gte', 1000000)), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If the transfer rail is none of NPSB and BEFTN, approve it with no fraud reason and keep checking the rest.',
    when: L('event.rail', 'not_in', ['NPSB', 'BEFTN']), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the transfer rail is internal, approve it with no fraud reason and keep checking the rest.',
    when: L('event.rail', 'eq', 'INTERNAL'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the memo contains any of these, ignoring case: "টাকা পাঠান", "বিকাশ" and "OTP", hold it as a social engineering scam and keep checking the rest.',
    when: L('event.memo', 'contains_any', ['টাকা পাঠান', 'বিকাশ', 'OTP']), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If the memo the customer wrote is missing or null and the amount is at least 30000, hold it as mule activity and keep checking the rest.',
    when: all(MISSING('event.memo'), L('event.amount', 'gte', 30000)), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the memo equals the number 5, decline it as card testing and keep checking the rest.',
    when: L('event.memo', 'eq', 5), then: then('DECLINE', 'CARD_TESTING'), stop: GO },
  { text: `If the payee's account equals "ACC-777", decline it as mule activity and don't check any further rules.`,
    when: L('event.counterparty.account_id', 'eq', 'ACC-777'), then: then('DECLINE', 'MULE_ACTIVITY'), stop: STOP },
  { text: `If the payee's bank is none of these: "Pubali Bank", hold it with no fraud reason and keep checking the rest.`,
    when: L('event.counterparty.bank', 'not_in', ['Pubali Bank']), then: then('HOLD', 'NONE'), stop: GO },
  { text: `If the payee's name contains any of these, ignoring case: "crypto", "forex" and "lottery", hold it as a social engineering scam and keep checking the rest.`,
    when: L('event.counterparty.name', 'contains_any', ['crypto', 'forex', 'lottery']), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If the date this customer first paid this payee is missing or null, hold it with no fraud reason and keep checking the rest.',
    when: MISSING('event.counterparty.first_seen'), then: then('HOLD', 'NONE'), stop: GO },
  { text: `If the MFS agent who paid the cash out equals "AG-13", decline it as mule activity and keep checking the rest.`,
    when: L('event.agent_id', 'eq', 'AG-13'), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the card used is one of "CARD-1" and "CARD-2", decline it as card testing and don't check any further rules.`,
    when: L('event.card_id', 'in', ['CARD-1', 'CARD-2']), then: then('DECLINE', 'CARD_TESTING'), stop: STOP },
  { text: `If the merchant's ID equals "M-55", hold it as card testing and keep checking the rest.`,
    when: L('event.merchant.id', 'eq', 'M-55'), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: `If what the merchant sells is one of "GAMBLING", "CRYPTO" and "GIFT_CARDS", hold it as card testing and keep checking the rest.`,
    when: L('event.merchant.category', 'in', ['GAMBLING', 'CRYPTO', 'GIFT_CARDS']), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: `If the merchant's country is none of these: "BD", hold it as card testing and keep checking the rest.`,
    when: L('event.merchant.country', 'not_in', ['BD']), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "If the card payment is made online and the amount is less than 50, decline it as card testing and don't check any further rules.",
    when: all(L('event.entry_mode', 'eq', 'ONLINE'), L('event.amount', 'lt', 50)), then: then('DECLINE', 'CARD_TESTING'), stop: STOP },
  { text: 'If the card was used at a point of sale, approve it with no fraud reason and keep checking the rest.',
    when: L('event.entry_mode', 'eq', 'POS'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: `If the kind of bill is "ELECTRICITY", approve it with no fraud reason and keep checking the rest.`,
    when: L('event.biller_category', 'eq', 'ELECTRICITY'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: `If who paid the salary equals "ACME Ltd", approve it with no fraud reason and don't check any further rules.`,
    when: L('event.source', 'eq', 'ACME Ltd'), then: then('APPROVE', 'NONE'), stop: STOP },
  { text: `If where the remittance came from is one of "AE", "SA" and "QA", approve it with no fraud reason and keep checking the rest.`,
    when: L('event.source_country', 'in', ['AE', 'SA', 'QA']), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If whether the login worked equals false, hold it as an account takeover and keep checking the rest.',
    when: L('event.success', 'eq', false), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: `If the device before the change equals "D-OLD", hold it as an account takeover and keep checking the rest.`,
    when: L('event.old_device_id', 'eq', 'D-OLD'), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: `If the device after the change is something other than "D-1", hold it as an account takeover and keep checking the rest.`,
    when: L('event.new_device_id', 'neq', 'D-1'), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: `If how the password was reset equals "CALL_CENTER", hold it as a social engineering scam and keep checking the rest.`,
    when: L('event.method', 'eq', 'CALL_CENTER'), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: `If the account saved as a payee equals "ACC-9", hold it as mule activity and keep checking the rest.`,
    when: L('event.beneficiary.account_id', 'eq', 'ACC-9'), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the saved payee's bank equals "City Bank", approve it with no fraud reason and keep checking the rest.`,
    when: L('event.beneficiary.bank', 'eq', 'City Bank'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: `If the saved payee's name contains any of these, ignoring case: "agent", hold it as mule activity and keep checking the rest.`,
    when: L('event.beneficiary.name', 'contains_any', ['agent']), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the seq of the earlier event the verdict is about is less than 10, approve it with no fraud reason and keep checking the rest.',
    when: L('event.ref_seq', 'lt', 10), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "If the analysts' verdict is fraud, hold it as an account takeover and keep checking the rest.",
    when: L('event.verdict', 'eq', 'FRAUD'), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the analysts' verdict is legit, approve it with no fraud reason and don't check any further rules.",
    when: L('event.verdict', 'eq', 'LEGIT'), then: then('APPROVE', 'NONE'), stop: STOP },

  // ----- Built-in facts ----------------------------------------------------
  { text: "If what the customer could still spend from their account just before this event is less than 0, decline it with no fraud reason and don't check any further rules.",
    when: L('account.balance', 'lt', 0), then: then('DECLINE', 'NONE'), stop: STOP },
  { text: 'If the account balance just before this event is less than -5, decline it with no fraud reason and keep checking the rest.',
    when: L('account.balance', 'lt', -5), then: then('DECLINE', 'NONE'), stop: GO },
  { text: 'If the hour a clock in Dhaka showed when the event happened is 3 or less, hold it as an account takeover and keep checking the rest.',
    when: L('txn.hour', 'lte', 3), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'Hold it as an account takeover when the hour a clock in Dhaka showed at the time of the event is one of 0, 1, 2 and 3, and keep checking the rest.',
    when: L('txn.hour', 'in', [0, 1, 2, 3]), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If whether the event was made exactly in the customer's usual city or district is false, hold it as an account takeover and keep checking the rest.",
    when: L('txn.geo_is_home', 'eq', false), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the amount as a percentage of the customer's average monthly outgoing amount is at least 300, hold it as a dormant reactivation and keep checking the rest.",
    when: L('txn.amount_pct_of_monthly_avg', 'gte', 300), then: then('HOLD', 'DORMANT_REACTIVATION'), stop: GO },
  { text: 'If whether the payee is new equals the number 1, decline it as mule activity and keep checking the rest.',
    when: L('counterparty.is_new', 'eq', 1), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of days ago, counted on a calendar in Dhaka, that the customer first paid this payee is less than 3, hold it as a social engineering scam and keep checking the rest.',
    when: L('counterparty.first_seen_days', 'lt', 3), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: "If the bank's analysts have confirmed this payee as a fraudster, decline it as mule activity, freeze the account, and don't check any further rules.",
    when: L('counterparty.confirmed_fraud', 'eq', true), then: then('DECLINE', 'MULE_ACTIVITY', true), stop: STOP },
  { text: 'If whether the analysts have confirmed this payee as a fraudster is false, approve it with no fraud reason and keep checking the rest.',
    when: L('counterparty.confirmed_fraud', 'eq', false), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the full minutes since this customer last added this payee as a beneficiary are 30 or less, hold it as a social engineering scam and keep checking the rest.',
    when: L('counterparty.mins_since_beneficiary_add', 'lte', 30), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },

  // ----- Features ------------------------------------------------------------
  { text: 'If the number of different MFS agents among the MFS cash-outs from the same account in the 90 minutes before this event, counting this cash-out too, is at least 3, decline it as mule activity and keep checking the rest.',
    when: L('f.agents_90m', 'gte', 3), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If this account made 5 or more bill payments in the 20 minutes before this one, hold it as card testing and keep checking the rest.',
    when: L('f.bills_20m', 'gte', 5), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If the number of earlier card payments with the same card in the 30 minutes before this one is more than 4, hold it as card testing and keep checking the rest.',
    when: L('f.card_30m', 'gt', 4), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "If the number of earlier card payments on the same card in the 5 minutes before this one is at least 3, decline it as card testing and don't check any further rules.",
    when: L('f.card_cnt_5m', 'gte', 3), then: then('DECLINE', 'CARD_TESTING'), stop: STOP },
  { text: 'If the number of earlier card payments on the same card in the 10 minutes before this event is 6 or more, decline it as card testing and keep checking the rest.',
    when: L('f.card_count_10m', 'gte', 6), then: then('DECLINE', 'CARD_TESTING'), stop: GO },
  { text: 'If the largest amount among the card payments on the same card in the 120 minutes before this event, including this payment, is at least 50000, hold it as card testing and keep checking the rest.',
    when: L('f.card_max_120m', 'gte', 50000), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If the largest amount among earlier card payments on the same card in the 30 minutes before this one is less than 100, hold it as card testing and keep checking the rest.',
    when: L('f.card_max_30m', 'lt', 100), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If the number of earlier card payments on the same card in the 15 minutes before this one is at least 10, decline it as card testing and keep checking the rest.',
    when: L('f.card_txn_15m', 'gte', 10), then: then('DECLINE', 'CARD_TESTING'), stop: GO },
  { text: 'If the number of earlier MFS cash-outs by the same customer in the 60 minutes before this event is 3 or more, hold it as mule activity and keep checking the rest.',
    when: L('f.cash_count_60m', 'gte', 3), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the largest amount among earlier MFS cash-outs from the same account in the 45 minutes before this one is more than 20000, hold it as mule activity and keep checking the rest.',
    when: L('f.cash_max_45m', 'gt', 20000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of earlier MFS cash-outs from the same account in the 10 minutes before this one is at least 2, hold it as mule activity and keep checking the rest.',
    when: L('f.cashouts_10m', 'gte', 2), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of different sending accounts among the transfers to the same payee account in the 30 minutes before this event, counting this transfer too, is at least 4, decline it as mule activity and keep checking the rest.',
    when: L('f.cp_senders_30m', 'gte', 4), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the total amount of earlier transfers or logins by the same customer in the 60 minutes before this event is more than 100000, hold it as an account takeover and keep checking the rest.',
    when: L('f.cust_amt_60m', 'gt', 100000), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the number of earlier transfers or MFS cash-outs from the same device whose amount is 10000 Taka or more, in the 60 minutes before this event, is at least 2, hold it as mule activity and keep checking the rest.',
    when: L('f.dev_big_60m', 'gte', 2), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of earlier failed logins on the same device in the 30 minutes before this event is 5 or more, hold it as an account takeover and keep checking the rest.',
    when: L('f.dev_fail_30m', 'gte', 5), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the number of different customers among earlier logins or transfers on the same device in the 60 minutes before this event is at least 3, hold it as an account takeover and keep checking the rest.',
    when: L('f.dev_people_60m', 'gte', 3), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the number of different devices among earlier logins by the same customer in the 60 minutes before this one is more than 2, hold it as an account takeover and keep checking the rest.',
    when: L('f.devices_60m', 'gt', 2), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the customer has failed to log in at least 4 times in the 25 minutes before this event, hold it as an account takeover and keep checking the rest.',
    when: L('f.failed_25m', 'gte', 4), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the customer has failed to log in 2 or more times in the 20 minutes before this event, hold it as an account takeover and keep checking the rest.',
    when: L('f.failed_logins_20m', 'gte', 2), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the number of earlier failed logins by the same customer in the 30 minutes before this event is more than 3, hold it as an account takeover and keep checking the rest.',
    when: L('f.failed_logins_30m', 'gt', 3), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the customer has failed to log in 2 or more times in the 45 minutes before this event, decline it as an account takeover and don't check any further rules.",
    when: L('f.failed_logins_45m', 'gte', 2), then: then('DECLINE', 'ACCOUNT_TAKEOVER'), stop: STOP },
  { text: 'If the customer has failed to log in at least 6 times in the 60 minutes before this event, decline it as an account takeover, freeze the account and keep checking the rest.',
    when: L('f.failed_logins_60m', 'gte', 6), then: then('DECLINE', 'ACCOUNT_TAKEOVER', true), stop: GO },
  { text: 'If the memo of the latest earlier transfer from the same account contains any of these, ignoring case: "loan", hold it as a social engineering scam and keep checking the rest.',
    when: L('f.last_memo', 'contains_any', ['loan']), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If the memo of the latest earlier transfer or MFS cash-out from the same account equals "Cash", hold it as mule activity and keep checking the rest.',
    when: L('f.last_out_memo', 'eq', 'Cash'), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the method of the customer's latest earlier password reset equals "SMS_OTP", hold it as an account takeover and keep checking the rest.`,
    when: L('f.last_reset_method', 'eq', 'SMS_OTP'), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the customer's latest device change was 30 minutes ago or less, hold it as an account takeover and keep checking the rest.",
    when: L('f.mins_since_device_change', 'lte', 30), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the customer's latest failed login was less than 10 minutes ago, hold it as an account takeover and keep checking the rest.",
    when: L('f.mins_since_fail', 'lt', 10), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the customer's latest successful login was more than 600 minutes ago, hold it as a dormant reactivation and keep checking the rest.",
    when: L('f.mins_since_login', 'gt', 600), then: then('HOLD', 'DORMANT_REACTIVATION'), stop: GO },
  { text: 'If the latest earlier outgoing payment (a transfer, MFS cash-out, card payment or bill payment) from the same account was 2 minutes ago or less, hold it as card testing and keep checking the rest.',
    when: L('f.mins_since_out', 'lte', 2), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "If the customer's latest password reset was 15 minutes ago or less, hold it as an account takeover and keep checking the rest.",
    when: L('f.mins_since_reset', 'lte', 15), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the customer's SIM was swapped 60 minutes ago or less, decline it as an account takeover and don't check any further rules.",
    when: L('f.mins_since_sim_swap', 'lte', 60), then: then('DECLINE', 'ACCOUNT_TAKEOVER'), stop: STOP },
  { text: "If the new device from the customer's latest earlier device change is missing or null, approve it with no fraud reason and keep checking the rest.",
    when: MISSING('f.new_device'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 60 minutes before this one is at least 8, hold it as mule activity and keep checking the rest.',
    when: L('f.out_cnt_60m', 'gte', 8), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, hold it as card testing and keep checking the rest.',
    when: L('f.out_count_10m', 'gte', 1), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 15 minutes before this one is more than 3, hold it as mule activity and keep checking the rest.',
    when: L('f.out_count_15m', 'gt', 3), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 20 minutes before this one is at least 4, hold it as mule activity and keep checking the rest.',
    when: L('f.out_count_20m', 'gte', 4), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 25 minutes before this one is 5 or more, hold it as mule activity and keep checking the rest.',
    when: L('f.out_count_25m', 'gte', 5), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one is no more than 0, approve it with no fraud reason and keep checking the rest.',
    when: L('f.out_count_30m', 'lte', 0), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the total amount of earlier transfers from the same account to payees this customer had never paid before, in the 90 minutes before this one, is at least 100000, hold it as a social engineering scam and keep checking the rest.',
    when: L('f.out_new_sum_90m', 'gte', 100000), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this event, including this one, is more than 200000, hold it as mule activity and keep checking the rest.',
    when: L('f.out_sum_30m_inc', 'gt', 200000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the total amount of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 15 minutes before this one is at least 50000, hold it as mule activity and keep checking the rest.',
    when: L('f.out_sum_15m', 'gte', 50000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the total amount of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one is at least 80000, hold it as mule activity and keep checking the rest.',
    when: L('f.out_sum_30m', 'gte', 80000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the sum of the amounts of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 60 minutes before this one is more than 150000, hold it as mule activity and keep checking the rest.',
    when: L('f.out_sum_60m', 'gt', 150000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the total amount of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 90 minutes before this one is 300000 Taka or more, decline it as mule activity and keep checking the rest.',
    when: L('f.out_sum_90m', 'gte', 300000), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of different sending accounts among earlier transfers to the same payee account in the 60 minutes before this event, not counting this transfer, is at least 5, hold it as mule activity and keep checking the rest.',
    when: L('f.payers_60m', 'gte', 5), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of different sending accounts among the transfers to the same payee account in the 15 minutes before this event, including this transfer, is at least 3, hold it as mule activity and keep checking the rest.',
    when: L('f.senders_15m', 'gte', 3), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: "If the number of different sending accounts among the transfers to the same payee account in the 60 minutes before this event, counting this transfer too, is at least 6, decline it as mule activity, freeze the account and don't check any further rules.",
    when: L('f.senders_to_cp_60m', 'gte', 6), then: then('DECLINE', 'MULE_ACTIVITY', true), stop: STOP },
  { text: 'If the number of earlier card payments of 100 Taka or less on the same card in the 10 minutes before this one is at least 3, decline it as card testing and keep checking the rest.',
    when: L('f.small_card_10m', 'gte', 3), then: then('DECLINE', 'CARD_TESTING'), stop: GO },
  { text: 'If the largest amount among earlier transfers from the same account in the 60 minutes before this one is at least 50000, hold it as mule activity and keep checking the rest.',
    when: L('f.tr_max_60m', 'gte', 50000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },

  // ----- Spec examples (§1.7, Night 0) ------------------------------------
  { text: "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
    when: all(L('f.mins_since_sim_swap', 'lte', 60), L('counterparty.is_new', 'eq', true), any(L('event.amount', 'gte', 50000), L('f.out_count_10m', 'gte', 1))),
    then: then('DECLINE', 'ACCOUNT_TAKEOVER', true), stop: STOP },
  { text: "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
    when: all(L('f.mins_since_sim_swap', 'lte', 60), L('counterparty.is_new', 'eq', true), any(L('event.amount', 'gte', 50000), L('f.out_count_10m', 'gte', 1))),
    then: then('DECLINE', 'ACCOUNT_TAKEOVER', true), stop: STOP },
  { text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.',
    when: all(L('f.failed_logins_45m', 'gte', 2), L('f.mins_since_sim_swap', 'lte', 60)), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },

  // ----- Grouping, negation and nesting -----------------------------------
  { text: `If either the payee's bank equals "Unknown Bank" or the payee's name equals "X", hold it as mule activity and keep checking the rest.`,
    when: any(L('event.counterparty.bank', 'eq', 'Unknown Bank'), L('event.counterparty.name', 'eq', 'X')), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'Decline it as mule activity and freeze the account when all of these: the amount is at least 10000; the event is an MFS cash-out; the number of different MFS agents among the MFS cash-outs from the same account in the 90 minutes before this event, counting this cash-out too, is at least 3. Once that matches, don\'t check any further rules.',
    when: all(L('event.amount', 'gte', 10000), L('event.type', 'eq', 'MFS_CASHOUT'), L('f.agents_90m', 'gte', 3)), then: then('DECLINE', 'MULE_ACTIVITY', true), stop: STOP },
  { text: 'If any one of these: the memo contains any of these, ignoring case: "gift"; the customer is in the elderly segment; the amount is at least 100000, then hold it as a social engineering scam and keep checking the rest.',
    when: any(L('event.memo', 'contains_any', ['gift']), L('event.customer.segment', 'eq', 'ELDERLY'), L('event.amount', 'gte', 100000)), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: `If it is not the case that both the customer's usual city or district equals "Dhaka" and the amount is less than 1000, hold it with no fraud reason and keep checking the rest.`,
    when: not(all(L('event.customer.home_geo', 'eq', 'Dhaka'), L('event.amount', 'lt', 1000))), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If it is not the case that the memo is missing or null, approve it with no fraud reason and keep checking the rest.',
    when: not(MISSING('event.memo')), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If both the amount is at least 1000 and either the transfer is sent by RTGS or both the customer is in the elderly segment and it is not the case that either the memo contains any of these, ignoring case: "gift" or it\'s a transfer to a payee they have never paid before, then hold it as a social engineering scam and keep checking the rest.',
    when: all(L('event.amount', 'gte', 1000), any(L('event.rail', 'eq', 'RTGS'), all(L('event.customer.segment', 'eq', 'ELDERLY'), not(any(L('event.memo', 'contains_any', ['gift']), L('counterparty.is_new', 'eq', true)))))),
    then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: "Hold it for the analysts as an account takeover when four things come together: the customer's latest device change was 30 minutes ago or less; the customer's latest password reset was 30 minutes ago or less; it's a transfer to a payee they have never paid before; and the amount is at least 20000 Taka. Once that matches, keep checking the rest.",
    when: all(L('f.mins_since_device_change', 'lte', 30), L('f.mins_since_reset', 'lte', 30), L('counterparty.is_new', 'eq', true), L('event.amount', 'gte', 20000)),
    then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If either both the event is a card payment and the card payment is made online, or both the event is an MFS cash-out and the amount is more than 25000, hold it as card testing and keep checking the rest.',
    when: any(all(L('event.type', 'eq', 'CARD_TXN'), L('event.entry_mode', 'eq', 'ONLINE')), all(L('event.type', 'eq', 'MFS_CASHOUT'), L('event.amount', 'gt', 25000))),
    then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "If all of these: the amount is at least 5000; either the transfer is sent by NPSB or the transfer is sent by BEFTN; and it is not the case that the payee's bank is missing or null, then hold it with no fraud reason and keep checking the rest.",
    when: all(L('event.amount', 'gte', 5000), any(L('event.rail', 'eq', 'NPSB'), L('event.rail', 'eq', 'BEFTN')), not(MISSING('event.counterparty.bank'))),
    then: then('HOLD', 'NONE'), stop: GO },
  { text: "When both the customer is aged 60 or more and the number of days since the customer was last active before tonight is at least 365, decline it as a dormant reactivation. Once that matches, don't check any further rules.",
    when: all(L('event.customer.age_band', 'eq', '60+'), L('event.customer.last_active_days', 'gte', 365)), then: then('DECLINE', 'DORMANT_REACTIVATION'), stop: STOP },
  { text: 'If it is not the case that either the customer is in the salaried segment or the customer is in the business segment, hold it with no fraud reason and keep checking the rest.',
    when: not(any(L('event.customer.segment', 'eq', 'SALARIED'), L('event.customer.segment', 'eq', 'BUSINESS'))), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If whether the login worked equals true and the customer has failed to log in 3 or more times in the 30 minutes before this event, hold it as an account takeover and keep checking the rest.',
    when: all(L('event.success', 'eq', true), L('f.failed_logins_30m', 'gte', 3)), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },

  // ----- Empty lists and empty groups --------------------------------------
  { text: 'If all of an empty list of conditions are met, which is always true, approve it with no fraud reason and keep checking the rest.',
    when: all(), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "If any one of an empty list of conditions is met, which is never true, decline it as card testing and don't check any further rules.",
    when: any(), then: then('DECLINE', 'CARD_TESTING'), stop: STOP },
  { text: 'If the merchant category is one of an empty list of values, which is never true, hold it as card testing and keep checking the rest.',
    when: L('event.merchant.category', 'in', []), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "If the payee's bank is none of an empty list of values, which is always true, approve it with no fraud reason and keep checking the rest.",
    when: L('event.counterparty.bank', 'not_in', []), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the memo contains any of an empty list of values, which is never true, hold it as a social engineering scam and keep checking the rest.',
    when: L('event.memo', 'contains_any', []), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If both the amount is at least 1 and all of an empty list of conditions are met, which is always true, then hold it as mule activity and keep checking the rest.',
    when: all(L('event.amount', 'gte', 1), all()), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If either the amount is more than 10 or any one of an empty list of conditions is met, which is never true, then hold it as mule activity and keep checking the rest.',
    when: any(L('event.amount', 'gt', 10), any()), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },

  // ----- Unknown facts and undefined windows -------------------------------
  { text: "If the customer's risk score is more than 80, decline it as an account takeover and don't check any further rules.",
    when: U('gt', 80), then: then('DECLINE', 'ACCOUNT_TAKEOVER'), stop: STOP },
  { text: 'If the customer has failed to log in 3 or more times in the 50 minutes before this event, hold it as an account takeover and keep checking the rest.',
    when: U('gte', 3), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 35 minutes before this one is at least 2, hold it as mule activity and keep checking the rest.',
    when: U('gte', 2), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the total amount of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 45 minutes before this one is at least 90000, hold it as mule activity and keep checking the rest.',
    when: U('gte', 90000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of earlier card payments on the same card in the 20 minutes before this one is at least 5, decline it as card testing and keep checking the rest.',
    when: U('gte', 5), then: then('DECLINE', 'CARD_TESTING'), stop: GO },
  { text: `If it is not the case that the customer's loyalty tier equals "GOLD", hold it with no fraud reason and keep checking the rest.`,
    when: not(U('eq', 'GOLD')), then: then('HOLD', 'NONE'), stop: GO },
  { text: "If the device's trust score is missing or null, hold it as an account takeover and keep checking the rest.",
    when: { fact: UNKNOWN, op: 'is_missing', value: null }, then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If both the amount is at least 1000 and the customer's credit score is less than 500, hold it with no fraud reason and keep checking the rest.",
    when: all(L('event.amount', 'gte', 1000), U('lt', 500)), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If the number of different sending accounts among the transfers to the same payee account in the 45 minutes before this event, including this transfer, is at least 3, hold it as mule activity and keep checking the rest.',
    when: U('gte', 3), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of earlier MFS cash-outs from the same account in the 120 minutes before this one is at least 4, hold it as mule activity and keep checking the rest.',
    when: U('gte', 4), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },

  // ----- Typed values, null, quoted traps ----------------------------------
  { text: `If the memo equals "decline it as mule activity and don't check any further rules", approve it with no fraud reason and keep checking the rest.`,
    when: L('event.memo', 'eq', "decline it as mule activity and don't check any further rules"), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the memo contains any of these, ignoring case: "if", "when" and "either", hold it as a social engineering scam and keep checking the rest.',
    when: L('event.memo', 'contains_any', ['if', 'when', 'either']), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If the hour a clock in Dhaka showed when the event happened equals the string "23", hold it with no fraud reason and keep checking the rest.',
    when: L('txn.hour', 'eq', '23'), then: then('HOLD', 'NONE'), stop: GO },
  { text: "If the payee's bank is not equal to null, approve it with no fraud reason and keep checking the rest.",
    when: L('event.counterparty.bank', 'neq', null), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the memo equals "", hold it as mule activity and keep checking the rest.',
    when: L('event.memo', 'eq', ''), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the memo equals "  Cash  ", hold it as mule activity and keep checking the rest.',
    when: L('event.memo', 'eq', '  Cash  '), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the seq of the earlier event the verdict is about equals the string "12", approve it with no fraud reason and keep checking the rest.',
    when: L('event.ref_seq', 'eq', '12'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the transfer rail equals the string "rtgs", hold it with no fraud reason and keep checking the rest.',
    when: L('event.rail', 'eq', 'rtgs'), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If the amount is one of the string "100" and 100, approve it as card testing and keep checking the rest.',
    when: L('event.amount', 'in', ['100', 100]), then: then('APPROVE', 'CARD_TESTING'), stop: GO },
  { text: `If the merchant category is one of "GROCERY", hold it with no fraud reason and keep checking the rest.`,
    when: L('event.merchant.category', 'in', ['GROCERY']), then: then('HOLD', 'NONE'), stop: GO },

  // ----- Outcome phrasing variants -------------------------------------------
  { text: 'When the amount is at least 1, decline it with no fraud reason. Once that matches, keep checking the rest.',
    when: L('event.amount', 'gte', 1), then: then('DECLINE', 'NONE'), stop: GO },
  { text: "Approve it with no fraud reason and don't check any further rules if the event is a salary credit.",
    when: L('event.type', 'eq', 'SALARY_CREDIT'), then: then('APPROVE', 'NONE'), stop: STOP },
  { text: 'Hold it as card testing if the number of earlier card payments on the same card in the 5 minutes before this one is at least 2. Once that matches, keep checking the rest.',
    when: L('f.card_cnt_5m', 'gte', 2), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "If the amount is at least 70000 Taka, then decline it as a social engineering scam and freeze the account. Once that matches, don't check any further rules.",
    when: L('event.amount', 'gte', 70000), then: then('DECLINE', 'SOCIAL_ENGINEERING_SCAM', true), stop: STOP },

  // ----- Extra coverage added after the first run ---------------------------
  { text: 'If the event is an incoming remittance, approve it with no fraud reason and keep checking the rest.',
    when: L('event.type', 'eq', 'REMITTANCE_IN'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the event type is one of salary credit and incoming remittance, approve it with no fraud reason and keep checking the rest.',
    when: L('event.type', 'in', ['SALARY_CREDIT', 'REMITTANCE_IN']), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "If the customer's age band is one of 18-25 and 26-35, hold it as mule activity and keep checking the rest.",
    when: L('event.customer.age_band', 'in', ['18-25', '26-35']), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: "If the customer's age band is 46-59 and the amount is at least 40000, hold it as a social engineering scam and keep checking the rest.",
    when: all(L('event.customer.age_band', 'eq', '46-59'), L('event.amount', 'gte', 40000)), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account, in the 30 minutes before this one, is at least 100, hold it as mule activity and keep checking the rest.',
    when: L('f.out_sum_30m', 'gte', 100), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the customer is a student, hold it as mule activity and keep checking the rest.',
    when: L('event.customer.segment', 'eq', 'STUDENT'), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the customer belongs to the expat family segment, approve it with no fraud reason and keep checking the rest.',
    when: L('event.customer.segment', 'eq', 'EXPAT_FAMILY'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "If the event is an analyst verdict and the analysts' verdict is fraud, hold it as an account takeover and keep checking the rest.",
    when: all(L('event.type', 'eq', 'ANALYST_VERDICT'), L('event.verdict', 'eq', 'FRAUD')), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: `If the event is a beneficiary add and the saved payee's bank equals "bKash", hold it as mule activity and keep checking the rest.`,
    when: all(L('event.type', 'eq', 'BENEFICIARY_ADD'), L('event.beneficiary.bank', 'eq', 'bKash')), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the event is a device change, hold it as an account takeover and keep checking the rest.',
    when: L('event.type', 'eq', 'DEVICE_CHANGE'), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the payee's account is missing or null, approve it with no fraud reason and keep checking the rest.",
    when: MISSING('event.counterparty.account_id'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: `If the merchant's country is one of "IN", "PK" and "NG" and the card payment is made online, hold it as card testing and keep checking the rest.`,
    when: all(L('event.merchant.country', 'in', ['IN', 'PK', 'NG']), L('event.entry_mode', 'eq', 'ONLINE')), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If the customer has failed to log in at least 2 times in the 20 minutes before this event and the customer has failed to log in at least 5 times in the 60 minutes before this event, decline it as an account takeover and keep checking the rest.',
    when: all(L('f.failed_logins_20m', 'gte', 2), L('f.failed_logins_60m', 'gte', 5)), then: then('DECLINE', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the event is a SIM swap, hold it as an account takeover and keep checking the rest.',
    when: L('event.type', 'eq', 'SIM_SWAP'), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the event is a password reset, hold it as an account takeover and keep checking the rest.',
    when: L('event.type', 'eq', 'PASSWORD_RESET'), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the event type is one of device change and analyst verdict, hold it as an account takeover and keep checking the rest.',
    when: L('event.type', 'in', ['DEVICE_CHANGE', 'ANALYST_VERDICT']), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO, knownFailure: true },
  { text: 'If the event is a login and whether the login worked equals false, hold it as an account takeover and keep checking the rest.',
    when: all(L('event.type', 'eq', 'LOGIN'), L('event.success', 'eq', false)), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the event type is analyst verdict, hold it as an account takeover and keep checking the rest.',
    when: L('event.type', 'eq', 'ANALYST_VERDICT'), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO, knownFailure: true },
  { text: "If the customer's age band is one of 60+ and 46-59, hold it as a social engineering scam and keep checking the rest.",
    when: L('event.customer.age_band', 'in', ['60+', '46-59']), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: "If the number of days since the customer's account was opened is 7 or less, and the number of days since the customer was last active before tonight is 90 or more, hold it as a dormant reactivation and keep checking the rest.",
    when: all(L('event.customer.account_age_days', 'lte', 7), L('event.customer.last_active_days', 'gte', 90)), then: then('HOLD', 'DORMANT_REACTIVATION'), stop: GO },
  { text: 'If the amount, in Taka, is at least 1000, hold it with no fraud reason and keep checking the rest.',
    when: L('event.amount', 'gte', 1000), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If the largest amount among the card payments on the same card in the 120 minutes before this event, including this payment, is at least 50000 and the card payment is made online, decline it as card testing and keep checking the rest.',
    when: all(L('f.card_max_120m', 'gte', 50000), L('event.entry_mode', 'eq', 'ONLINE')), then: then('DECLINE', 'CARD_TESTING'), stop: GO },
  { text: `If all of these: it's a transfer to a payee they have never paid before; it is not the case that either the transfer rail is internal or both the payee's bank equals "Pubali Bank" and the customer is in the general segment; and the amount is more than 0, then decline it as a social engineering scam and keep checking the rest.`,
    when: all(L('counterparty.is_new', 'eq', true), not(any(L('event.rail', 'eq', 'INTERNAL'), all(L('event.counterparty.bank', 'eq', 'Pubali Bank'), L('event.customer.segment', 'eq', 'GENERAL')))), L('event.amount', 'gt', 0)),
    then: then('DECLINE', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If the memo contains any of these, ignoring case: "a, b" and "c; d", hold it as mule activity and keep checking the rest.',
    when: L('event.memo', 'contains_any', ['a, b', 'c; d']), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  // ----- Round 3: outcome-first, two-sentence, nested groups inside lists, polarity
  { text: "Decline it as card testing when the number of earlier card payments of 100 Taka or less on the same card in the 10 minutes before this one is at least 5. Once that matches, don't check any further rules.",
    when: L('f.small_card_10m', 'gte', 5), then: then('DECLINE', 'CARD_TESTING'), stop: STOP },
  // "paid before" is the boolean said as false, not a negation (negation is only ever "it is not the case that").
  { text: "Hold it as mule activity if it's a transfer to a payee they have paid before and the amount is at least 100000, and keep checking the rest.",
    when: all(L('counterparty.is_new', 'eq', false), L('event.amount', 'gte', 100000)), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO, knownFailure: true },
  { text: 'If this customer has paid the payee before, approve it with no fraud reason and keep checking the rest.',
    when: L('counterparty.is_new', 'eq', false), then: then('APPROVE', 'NONE'), stop: GO, knownFailure: true },
  { text: 'If whether the payee is new equals false, approve it with no fraud reason and keep checking the rest.',
    when: L('counterparty.is_new', 'eq', false), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "If the event was not made in the customer's usual city or district and the amount is more than 30000, hold it as an account takeover and keep checking the rest.",
    when: all(L('txn.geo_is_home', 'eq', false), L('event.amount', 'gt', 30000)), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the event was made in the customer's usual city or district, approve it with no fraud reason and keep checking the rest.",
    when: L('txn.geo_is_home', 'eq', true), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "Hold it as an account takeover when all of these: the customer's latest SIM swap was 120 minutes ago or less; either the customer's latest password reset was 120 minutes ago or less or the customer's latest device change was 120 minutes ago or less; and the amount is at least 10000 Taka. Once that matches, keep checking the rest.",
    when: all(L('f.mins_since_sim_swap', 'lte', 120), any(L('f.mins_since_reset', 'lte', 120), L('f.mins_since_device_change', 'lte', 120)), L('event.amount', 'gte', 10000)),
    then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "Decline it as mule activity, freeze the account and don't check any further rules if any one of these: both the event is an MFS cash-out and the number of earlier MFS cash-outs from the same account in the 10 minutes before this one is at least 3; both it's a transfer to a payee they have never paid before and the number of different sending accounts among the transfers to the same payee account in the 15 minutes before this event, including this transfer, is at least 4.",
    when: any(all(L('event.type', 'eq', 'MFS_CASHOUT'), L('f.cashouts_10m', 'gte', 3)), all(L('counterparty.is_new', 'eq', true), L('f.senders_15m', 'gte', 4))),
    then: then('DECLINE', 'MULE_ACTIVITY', true), stop: STOP },
  { text: 'Hold it as card testing and keep checking the rest when the card payment is made online.',
    when: L('event.entry_mode', 'eq', 'ONLINE'), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "Decline it as an account takeover and don't check any further rules if three things: whether the login worked equals true; the customer has failed to log in at least 3 times in the 20 minutes before this event; and the number of different devices among earlier logins by the same customer in the 60 minutes before this one is at least 2.",
    when: all(L('event.success', 'eq', true), L('f.failed_logins_20m', 'gte', 3), L('f.devices_60m', 'gte', 2)), then: then('DECLINE', 'ACCOUNT_TAKEOVER'), stop: STOP },
  { text: 'If it is not the case that all of these: the amount is at least 10; the memo is missing or null, then approve it with no fraud reason and keep checking the rest.',
    when: not(all(L('event.amount', 'gte', 10), MISSING('event.memo'))), then: then('APPROVE', 'NONE'), stop: GO, knownFailure: true },
  { text: 'When either the customer is aged 18-25 or the customer is a student, and the amount is at least 50000 Taka, hold it as mule activity and keep checking the rest.',
    when: all(any(L('event.customer.age_band', 'eq', '18-25'), L('event.customer.segment', 'eq', 'STUDENT')), L('event.amount', 'gte', 50000)), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'Hold it for the analysts as a dormant reactivation when the number of days since the customer was last active before tonight is 365 or more. Once that matches, keep checking the rest.',
    when: L('event.customer.last_active_days', 'gte', 365), then: then('HOLD', 'DORMANT_REACTIVATION'), stop: GO },
  { text: `If any one of these: the amount is more than 500000; both the customer is in the student segment and the amount is more than 100000; either the memo contains any of these, ignoring case: "hundi" or the payee's name contains any of these, ignoring case: "hundi", then decline it as mule activity and keep checking the rest.`,
    when: any(L('event.amount', 'gt', 500000), all(L('event.customer.segment', 'eq', 'STUDENT'), L('event.amount', 'gt', 100000)), any(L('event.memo', 'contains_any', ['hundi']), L('event.counterparty.name', 'contains_any', ['hundi']))),
    then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: "Approve it with no fraud reason when both the customer's average monthly outgoing amount is at least 100000 Taka and the amount as a percentage of the customer's average monthly outgoing amount is no more than 50. Once that matches, don't check any further rules.",
    when: all(L('event.customer.avg_monthly_out', 'gte', 100000), L('txn.amount_pct_of_monthly_avg', 'lte', 50)), then: then('APPROVE', 'NONE'), stop: STOP },
  { text: 'Hold it as a social engineering scam when the customer added this payee as a beneficiary 10 minutes ago or less and the amount is at least 25000. Once that matches, keep checking the rest.',
    when: all(L('counterparty.mins_since_beneficiary_add', 'lte', 10), L('event.amount', 'gte', 25000)), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: "If the bank's analysts have not confirmed this payee as a fraudster, approve it with no fraud reason and keep checking the rest.",
    when: L('counterparty.confirmed_fraud', 'eq', false), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "If the login did not work, hold it as an account takeover and keep checking the rest.",
    when: L('event.success', 'eq', false), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO, knownFailure: true },
]

// ---------------------------------------------------------------------------
describe('independent compiler corpus', () => {
  it('has at least 120 cases', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(120)
  })

  CASES.forEach((testCase, index) => {
    const name = `#${String(index + 1).padStart(3, '0')} ${testCase.text}`
    const runner = testCase.knownFailure && !process.env.CORPUS_STRICT ? it.fails : it
    runner(name, () => {
      const compiled = compileRule({ id: 'R-' + index, priority: index, enabled: true, text: testCase.text })
      const raw = JSON.stringify(compiled.when)
      expect(normalize(compiled.when, true), 'actual: ' + raw).toEqual(normalize(testCase.when, false))
      expect(compiled.then).toEqual(testCase.then)
      expect(compiled.stop).toBe(testCase.stop)
      expect(compiled.id).toBe('R-' + index)
    })
  })
})

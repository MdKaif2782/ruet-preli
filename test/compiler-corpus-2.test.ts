/**
 * Independent compiler corpus, round 2 (adversarial but §1.7-conformant wordings).
 *
 * Every expected AST below was written by hand from the Night Watch Rule Language
 * spec (§1.3–§1.7 and the §2 keyword table), NOT derived from the compiler's output.
 * None of the wordings repeats a case of test/compiler-corpus.test.ts.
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
// AST builders and normalisation (copied from round 1, not imported)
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
const OUT4 = '(transfers, MFS cash-outs, card payments or bill payments)'

// ---------------------------------------------------------------------------
// The corpus
// ---------------------------------------------------------------------------
const CASES: Case[] = [
  // ----- A. Sentence order: Should / When / Whenever / In case / For any / outcome-first
  { knownFailure: true, text: "Should the amount be 50000 Taka or more, decline it as an account takeover and don't check any further rules.",
    when: L('event.amount', 'gte', 50000), then: then('DECLINE', 'ACCOUNT_TAKEOVER'), stop: STOP },
  { knownFailure: true, text: "Should the customer's latest SIM swap have been 30 minutes ago or less, hold it for the analysts as an account takeover and keep checking the rest.",
    when: L('f.mins_since_sim_swap', 'lte', 30), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { knownFailure: true, text: 'Whenever the event is an MFS cash-out and the amount is more than 40000 Taka, hold it as mule activity and keep checking the rest.',
    when: all(L('event.type', 'eq', 'MFS_CASHOUT'), L('event.amount', 'gt', 40000)), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { knownFailure: true, text: 'In case the transfer is sent by BEFTN, approve it with no fraud reason and keep checking the rest.',
    when: L('event.rail', 'eq', 'BEFTN'), then: then('APPROVE', 'NONE'), stop: GO },
  { knownFailure: true, text: `Decline it as card testing in case the card payment is made online and the merchant's country is none of these: "BD". Keep checking the rest.`,
    when: all(L('event.entry_mode', 'eq', 'ONLINE'), L('event.merchant.country', 'not_in', ['BD'])), then: then('DECLINE', 'CARD_TESTING'), stop: GO },
  { knownFailure: true, text: 'Hold it as mule activity whenever the number of earlier MFS cash-outs from the same account in the 10 minutes before this one is 2 or more, and keep checking the rest.',
    when: L('f.cashouts_10m', 'gte', 2), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'Approve it with no fraud reason, and keep checking the rest, when the event is a bill payment and the kind of bill is "GAS".',
    when: all(L('event.type', 'eq', 'BILL_PAY'), L('event.biller_category', 'eq', 'GAS')), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "When the customer is in the business segment, then approve it with no fraud reason and don't check any further rules.",
    when: L('event.customer.segment', 'eq', 'BUSINESS'), then: then('APPROVE', 'NONE'), stop: STOP },
  { knownFailure: true, text: 'For any transfer whose amount is at least 300000 Taka, hold it for the analysts with no fraud reason and keep checking the rest.',
    when: all(L('event.type', 'eq', 'TRANSFER'), L('event.amount', 'gte', 300000)), then: then('HOLD', 'NONE'), stop: GO },
  { text: "Don't check any further rules once this matches. If the payee's account equals \"ACC-1313\", decline it as mule activity and freeze the account.",
    when: L('event.counterparty.account_id', 'eq', 'ACC-1313'), then: then('DECLINE', 'MULE_ACTIVITY', true), stop: STOP },
  { text: "If the customer's average monthly outgoing amount is less than 1000 Taka, hold it as a dormant reactivation. After that, keep checking the rest.",
    when: L('event.customer.avg_monthly_out', 'lt', 1000), then: then('HOLD', 'DORMANT_REACTIVATION'), stop: GO },
  { text: "When the customer's latest password reset was 5 minutes ago or less, decline it as an account takeover. Don't check any further rules after that.",
    when: L('f.mins_since_reset', 'lte', 5), then: then('DECLINE', 'ACCOUNT_TAKEOVER'), stop: STOP },
  { text: 'Hold it for the analysts as a social engineering scam if the customer is aged 60 or more. If this rule matches, keep checking the rest.',
    when: L('event.customer.age_band', 'eq', '60+'), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { knownFailure: true, text: 'Should the memo contain any of these, ignoring case: "prize" or "lottery", hold it as a social engineering scam and keep checking the rest.',
    when: L('event.memo', 'contains_any', ['prize', 'lottery']), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { knownFailure: true, text: `Whenever it's a transfer to a payee they have never paid before and the payee's bank equals "bKash", hold it as mule activity and keep checking the rest.`,
    when: all(L('counterparty.is_new', 'eq', true), L('event.counterparty.bank', 'eq', 'bKash')), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { knownFailure: true, text: "In case the analysts' verdict is legit, approve it with no fraud reason and don't check any further rules.",
    when: L('event.verdict', 'eq', 'LEGIT'), then: then('APPROVE', 'NONE'), stop: STOP },
  { knownFailure: true, text: "Decline it with no fraud reason whenever the account balance just before this event is less than -100, and don't check any further rules.",
    when: L('account.balance', 'lt', -100), then: then('DECLINE', 'NONE'), stop: STOP },
  { knownFailure: true, text: 'Approve it with no fraud reason when the event is a salary credit and who paid the salary is one of "ACME Ltd" or "Beximco". Then keep checking the rest.',
    when: all(L('event.type', 'eq', 'SALARY_CREDIT'), L('event.source', 'in', ['ACME Ltd', 'Beximco'])), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "Hold it as card testing, and don't check any further rules, if the number of earlier card payments on the same card in the 30 minutes before this one is at least 8.",
    when: L('f.card_30m', 'gte', 8), then: then('HOLD', 'CARD_TESTING'), stop: STOP },
  { knownFailure: true, text: 'Approve it with no fraud reason and keep checking the rest in case the customer is aged 36-45 and the customer is in the salaried segment.',
    when: all(L('event.customer.age_band', 'eq', '36-45'), L('event.customer.segment', 'eq', 'SALARIED')), then: then('APPROVE', 'NONE'), stop: GO },
  { knownFailure: true, text: "Whenever the analysts' verdict is fraud, hold it as an account takeover; keep checking the rest.",
    when: L('event.verdict', 'eq', 'FRAUD'), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { knownFailure: true, text: "If the payee has been confirmed as a fraudster by the bank's analysts, freeze the account and decline it as mule activity, and don't check any further rules.",
    when: L('counterparty.confirmed_fraud', 'eq', true), then: then('DECLINE', 'MULE_ACTIVITY', true), stop: STOP },
  { text: "Decline it as a dormant reactivation, and freeze the account, when the number of days since the customer was last active before tonight is at least 730 and the amount is at least 100000. Don't check any further rules.",
    when: all(L('event.customer.last_active_days', 'gte', 730), L('event.amount', 'gte', 100000)), then: then('DECLINE', 'DORMANT_REACTIVATION', true), stop: STOP },
  { knownFailure: true, text: "Don't check any further rules if the amount is at least 2000000 Taka and the transfer is sent by RTGS; in that case hold it for the analysts with no fraud reason.",
    when: all(L('event.amount', 'gte', 2000000), L('event.rail', 'eq', 'RTGS')), then: then('HOLD', 'NONE'), stop: STOP },
  { knownFailure: true, text: 'Should it be a card payment whose merchant category equals "JEWELRY", hold it as card testing and keep checking the rest.',
    when: all(L('event.type', 'eq', 'CARD_TXN'), L('event.merchant.category', 'eq', 'JEWELRY')), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'When it is a password reset and how the password was reset equals "SMS_OTP", hold it as an account takeover. Keep checking the rest.',
    when: all(L('event.type', 'eq', 'PASSWORD_RESET'), L('event.method', 'eq', 'SMS_OTP')), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },

  // ----- B. Feature synonyms: how many / count / tally / total value / highest / biggest / distinct ...
  { text: `If how many outgoing payments ${OUT4} this account made in the 15 minutes before this one is at least 4, hold it as mule activity and keep checking the rest.`,
    when: L('f.out_count_15m', 'gte', 4), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the count of outgoing payments ${OUT4} from this account during the 25 minutes leading up to this one is more than 6, hold it as mule activity and keep checking the rest.`,
    when: L('f.out_count_25m', 'gt', 6), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the tally of outgoing payments ${OUT4} from the same account over the preceding 30 minutes is at least 10, decline it as mule activity and keep checking the rest.`,
    when: L('f.out_count_30m', 'gte', 10), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the total value of earlier outgoing payments ${OUT4} from this account in the 60 minutes before this event is at least 250000 Taka, hold it as mule activity and keep checking the rest.`,
    when: L('f.out_sum_60m', 'gte', 250000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the total value of outgoing payments ${OUT4} from the same account in the 30 minutes before this event, this one included, is at least 120000, decline it as mule activity and keep checking the rest.`,
    when: L('f.out_sum_30m_inc', 'gte', 120000), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the total value of outgoing payments ${OUT4} from the same account in the 30 minutes before this event, not counting this one, is at least 120000, hold it as mule activity and keep checking the rest.`,
    when: L('f.out_sum_30m', 'gte', 120000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the highest single transfer amount from the same account in the 60 minutes before this one is more than 75000, hold it as mule activity and keep checking the rest.',
    when: L('f.tr_max_60m', 'gt', 75000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the biggest earlier MFS cash-out from this account in the 45 minutes before this one is at least 25000 Taka, hold it as mule activity and keep checking the rest.',
    when: L('f.cash_max_45m', 'gte', 25000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the highest single card payment on the same card in the 120 minutes before this event, counting the current payment, is at least 80000, hold it as card testing and keep checking the rest.',
    when: L('f.card_max_120m', 'gte', 80000), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If the biggest card payment on the same card in the 30 minutes before this one, not counting this payment, is at least 30000, hold it as card testing and keep checking the rest.',
    when: L('f.card_max_30m', 'gte', 30000), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "If how many distinct MFS agents paid out the MFS cash-outs from the same account in the 90 minutes before this event, including the present cash-out, is 4 or more, decline it as mule activity, freeze the account and don't check any further rules.",
    when: L('f.agents_90m', 'gte', 4), then: then('DECLINE', 'MULE_ACTIVITY', true), stop: STOP },
  { knownFailure: true, text: 'If the customer logged in from at least 3 separate devices in the 60 minutes before this event, hold it as an account takeover and keep checking the rest.',
    when: L('f.devices_60m', 'gte', 3), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the number of unique customers among earlier logins or transfers on this device in the 60 minutes before this event is at least 4, hold it as an account takeover and keep checking the rest.',
    when: L('f.dev_people_60m', 'gte', 4), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the count of distinct sending accounts among the transfers to this payee account in the 30 minutes before this event, counting the current transfer, is 5 or more, decline it as mule activity and keep checking the rest.',
    when: L('f.cp_senders_30m', 'gte', 5), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the count of separate sending accounts among earlier transfers to the same payee account in the 60 minutes before this event, the current transfer not counted, is more than 7, hold it as mule activity and keep checking the rest.',
    when: L('f.payers_60m', 'gt', 7), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If how many unique sending accounts sent transfers to the same payee account in the 60 minutes before this event, this transfer included, is at least 8, decline it as mule activity and keep checking the rest.',
    when: L('f.senders_to_cp_60m', 'gte', 8), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the number of distinct sending accounts among the transfers to the same payee account in the 15 minutes before this event, including the present transfer, is at least 2, hold it as mule activity and keep checking the rest.',
    when: L('f.senders_15m', 'gte', 2), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the tally of failed logins by the same customer in the 45 minutes before this event is at least 3, hold it as an account takeover and keep checking the rest.',
    when: L('f.failed_logins_45m', 'gte', 3), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the customer has failed to log in more than 2 times during the 25 minutes leading up to this event, hold it as an account takeover and keep checking the rest.',
    when: L('f.failed_25m', 'gt', 2), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If how many times the customer has failed to log in over the preceding 60 minutes is 10 or more, decline it as an account takeover and keep checking the rest.',
    when: L('f.failed_logins_60m', 'gte', 10), then: then('DECLINE', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the count of earlier failed logins on this device in the 30 minutes before this event is at least 4, hold it as an account takeover and keep checking the rest.',
    when: L('f.dev_fail_30m', 'gte', 4), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the count of earlier card payments on the same card during the 15 minutes leading up to this one is more than 5, hold it as card testing and keep checking the rest.',
    when: L('f.card_txn_15m', 'gt', 5), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "If how many card payments were made on this card in the 5 minutes before this one is at least 2, decline it as card testing and don't check any further rules.",
    when: L('f.card_cnt_5m', 'gte', 2), then: then('DECLINE', 'CARD_TESTING'), stop: STOP },
  { text: 'If the tally of earlier card payments with the same card over the preceding 10 minutes is at least 7, decline it as card testing and keep checking the rest.',
    when: L('f.card_count_10m', 'gte', 7), then: then('DECLINE', 'CARD_TESTING'), stop: GO },
  { text: 'If how many card payments of 100 Taka or less were made on the same card in the 10 minutes before this one is at least 4, decline it as card testing and keep checking the rest.',
    when: L('f.small_card_10m', 'gte', 4), then: then('DECLINE', 'CARD_TESTING'), stop: GO },
  { text: 'If the count of earlier bill payments from this account in the 20 minutes before this one is more than 3, hold it as card testing and keep checking the rest.',
    when: L('f.bills_20m', 'gt', 3), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If how many MFS cash-outs the same customer made in the 60 minutes before this event is at least 5, hold it as mule activity and keep checking the rest.',
    when: L('f.cash_count_60m', 'gte', 5), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the total value of earlier transfers or logins by the same customer in the 60 minutes before this event is at least 500000, hold it as an account takeover and keep checking the rest.',
    when: L('f.cust_amt_60m', 'gte', 500000), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { knownFailure: true, text: 'If the count of earlier transfers or MFS cash-outs from this device with an amount of 10000 Taka or more, in the 60 minutes before this event, is at least 3, hold it as mule activity and keep checking the rest.',
    when: L('f.dev_big_60m', 'gte', 3), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the total value of earlier transfers from the same account to payees the customer had never paid before, over the preceding 90 minutes, is more than 200000, hold it as a social engineering scam and keep checking the rest.',
    when: L('f.out_new_sum_90m', 'gt', 200000), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: `If the count of the account's own outgoing payments ${OUT4} in the 60 minutes before this one is at least 12, hold it as mule activity and keep checking the rest.`,
    when: L('f.out_cnt_60m', 'gte', 12), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the total value of the account's own earlier outgoing payments ${OUT4} in the 15 minutes before this one is more than 40000, hold it as mule activity and keep checking the rest.`,
    when: L('f.out_sum_15m', 'gt', 40000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the total value of earlier outgoing payments ${OUT4} from this account in the 90 minutes before this one is at least 400000, decline it as mule activity and keep checking the rest.`,
    when: L('f.out_sum_90m', 'gte', 400000), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: `If this account made 3 or more outgoing payments ${OUT4} during the 10 minutes leading up to this one, hold it as card testing and keep checking the rest.`,
    when: L('f.out_count_10m', 'gte', 3), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: `If the count of outgoing payments ${OUT4} from the same account in the 20 minutes before this event is no more than 1, approve it with no fraud reason and keep checking the rest.`,
    when: L('f.out_count_20m', 'lte', 1), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "If the customer's most recent device change was 10 minutes ago or less, hold it as an account takeover and keep checking the rest.",
    when: L('f.mins_since_device_change', 'lte', 10), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the customer's most recent failed login was 3 minutes ago or less, hold it as an account takeover and keep checking the rest.",
    when: L('f.mins_since_fail', 'lte', 3), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the customer's most recent successful login was at least 1440 minutes ago, hold it as a dormant reactivation and keep checking the rest.",
    when: L('f.mins_since_login', 'gte', 1440), then: then('HOLD', 'DORMANT_REACTIVATION'), stop: GO },
  { text: "If the account's most recent earlier outgoing payment (a transfer, MFS cash-out, card payment or bill payment) was less than 2 minutes ago, hold it as card testing and keep checking the rest.",
    when: L('f.mins_since_out', 'lt', 2), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { knownFailure: true, text: `If the customer's most recent password reset was 20 minutes ago or less and the method of the customer's most recent earlier password reset equals "CALL_CENTER", hold it as an account takeover and keep checking the rest.`,
    when: all(L('f.mins_since_reset', 'lte', 20), L('f.last_reset_method', 'eq', 'CALL_CENTER')), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the memo on the latest earlier transfer from this account contains any of these, ignoring case: "rent" or "fees", hold it as a social engineering scam and keep checking the rest.',
    when: L('f.last_memo', 'contains_any', ['rent', 'fees']), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If the memo on the latest earlier transfer or MFS cash-out from the same account equals "বাড়ি ভাড়া", hold it as mule activity and keep checking the rest.',
    when: L('f.last_out_memo', 'eq', 'বাড়ি ভাড়া'), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { knownFailure: true, text: `If the new device from the customer's most recent earlier device change equals "DEV-77", hold it as an account takeover and keep checking the rest.`,
    when: L('f.new_device', 'eq', 'DEV-77'), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: 'If the minutes since this customer last added this payee as a beneficiary are less than 5, hold it as a social engineering scam and keep checking the rest.',
    when: L('counterparty.mins_since_beneficiary_add', 'lt', 5), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If the customer first paid this payee 2 days ago or less, counted on a calendar in Dhaka, hold it as a social engineering scam and keep checking the rest.',
    when: L('counterparty.first_seen_days', 'lte', 2), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If the count of distinct MFS agents among this account\'s MFS cash-outs in the 90 minutes before this event, the current cash-out included, is at least 2, hold it as mule activity and keep checking the rest.',
    when: L('f.agents_90m', 'gte', 2), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the total value of outgoing payments ${OUT4} from this account in the 30 minutes before this event, counting the current one, is at least 1, hold it with no fraud reason and keep checking the rest.`,
    when: L('f.out_sum_30m_inc', 'gte', 1), then: then('HOLD', 'NONE'), stop: GO },

  // ----- C. Undefined windows / undefined measures (read as missing) ------------
  { text: 'If the count of earlier bill payments from this account in the 30 minutes before this one is at least 2, hold it as card testing and keep checking the rest.',
    when: U('gte', 2), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If the highest single transfer amount from the same account in the 30 minutes before this one is at least 10000, hold it as mule activity and keep checking the rest.',
    when: U('gte', 10000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If how many distinct MFS agents paid out the MFS cash-outs from the same account in the 60 minutes before this event, including the present cash-out, is at least 3, hold it as mule activity and keep checking the rest.',
    when: U('gte', 3), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: "If the customer's latest card payment was 5 minutes ago or less, hold it as card testing and keep checking the rest.",
    when: U('lte', 5), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If the number of distinct sending accounts among earlier transfers to the same payee account in the 30 minutes before this event, not counting this transfer, is at least 3, hold it as mule activity and keep checking the rest.',
    when: U('gte', 3), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { knownFailure: true, text: `If the total value of outgoing payments ${OUT4} from the same account in the 60 minutes before this event, this one included, is at least 90000, hold it as mule activity and keep checking the rest.`,
    when: U('gte', 90000), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the tally of failed logins by the same customer in the 15 minutes before this event is at least 2, hold it as an account takeover and keep checking the rest.',
    when: U('gte', 2), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },

  // ----- D. Booleans in natural polarity and typed boolean literals -----------
  { text: 'If the login failed, hold it as an account takeover and keep checking the rest.',
    when: L('event.success', 'eq', false), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the login succeeded and the customer's most recent failed login was 2 minutes ago or less, hold it as an account takeover and keep checking the rest.",
    when: all(L('event.success', 'eq', true), L('f.mins_since_fail', 'lte', 2)), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the event was made outside the customer's usual city or district, hold it as an account takeover and keep checking the rest.",
    when: L('txn.geo_is_home', 'eq', false), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If it's a transfer to someone the customer has never paid before, hold it as a social engineering scam and keep checking the rest.",
    when: L('counterparty.is_new', 'eq', true), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If whether the login worked is true, approve it with no fraud reason and keep checking the rest.',
    when: L('event.success', 'eq', true), then: then('APPROVE', 'NONE'), stop: GO },
  { text: `If whether the event was made exactly in the customer's usual city or district equals the string "false", hold it with no fraud reason and keep checking the rest.`,
    when: L('txn.geo_is_home', 'eq', 'false'), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If whether the payee is new equals the string "true", decline it as mule activity and keep checking the rest.',
    when: L('counterparty.is_new', 'eq', 'true'), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the amount equals true, hold it with no fraud reason and keep checking the rest.',
    when: L('event.amount', 'eq', true), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If whether the analysts have confirmed this payee as a fraudster is missing or null, hold it with no fraud reason and keep checking the rest.',
    when: MISSING('counterparty.confirmed_fraud'), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If it is not the case that the login worked, hold it as an account takeover and keep checking the rest.',
    when: not(L('event.success', 'eq', true)), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If it's a transfer to a payee this customer has paid before and the customer first paid this payee at least 30 days ago, approve it with no fraud reason and keep checking the rest.",
    when: all(L('counterparty.is_new', 'eq', false), L('counterparty.first_seen_days', 'gte', 30)), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "If whether the login worked equals the number 0, hold it as an account takeover and keep checking the rest.",
    when: L('event.success', 'eq', 0), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },

  // ----- E. Lists: "or" vs "and", list endings followed by "and" ---------------
  { text: 'If the transfer rail is one of NPSB or RTGS, hold it with no fraud reason and keep checking the rest.',
    when: L('event.rail', 'in', ['NPSB', 'RTGS']), then: then('HOLD', 'NONE'), stop: GO },
  { text: "If the customer's segment is one of student, salaried or general, approve it with no fraud reason and keep checking the rest.",
    when: L('event.customer.segment', 'in', ['STUDENT', 'SALARIED', 'GENERAL']), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the merchant category is none of "GROCERY", "PHARMACY" or "FUEL", hold it as card testing and keep checking the rest.',
    when: L('event.merchant.category', 'not_in', ['GROCERY', 'PHARMACY', 'FUEL']), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: 'If the hour a clock in Dhaka showed when the event happened is one of 1, 2, 3 or 4, hold it as an account takeover and keep checking the rest.',
    when: L('txn.hour', 'in', [1, 2, 3, 4]), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: "If the customer's age band is none of these: 60+, approve it with no fraud reason and keep checking the rest.",
    when: L('event.customer.age_band', 'not_in', ['60+']), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the event type is one of card payment or bill payment, hold it as card testing and keep checking the rest.',
    when: L('event.type', 'in', ['CARD_TXN', 'BILL_PAY']), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "If the analysts' verdict is one of fraud and legit, approve it with no fraud reason and keep checking the rest.",
    when: L('event.verdict', 'in', ['FRAUD', 'LEGIT']), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the amount is one of -1, 0 and 4294967296, decline it with no fraud reason and keep checking the rest.',
    when: L('event.amount', 'in', [-1, 0, 4294967296]), then: then('DECLINE', 'NONE'), stop: GO },
  { text: 'If where the remittance came from is none of these: "US", "GB" or "AE", and the amount is at least 500000, hold it as mule activity and keep checking the rest.',
    when: all(L('event.source_country', 'not_in', ['US', 'GB', 'AE']), L('event.amount', 'gte', 500000)), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the device used is one of "DEV-1", "DEV-2" and "DEV-3" and the login failed, hold it as an account takeover and keep checking the rest.',
    when: all(L('event.device_id', 'in', ['DEV-1', 'DEV-2', 'DEV-3']), L('event.success', 'eq', false)), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: `If the payee's name is one of "Rahim and Sons", "Karim or Brothers" and "If Only Ltd", hold it as mule activity and keep checking the rest.`,
    when: L('event.counterparty.name', 'in', ['Rahim and Sons', 'Karim or Brothers', 'If Only Ltd']), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If either the amount is at least 999999 or all of an empty list of conditions are met, which is always true, hold it with no fraud reason and keep checking the rest.',
    when: any(L('event.amount', 'gte', 999999), all()), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If the memo is one of "", " " and "ok", hold it as mule activity and keep checking the rest.',
    when: L('event.memo', 'in', ['', ' ', 'ok']), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the customer\'s usual city or district is one of "Dhaka" and the place where this event was made is none of these: "Dhaka", hold it as an account takeover and keep checking the rest.',
    when: all(L('event.customer.home_geo', 'in', ['Dhaka']), L('event.geo', 'not_in', ['Dhaka'])), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },

  // ----- F. Typed literals, negative and very large numbers --------------------
  { text: "If the amount is at least 4294967296 Taka, decline it as mule activity, freeze the account and don't check any further rules.",
    when: L('event.amount', 'gte', 4294967296), then: then('DECLINE', 'MULE_ACTIVITY', true), stop: STOP },
  { text: 'If the account balance just before this event is no more than -4294967296, decline it with no fraud reason and keep checking the rest.',
    when: L('account.balance', 'lte', -4294967296), then: then('DECLINE', 'NONE'), stop: GO },
  { text: 'If the amount is more than 9007199254740991, decline it as mule activity and keep checking the rest.',
    when: L('event.amount', 'gt', 9007199254740991), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the hour a clock in Dhaka showed when the event happened equals -1, hold it with no fraud reason and keep checking the rest.',
    when: L('txn.hour', 'eq', -1), then: then('HOLD', 'NONE'), stop: GO },
  { text: "If the amount as a percentage of the customer's average monthly outgoing amount is more than 1000, hold it as a dormant reactivation and keep checking the rest.",
    when: L('txn.amount_pct_of_monthly_avg', 'gt', 1000), then: then('HOLD', 'DORMANT_REACTIVATION'), stop: GO },
  { text: 'If the seq of the earlier event the verdict is about is at least 0, approve it with no fraud reason and keep checking the rest.',
    when: L('event.ref_seq', 'gte', 0), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "If the payee's bank equals the number 0, hold it with no fraud reason and keep checking the rest.",
    when: L('event.counterparty.bank', 'eq', 0), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If the memo equals null, hold it with no fraud reason and keep checking the rest.',
    when: L('event.memo', 'eq', null), then: then('HOLD', 'NONE'), stop: GO },
  { text: "If the customer's ID is something other than the number 42, approve it with no fraud reason and keep checking the rest.",
    when: L('event.customer.id', 'neq', 42), then: then('APPROVE', 'NONE'), stop: GO },
  { text: `If the number of days since the customer's account was opened equals the string "0", hold it as mule activity and keep checking the rest.`,
    when: L('event.customer.account_age_days', 'eq', '0'), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the transfer rail is not equal to NPSB, hold it with no fraud reason and keep checking the rest.',
    when: L('event.rail', 'neq', 'NPSB'), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If the amount is one of 500, the string "500" and true, hold it as card testing and keep checking the rest.',
    when: L('event.amount', 'in', [500, '500', true]), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: "If the number of days since the customer was last active before tonight is more than -1, approve it with no fraud reason and keep checking the rest.",
    when: L('event.customer.last_active_days', 'gt', -1), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the account balance just before this event is at least -50 and the account balance just before this event is less than 0, hold it with no fraud reason and keep checking the rest.',
    when: all(L('account.balance', 'gte', -50), L('account.balance', 'lt', 0)), then: then('HOLD', 'NONE'), stop: GO },

  // ----- G. Quoted traps: outcome / stop / grouping words inside strings -------
  { text: 'If the memo equals "hold it as mule activity", approve it with no fraud reason and keep checking the rest.',
    when: L('event.memo', 'eq', 'hold it as mule activity'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: `If the memo contains any of these, ignoring case: "approve it" and "and don't check any further rules", decline it as a social engineering scam and keep checking the rest.`,
    when: L('event.memo', 'contains_any', ['approve it', "and don't check any further rules"]), then: then('DECLINE', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: `Hold it with no fraud reason and keep checking the rest if the payee's name equals "Freeze The Account Ltd".`,
    when: L('event.counterparty.name', 'eq', 'Freeze The Account Ltd'), then: then('HOLD', 'NONE'), stop: GO },
  { text: 'If the memo equals "if the amount is at least 5000 then decline it", hold it as a social engineering scam and keep checking the rest.',
    when: L('event.memo', 'eq', 'if the amount is at least 5000 then decline it'), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: 'If the memo contains any of these, ignoring case: "either", "both" and "it is not the case that", approve it with no fraud reason and keep checking the rest.',
    when: L('event.memo', 'contains_any', ['either', 'both', 'it is not the case that']), then: then('APPROVE', 'NONE'), stop: GO },
  { text: `If the saved payee's name equals "Account Takeover Traders", hold it as mule activity and keep checking the rest.`,
    when: L('event.beneficiary.name', 'eq', 'Account Takeover Traders'), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: 'If the memo contains any of these, ignoring case: "card testing", "mule activity" or "with no fraud reason", hold it as a dormant reactivation and keep checking the rest.',
    when: L('event.memo', 'contains_any', ['card testing', 'mule activity', 'with no fraud reason']), then: then('HOLD', 'DORMANT_REACTIVATION'), stop: GO },
  { text: `If the memo contains any of these, ignoring case: "টাকা দিন, এখনই!" and "OTP: ১২৩৪", hold it as a social engineering scam and don't check any further rules.`,
    when: L('event.memo', 'contains_any', ['টাকা দিন, এখনই!', 'OTP: ১২৩৪']), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: STOP },
  { text: `If the payee's name equals "রহিম & Co. (bKash)", hold it as mule activity and keep checking the rest.`,
    when: L('event.counterparty.name', 'eq', 'রহিম & Co. (bKash)'), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the merchant's ID equals "M-1, M-2 and M-3", hold it as card testing and keep checking the rest.`,
    when: L('event.merchant.id', 'eq', 'M-1, M-2 and M-3'), then: then('HOLD', 'CARD_TESTING'), stop: GO },
  { text: `If the memo equals "keep checking the rest", decline it as mule activity and don't check any further rules.`,
    when: L('event.memo', 'eq', 'keep checking the rest'), then: then('DECLINE', 'MULE_ACTIVITY'), stop: STOP },
  { text: `Decline it as an account takeover and don't check any further rules when the device used equals "decline it; keep checking the rest".`,
    when: L('event.device_id', 'eq', 'decline it; keep checking the rest'), then: then('DECLINE', 'ACCOUNT_TAKEOVER'), stop: STOP },
  { text: 'If the memo equals "Approve it with no fraud reason.", hold it as a social engineering scam. Once that matches, keep checking the rest.',
    when: L('event.memo', 'eq', 'Approve it with no fraud reason.'), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: `When the memo contains any of these, ignoring case: "Send now. Don't check any further rules!", approve it with no fraud reason. Keep checking the rest.`,
    when: L('event.memo', 'contains_any', ["Send now. Don't check any further rules!"]), then: then('APPROVE', 'NONE'), stop: GO },
  { text: `If the payee's bank equals "Unless Bank", hold it with no fraud reason and keep checking the rest.`,
    when: L('event.counterparty.bank', 'eq', 'Unless Bank'), then: then('HOLD', 'NONE'), stop: GO },
  { text: `If the memo equals "don't tell anyone", hold it as a social engineering scam and keep checking the rest.`,
    when: L('event.memo', 'eq', "don't tell anyone"), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: `If the memo equals "freeze the account and decline it as an account takeover", hold it with no fraud reason and keep checking the rest.`,
    when: L('event.memo', 'eq', 'freeze the account and decline it as an account takeover'), then: then('HOLD', 'NONE'), stop: GO },
  { text: `If the memo contains any of these, ignoring case: "the amount is at least 100", "is missing or null" and "one of", hold it as mule activity and keep checking the rest.`,
    when: L('event.memo', 'contains_any', ['the amount is at least 100', 'is missing or null', 'one of']), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If both the memo equals "either this or that" and the amount is at least 2500, hold it as mule activity and keep checking the rest.`,
    when: all(L('event.memo', 'eq', 'either this or that'), L('event.amount', 'gte', 2500)), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If the kind of bill equals "Hold it for the analysts", approve it as card testing and keep checking the rest.`,
    when: L('event.biller_category', 'eq', 'Hold it for the analysts'), then: then('APPROVE', 'CARD_TESTING'), stop: GO },
  { text: `If the memo contains any of these, ignoring case: "বিকাশ এজেন্ট; ক্যাশ আউট" or "Nagad-এ পাঠান", hold it as mule activity and keep checking the rest.`,
    when: L('event.memo', 'contains_any', ['বিকাশ এজেন্ট; ক্যাশ আউট', 'Nagad-এ পাঠান']), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },

  // ----- H. Deep nesting (4–5 levels) ----------------------------------------------
  { text: `If both the amount is at least 5000 and either the transfer is sent by RTGS or both the customer is aged 60 or more and it is not the case that either the memo is missing or null or the payee's bank equals "Sonali Bank", hold it as a social engineering scam and keep checking the rest.`,
    when: all(L('event.amount', 'gte', 5000), any(L('event.rail', 'eq', 'RTGS'), all(L('event.customer.age_band', 'eq', '60+'), not(any(MISSING('event.memo'), L('event.counterparty.bank', 'eq', 'Sonali Bank')))))),
    then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: `Decline it as mule activity, freeze the account and don't check any further rules when all of these: the event is an MFS cash-out; the amount is at least 20000 Taka; either the number of earlier MFS cash-outs from the same account in the 10 minutes before this one is at least 2 or both the customer is a student and it is not the case that both the customer's age band is 46-59 and the place where this event was made equals "Dhaka".`,
    when: all(L('event.type', 'eq', 'MFS_CASHOUT'), L('event.amount', 'gte', 20000), any(L('f.cashouts_10m', 'gte', 2), all(L('event.customer.segment', 'eq', 'STUDENT'), not(all(L('event.customer.age_band', 'eq', '46-59'), L('event.geo', 'eq', 'Dhaka')))))),
    then: then('DECLINE', 'MULE_ACTIVITY', true), stop: STOP },
  { knownFailure: true, text: "Hold it for the analysts as an account takeover when three things come together: the event is a login; the login worked; and any one of these: the customer's most recent SIM swap was 60 minutes ago or less; the customer's most recent password reset was 60 minutes ago or less; the customer's most recent device change was 60 minutes ago or less. Keep checking the rest.",
    when: all(L('event.type', 'eq', 'LOGIN'), L('event.success', 'eq', true), any(L('f.mins_since_sim_swap', 'lte', 60), L('f.mins_since_reset', 'lte', 60), L('f.mins_since_device_change', 'lte', 60))),
    then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: `If it is not the case that all of these: the customer is in the salaried segment; the amount is no more than 20000; and either the transfer rail is internal or the payee's bank equals "Pubali Bank", hold it with no fraud reason and keep checking the rest.`,
    when: not(all(L('event.customer.segment', 'eq', 'SALARIED'), L('event.amount', 'lte', 20000), any(L('event.rail', 'eq', 'INTERNAL'), L('event.counterparty.bank', 'eq', 'Pubali Bank')))),
    then: then('HOLD', 'NONE'), stop: GO },
  { text: `Decline it as card testing and don't check any further rules if any one of these: both the card payment is made online and the amount is less than 20; both the number of earlier card payments on the same card in the 5 minutes before this one is at least 4 and the merchant's country is something other than "BD"; or either the merchant category equals "GIFT_CARDS" or the merchant category equals "CRYPTO".`,
    when: any(all(L('event.entry_mode', 'eq', 'ONLINE'), L('event.amount', 'lt', 20)), all(L('f.card_cnt_5m', 'gte', 4), L('event.merchant.country', 'neq', 'BD')), any(L('event.merchant.category', 'eq', 'GIFT_CARDS'), L('event.merchant.category', 'eq', 'CRYPTO'))),
    then: then('DECLINE', 'CARD_TESTING'), stop: STOP },
  { text: "When either both the event is a transfer and the amount is at least 100000, or both the event is an MFS cash-out and the amount is at least 50000, hold it as mule activity. Don't check any further rules once that matches.",
    when: any(all(L('event.type', 'eq', 'TRANSFER'), L('event.amount', 'gte', 100000)), all(L('event.type', 'eq', 'MFS_CASHOUT'), L('event.amount', 'gte', 50000))),
    then: then('HOLD', 'MULE_ACTIVITY'), stop: STOP },
  { text: 'If it is not the case that either the amount is less than 100 or it is not the case that both the transfer is sent by NPSB and the customer is in the general segment, approve it with no fraud reason and keep checking the rest.',
    when: not(any(L('event.amount', 'lt', 100), not(all(L('event.rail', 'eq', 'NPSB'), L('event.customer.segment', 'eq', 'GENERAL'))))),
    then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If all of these: either the customer is aged 18-25 or the customer is aged 26-35; either the event is an MFS cash-out or the event is a transfer; and the amount is at least 30000 Taka, hold it as mule activity and keep checking the rest.',
    when: all(any(L('event.customer.age_band', 'eq', '18-25'), L('event.customer.age_band', 'eq', '26-35')), any(L('event.type', 'eq', 'MFS_CASHOUT'), L('event.type', 'eq', 'TRANSFER')), L('event.amount', 'gte', 30000)),
    then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { knownFailure: true, text: "Should all of these hold: the customer's most recent SIM swap was 120 minutes ago or less; it's a transfer to a payee they have never paid before; it is not the case that the transfer rail is internal, decline it as an account takeover, freeze the account and don't check any further rules.",
    when: all(L('f.mins_since_sim_swap', 'lte', 120), L('counterparty.is_new', 'eq', true), not(L('event.rail', 'eq', 'INTERNAL'))),
    then: then('DECLINE', 'ACCOUNT_TAKEOVER', true), stop: STOP },
  { text: `If either the total value of earlier outgoing payments ${OUT4} from this account in the 15 minutes before this one is at least 60000 or both how many outgoing payments ${OUT4} this account made in the 10 minutes before this one is at least 3 and the amount is at least 10000, hold it as mule activity and keep checking the rest.`,
    when: any(L('f.out_sum_15m', 'gte', 60000), all(L('f.out_count_10m', 'gte', 3), L('event.amount', 'gte', 10000))),
    then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If three things are all true: the payee's bank equals "Dutch-Bangla Bank"; the payee's name contains any of these, ignoring case: "traders" or "enterprise"; and the amount is more than 45000, hold it as mule activity and keep checking the rest.`,
    when: all(L('event.counterparty.bank', 'eq', 'Dutch-Bangla Bank'), L('event.counterparty.name', 'contains_any', ['traders', 'enterprise']), L('event.amount', 'gt', 45000)),
    then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { text: `If any one of these is true: the memo contains any of these, ignoring case: "loan" and "interest"; the payee's name contains any of these, ignoring case: "finance"; or the customer is in the student segment, hold it as a social engineering scam and keep checking the rest.`,
    when: any(L('event.memo', 'contains_any', ['loan', 'interest']), L('event.counterparty.name', 'contains_any', ['finance']), L('event.customer.segment', 'eq', 'STUDENT')),
    then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: "If both the event is a transfer and either the payee has been confirmed as a fraudster by the bank's analysts or both the amount is at least 10000 and either the number of distinct sending accounts among the transfers to the same payee account in the 15 minutes before this event, including the present transfer, is at least 3 or it is not the case that the payee's bank is missing or null, decline it as mule activity and don't check any further rules.",
    when: all(L('event.type', 'eq', 'TRANSFER'), any(L('counterparty.confirmed_fraud', 'eq', true), all(L('event.amount', 'gte', 10000), any(L('f.senders_15m', 'gte', 3), not(MISSING('event.counterparty.bank')))))),
    then: then('DECLINE', 'MULE_ACTIVITY'), stop: STOP },
  { knownFailure: true, text: 'Whenever both the hour a clock in Dhaka showed when the event happened is 2 or less and it is not the case that the event type is one of salary credit, incoming remittance or analyst verdict, hold it as an account takeover and keep checking the rest.',
    when: all(L('txn.hour', 'lte', 2), not(L('event.type', 'in', ['SALARY_CREDIT', 'REMITTANCE_IN', 'ANALYST_VERDICT']))),
    then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { knownFailure: true, text: `In case it is not the case that any one of these: the memo equals "rent"; the memo equals "school fees"; the memo is missing or null, hold it as a social engineering scam and keep checking the rest.`,
    when: not(any(L('event.memo', 'eq', 'rent'), L('event.memo', 'eq', 'school fees'), MISSING('event.memo'))),
    then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: GO },
  { text: `Hold it as an account takeover when both the event is a login and either the login failed or both the device used equals "DEV-X" and either the customer's most recent device change was 15 minutes ago or less or it is not the case that the place where this event was made equals "Dhaka". Keep checking the rest.`,
    when: all(L('event.type', 'eq', 'LOGIN'), any(L('event.success', 'eq', false), all(L('event.device_id', 'eq', 'DEV-X'), any(L('f.mins_since_device_change', 'lte', 15), not(L('event.geo', 'eq', 'Dhaka')))))),
    then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: GO },
  { text: `If all of these: the event is a card payment; the card used equals "CARD-and-or-if"; either the card payment is made online or the merchant's country is none of these: "BD" or "IN", decline it as card testing and keep checking the rest.`,
    when: all(L('event.type', 'eq', 'CARD_TXN'), L('event.card_id', 'eq', 'CARD-and-or-if'), any(L('event.entry_mode', 'eq', 'ONLINE'), L('event.merchant.country', 'not_in', ['BD', 'IN']))),
    then: then('DECLINE', 'CARD_TESTING'), stop: GO },
  { text: 'If it is not the case that it is not the case that the amount is at least 100, hold it with no fraud reason and keep checking the rest.',
    when: L('event.amount', 'gte', 100), then: then('HOLD', 'NONE'), stop: GO },

  // ----- I. Misc phrasing: implicit amount, stop/continue placement -------------
  { knownFailure: true, text: "If it's an MFS cash-out of at least 15000 Taka, hold it as mule activity and keep checking the rest.",
    when: all(L('event.type', 'eq', 'MFS_CASHOUT'), L('event.amount', 'gte', 15000)), then: then('HOLD', 'MULE_ACTIVITY'), stop: GO },
  { knownFailure: true, text: 'In case the customer belongs to the general segment and the amount is less than 10, approve it with no fraud reason and keep checking the rest.',
    when: all(L('event.customer.segment', 'eq', 'GENERAL'), L('event.amount', 'lt', 10)), then: then('APPROVE', 'NONE'), stop: GO },
  { text: "If the merchant's country equals \"BD\", approve it with no fraud reason; don't check any further rules.",
    when: L('event.merchant.country', 'eq', 'BD'), then: then('APPROVE', 'NONE'), stop: STOP },
  { knownFailure: true, text: 'Whenever the payee\'s account is something other than "ACC-1", hold it with no fraud reason and keep checking the rest.',
    when: L('event.counterparty.account_id', 'neq', 'ACC-1'), then: then('HOLD', 'NONE'), stop: GO },
  { knownFailure: true, text: "Should the customer's usual city or district be missing or null, hold it with no fraud reason and keep checking the rest.",
    when: MISSING('event.customer.home_geo'), then: then('HOLD', 'NONE'), stop: GO },
  { text: "When the saved payee's bank is one of \"bKash\" or \"Nagad\" and the event is a beneficiary add, hold it as mule activity and don't check any further rules.",
    when: all(L('event.beneficiary.bank', 'in', ['bKash', 'Nagad']), L('event.type', 'eq', 'BENEFICIARY_ADD')), then: then('HOLD', 'MULE_ACTIVITY'), stop: STOP },
  { text: 'If the account saved as a payee is missing or null, approve it with no fraud reason and keep checking the rest.',
    when: MISSING('event.beneficiary.account_id'), then: then('APPROVE', 'NONE'), stop: GO },
  { text: 'If the MFS agent who paid the cash out is one of "AG-1" or "AG-2" and the amount is at least 20000, decline it as mule activity and keep checking the rest.',
    when: all(L('event.agent_id', 'in', ['AG-1', 'AG-2']), L('event.amount', 'gte', 20000)), then: then('DECLINE', 'MULE_ACTIVITY'), stop: GO },
  { text: "Approve it with no fraud reason when the customer's average monthly outgoing amount is 0 or less. Keep checking the rest.",
    when: L('event.customer.avg_monthly_out', 'lte', 0), then: then('APPROVE', 'NONE'), stop: GO },
  { knownFailure: true, text: 'Decline it as card testing whenever the card payment is made at a point of sale and the merchant category equals "ATM". Don\'t check any further rules.',
    when: all(L('event.entry_mode', 'eq', 'POS'), L('event.merchant.category', 'eq', 'ATM')), then: then('DECLINE', 'CARD_TESTING'), stop: STOP },
]

// ---------------------------------------------------------------------------
describe('independent compiler corpus, round 2', () => {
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

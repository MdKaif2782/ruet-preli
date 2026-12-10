import { describe, expect, it } from 'vitest'
import { getFact, KEYWORD_REGISTRY, FEATURE_DEFINITIONS, readPath } from '../src/features/index.ts'

const now = Date.parse('2026-12-11T00:10:00+06:00')
const timestamp = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString()
const context = { balance: 500_000, confirmedFraud: ['X'] }
const customer = { id: 'C', avg_monthly_out: 3000, home_geo: 'Dhaka' }
const current: any = { type: 'TRANSFER', ts: timestamp(0), account_id: 'A', customer, device_id: 'D', card_id: 'K', amount: 500, geo: 'Dhaka', counterparty: { account_id: 'X', first_seen: null } }
const event = (type: string, minutesAgo: number, fields: Record<string, unknown> = {}) => ({ type, ts: timestamp(minutesAgo), account_id: 'A', customer, ...fields })
const history = [
  event('CARD_TXN', 120, { card_id: 'K', amount: 9000 }),
  event('TRANSFER', 60, { amount: 10001, device_id: 'D', counterparty: { account_id: 'X', first_seen: null }, memo: 'old' }),
  event('LOGIN', 45, { device_id: 'D', success: false }),
  event('CARD_TXN', 30, { card_id: 'K', amount: 99 }),
  event('LOGIN', 25, { device_id: 'D2', success: false }),
  event('BILL_PAY', 20, { amount: 100 }),
  event('TRANSFER', 15, { amount: 200, device_id: 'D', counterparty: { account_id: 'X', first_seen: '2026-01-01' }, memo: 'prior' }),
  event('MFS_CASHOUT', 10, { amount: 10000, device_id: 'D', agent_id: 'J', memo: 'cash' }),
  event('CARD_TXN', 5, { amount: 100, card_id: 'K' }),
  event('SIM_SWAP', 4),
  event('DEVICE_CHANGE', 3, { new_device_id: 'DN' }),
  event('PASSWORD_RESET', 2, { method: 'SMS' }),
  event('LOGIN', 1, { device_id: 'D', success: true }),
  event('BENEFICIARY_ADD', 0.5, { beneficiary: { account_id: 'X' } }),
]

const expectations: Record<string, unknown> = {
  'f.agents_90m': 1, 'f.bills_20m': 1, 'f.card_30m': 2, 'f.card_cnt_5m': 1,
  'f.card_count_10m': 1, 'f.card_max_120m': 9000, 'f.card_max_30m': 100,
  'f.card_txn_15m': 1, 'f.cash_count_60m': 1, 'f.cash_max_45m': 10000,
  'f.cashouts_10m': 1, 'f.cp_senders_30m': 1, 'f.cust_amt_60m': 10201,
  'f.dev_big_60m': 2, 'f.dev_fail_30m': 0, 'f.dev_people_60m': 1,
  'f.devices_60m': 2, 'f.failed_25m': 1,
  'f.failed_logins_20m': 0, 'f.failed_logins_30m': 1,
  'f.failed_logins_45m': 2, 'f.failed_logins_60m': 2,
  'f.last_memo': 'prior', 'f.last_out_memo': 'cash', 'f.last_reset_method': 'SMS',
  'f.mins_since_device_change': 3, 'f.mins_since_fail': 25, 'f.mins_since_login': 1,
  'f.mins_since_out': 5, 'f.mins_since_reset': 2, 'f.mins_since_sim_swap': 4,
  'f.new_device': 'DN', 'f.out_cnt_60m': 6,
  'f.out_count_10m': 2, 'f.out_count_15m': 3, 'f.out_count_20m': 4,
  'f.out_count_25m': 4, 'f.out_count_30m': 5,
  'f.out_new_sum_90m': 10001, 'f.out_sum_30m_inc': 10999,
  'f.out_sum_15m': 10300, 'f.out_sum_30m': 10499, 'f.out_sum_60m': 20500,
  'f.out_sum_90m': 20500, 'f.payers_60m': 1, 'f.senders_15m': 1,
  'f.senders_to_cp_60m': 1, 'f.small_card_10m': 1, 'f.tr_max_60m': 10001,
}

describe('official historical feature table', () => {
  it('has an independent expected value for every published feature', () => {
    expect(Object.keys(FEATURE_DEFINITIONS).sort()).toEqual(Object.keys(expectations).sort())
  })
  for (const [name, expected] of Object.entries(expectations)) {
    it(name, () => expect(getFact(name, current, history, context)).toEqual(expected))
  }
  it('includes exact window boundary and excludes one second before it', () => {
    const past = event('BILL_PAY', 20, { amount: 15 })
    expect(getFact('f.bills_20m', current, [past], context)).toBe(1)
    past.ts = new Date(Date.parse(past.ts) - 1000).toISOString()
    expect(getFact('f.bills_20m', current, [past], context)).toBe(0)
  })
  it('filters by account, customer, device, card and payee independently', () => {
    const other = { ...current, account_id: 'OTHER', customer: { ...customer, id: 'OTHER' }, device_id: 'OTHER', card_id: 'OTHER', counterparty: { account_id: 'OTHER' } }
    for (const fact of ['f.bills_20m', 'f.failed_logins_60m', 'f.dev_big_60m', 'f.card_30m', 'f.payers_60m']) {
      expect(getFact(fact, other, history, context)).toBe(0)
    }
  })
  it('counts current events only when both inclusion and event type qualify', () => {
    expect(getFact('f.card_max_120m', { ...current, type: 'CARD_TXN', amount: 10000 }, history, context)).toBe(10000)
    expect(getFact('f.card_max_30m', { ...current, type: 'CARD_TXN', amount: 10000 }, history, context)).toBe(100)
    expect(getFact('f.agents_90m', { ...current, type: 'MFS_CASHOUT', agent_id: 'NEW' }, history, context)).toBe(2)
    expect(getFact('f.cp_senders_30m', { ...current, account_id: 'NEW' }, history, context)).toBe(2)
    expect(getFact('f.payers_60m', { ...current, account_id: 'NEW' }, history, context)).toBe(1)
  })
  it('returns missing when the current grouping key is missing', () => {
    expect(getFact('f.card_30m', { ...current, card_id: null }, history, context)).toBeNull()
    expect(getFact('f.card_max_30m', { ...current, card_id: null }, history, context)).toBeNull()
  })
  it('preserves missing latest values without looking further back', () => {
    const later = event('TRANSFER', 0.1)
    expect(getFact('f.last_memo', current, [...history, later], context)).toBeNull()
    expect(getFact('f.last_memo', current, [...history, { ...later, memo: '' }], context)).toBe('')
  })
  it('returns empty defaults and missing latest/max values', () => {
    expect(getFact('f.out_sum_60m', current, [], context)).toBe(0)
    expect(getFact('f.card_max_30m', current, [], context)).toBeNull()
    expect(getFact('f.mins_since_fail', current, [], context)).toBeNull()
  })
  it('uses strict types for distinct and matching keys', () => {
    const cash = [event('MFS_CASHOUT', 2, { agent_id: '1' }), event('MFS_CASHOUT', 1, { agent_id: 1 })]
    expect(getFact('f.agents_90m', current, cash, context)).toBe(2)
    expect(getFact('f.bills_20m', { ...current, account_id: 1 }, [event('BILL_PAY', 1, { account_id: '1' })], context)).toBe(0)
  })
  it('skips missing amounts in the unusual transfer-or-login sum', () => {
    expect(getFact('f.cust_amt_60m', current, [event('LOGIN', 1), event('LOGIN', 0.5, { amount: 18 })], context)).toBe(18)
  })
  it('retains history across rule updates and includes declined events supplied in history', () => {
    expect(getFact('f.failed_logins_45m', current, [...history, event('RULES_UPDATE', 0.2)], context)).toBe(2)
    expect(getFact('f.out_count_10m', current, [event('TRANSFER', 1, { decision: 'DECLINE' })], context)).toBe(1)
  })
})

describe('built-ins and event facts', () => {
  it('calculates all eight built-ins', () => {
    const expected = {
      'account.balance': 500000, 'txn.hour': 0, 'txn.geo_is_home': true,
      'txn.amount_pct_of_monthly_avg': 16, 'counterparty.is_new': true,
      'counterparty.first_seen_days': null, 'counterparty.confirmed_fraud': true,
      'counterparty.mins_since_beneficiary_add': 0,
    }
    for (const [name, value] of Object.entries(expected)) expect(getFact(name, current, history, context)).toBe(value)
  })
  it('uses Dhaka calendar boundaries and rounds elapsed minutes down', () => {
    const transfer = { ...current, counterparty: { account_id: 'X', first_seen: '2026-12-10' } }
    expect(getFact('counterparty.first_seen_days', transfer, [], context)).toBe(1)
    expect(getFact('counterparty.mins_since_beneficiary_add', current, [event('BENEFICIARY_ADD', 1.99, { beneficiary: { account_id: 'X' } })], context)).toBe(1)
  })
  it('requires transfer context for counterparty facts and outgoing context for balance', () => {
    expect(getFact('counterparty.is_new', { ...current, type: 'BILL_PAY' }, history, context)).toBeNull()
    expect(getFact('account.balance', { ...current, type: 'SALARY_CREDIT' }, history, context)).toBeNull()
    expect(getFact('txn.geo_is_home', { ...current, geo: undefined }, history, context)).toBeNull()
  })
  it('uses integer arithmetic above 32 bits and exact percentage intermediates', () => {
    const amount = 90071992547409
    const transfer = { ...current, amount, customer: { ...customer, avg_monthly_out: 7 } }
    expect(getFact('txn.amount_pct_of_monthly_avg', transfer, [], context)).toBe(Number(BigInt(amount) * 100n / 7n))
    expect(getFact('f.out_sum_60m', current, [event('TRANSFER', 1, { amount: 4294967296 }), event('BILL_PAY', 0.5, { amount: 2 })], context)).toBe(4294967298)
  })
  it('uses a denominator of one for a zero monthly average', () => {
    expect(getFact('txn.amount_pct_of_monthly_avg', { ...current, customer: { ...customer, avg_monthly_out: 0 } }, [], context)).toBe(50000)
  })
  it('returns unknown keywords as missing and preserves exact event strings', () => {
    expect(getFact('f.out_count_11m', current, history, context)).toBeNull()
    expect(getFact('event.risk_score', { ...current, risk_score: 9 }, history, context)).toBeNull()
    expect(getFact('event.memo', { ...current, memo: '  টাকা Cash  ' }, [], context)).toBe('  টাকা Cash  ')
    expect(getFact('event.memo', current, [], context)).toBeNull()
    expect(getFact('event.memo', { ...current, memo: '' }, [], context)).toBe('')
  })
  it('does not traverse arrays or prototype properties', () => {
    expect(readPath({ customer: [{ id: 'C' }] }, 'customer.0.id')).toBeNull()
    expect(readPath({}, '__proto__.constructor')).toBeNull()
  })
  it('publishes the complete registry', () => expect(Object.keys(KEYWORD_REGISTRY)).toHaveLength(93))
})

describe('feature definition boundary and filter audit', () => {
  it('treats all feature windows as inclusive at both ends', () => {
    const cases: Array<[string, string, number, Record<string, unknown>, unknown]> = [
      ['f.bills_20m', 'BILL_PAY', 20, {}, 1],
      ['f.card_cnt_5m', 'CARD_TXN', 5, { card_id: 'K' }, 1],
      ['f.card_count_10m', 'CARD_TXN', 10, { card_id: 'K' }, 1],
      ['f.card_txn_15m', 'CARD_TXN', 15, { card_id: 'K' }, 1],
      ['f.card_30m', 'CARD_TXN', 30, { card_id: 'K' }, 1],
      ['f.cash_count_60m', 'MFS_CASHOUT', 60, {}, 1],
      ['f.cashouts_10m', 'MFS_CASHOUT', 10, {}, 1],
      ['f.cash_max_45m', 'MFS_CASHOUT', 45, { amount: 91 }, 91],
      ['f.card_max_30m', 'CARD_TXN', 30, { card_id: 'K', amount: 91 }, 91],
      ['f.card_max_120m', 'CARD_TXN', 120, { card_id: 'K', amount: 91 }, 91],
      ['f.tr_max_60m', 'TRANSFER', 60, { amount: 91 }, 91],
      ['f.failed_25m', 'LOGIN', 25, { success: false }, 1],
      ['f.failed_logins_20m', 'LOGIN', 20, { success: false }, 1],
      ['f.failed_logins_30m', 'LOGIN', 30, { success: false }, 1],
      ['f.failed_logins_45m', 'LOGIN', 45, { success: false }, 1],
      ['f.failed_logins_60m', 'LOGIN', 60, { success: false }, 1],
      ['f.out_count_10m', 'TRANSFER', 10, {}, 1],
      ['f.out_count_15m', 'TRANSFER', 15, {}, 1],
      ['f.out_count_20m', 'TRANSFER', 20, {}, 1],
      ['f.out_count_25m', 'TRANSFER', 25, {}, 1],
      ['f.out_count_30m', 'TRANSFER', 30, {}, 1],
      ['f.out_cnt_60m', 'TRANSFER', 60, {}, 1],
      ['f.out_sum_15m', 'TRANSFER', 15, { amount: 91 }, 91],
      ['f.out_sum_30m', 'TRANSFER', 30, { amount: 91 }, 91],
      ['f.out_sum_60m', 'TRANSFER', 60, { amount: 91 }, 91],
      ['f.out_sum_90m', 'TRANSFER', 90, { amount: 91 }, 91],
    ]
    for (const [name, type, window, fields, expected] of cases) {
      expect(getFact(name, current, [event(type, window, fields)], context), name).toBe(expected)
      const outside = event(type, window + 1 / 60, fields)
      expect(getFact(name, current, [outside], context), name).toBe(name.includes('_max_') ? null : 0)
      expect(getFact(name, current, [event(type, 0, fields)], context), name).toBe(expected)
    }
  })
  it('does not include future history entries in any time-window aggregate', () => {
    expect(getFact('f.out_count_10m', current, [event('TRANSFER', -1)], context)).toBe(0)
    expect(getFact('f.last_memo', current, [event('TRANSFER', -1, { memo: 'future' })], context)).toBeNull()
  })
  it('keeps count filters strict and their threshold boundaries inclusive', () => {
    const transfers = [9999, 10000, 10001].map((amount) => event('TRANSFER', 1, { amount, device_id: 'D' }))
    expect(getFact('f.dev_big_60m', current, transfers, context)).toBe(2)
    const cards = [99, 100, 101].map((amount) => event('CARD_TXN', 1, { amount, card_id: 'K' }))
    expect(getFact('f.small_card_10m', current, cards, context)).toBe(2)
    const logins = [false, true, 0, 'false', null].map((success) => event('LOGIN', 1, { success, device_id: 'D' }))
    expect(getFact('f.dev_fail_30m', current, logins, context)).toBe(1)
    expect(getFact('f.failed_logins_20m', current, logins, context)).toBe(1)
  })
  it('distinguishes missing and null first_seen from a present date or empty string', () => {
    const transfers = [null, undefined, '', '2026-12-10'].map((first_seen) => event('TRANSFER', 1, { amount: 10, counterparty: { first_seen } }))
    expect(getFact('f.out_new_sum_90m', current, transfers, context)).toBe(20)
  })
  it('distinguishes a missing group from an empty-string group', () => {
    expect(getFact('f.devices_60m', { ...current, customer: {} }, [], context)).toBeNull()
    expect(getFact('f.devices_60m', { ...current, customer: { id: '' } }, [], context)).toBe(0)
  })
  it('uses the latest beneficiary add for the same customer and same payee', () => {
    const additions = [
      event('BENEFICIARY_ADD', 10, { beneficiary: { account_id: 'X' } }),
      event('BENEFICIARY_ADD', 4, { beneficiary: { account_id: 'X' } }),
      event('BENEFICIARY_ADD', 2, { customer: { id: 'OTHER' }, beneficiary: { account_id: 'X' } }),
      event('BENEFICIARY_ADD', 1, { beneficiary: { account_id: 'OTHER' } }),
    ]
    expect(getFact('counterparty.mins_since_beneficiary_add', current, additions, context)).toBe(4)
    expect(getFact('counterparty.mins_since_beneficiary_add', current, [], context)).toBeNull()
  })
  it('keeps scalar event facts strictly typed without coercion', () => {
    expect(getFact('event.amount', { ...current, amount: '7000' }, [], context)).toBe('7000')
    expect(getFact('event.success', { type: 'LOGIN', success: false }, [], context)).toBe(false)
    expect(getFact('event.merchant.category', current, [], context)).toBeNull()
  })
})

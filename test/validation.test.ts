import { describe, expect, it } from 'vitest'
import { EVENT_FIELDS, validateAccounts, validateEvent, validTimestamp } from '../src/validation/index.ts'

const customer = { id: 'C-1', segment: 'SALARIED', age_band: '26-35', account_age_days: 1, last_active_days: 0, avg_monthly_out: 0, home_geo: '' }
const config = {
  night_start: '2026-12-10T22:00:00+06:00', night_end: '2026-12-11T04:00:00+06:00',
  hold_capacity_per_hour: 0, gap_timeout_ms: 1500,
  accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 0 }],
  rules: { version: 'v1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
}
function event(type: string): Record<string, any> {
  return {
    session_id: 's', seq: type === 'SESSION_START' ? 1 : 2, type,
    ts: '2026-12-10T23:00:00+06:00', received_at: '2026-12-10T23:01:00+06:00',
    customer: structuredClone(customer), config: structuredClone(config), rules: structuredClone(config.rules),
    account_id: 'A-1', amount: 1, ref_seq: 99, verdict: 'FRAUD',
    beneficiary: { account_id: 'X-1', bank: 'b', name: 'n' },
    counterparty: { account_id: 'X-1', bank: 'b', name: 'n', first_seen: null },
    merchant: { id: 'm', category: 'GROCERY', country: 'BD' },
    device_id: 'D-1', geo: '', success: false, rail: 'NPSB', entry_mode: 'ONLINE',
    old_device_id: 'D-1', new_device_id: 'D-2', agent_id: 'G-1', card_id: 'CARD-1',
    biller_category: 'ELECTRICITY', method: 'SMS_OTP', source: 'salary', source_country: 'BD',
  }
}

describe('event validation', () => {
  it.each(Object.keys(EVENT_FIELDS))('accepts every required field for %s', (type) => {
    expect(validateEvent(event(type))).toBeNull()
  })
  for (const [type, fields] of Object.entries(EVENT_FIELDS)) {
    for (const [name, definition] of Object.entries(fields)) {
      if (definition.optional) continue
      it(`${type} requires ${name}`, () => {
        const input = event(type)
        delete input[name]
        expect(validateEvent(input)).toBe('MISSING_FIELD')
        input[name] = null
        expect(validateEvent(input)).toBe('MISSING_FIELD')
      })
    }
  }
  it.each(['session_id', 'seq', 'type', 'ts', 'received_at'])('requires envelope field %s', (name) => {
    const input = event('TRANSFER')
    delete input[name]
    expect(validateEvent(input)).toBe('MISSING_FIELD')
  })
  it.each([null, [], 1, true, 'json'])('rejects nonobjects %j', (input) => {
    expect(validateEvent(input)).toBe('MALFORMED_JSON')
  })
  it('rejects unknown types and distinguishes malformed type fields', () => {
    expect(validateEvent({ ...event('TRANSFER'), type: 'anything' })).toBe('UNKNOWN_TYPE')
    expect(validateEvent({ ...event('TRANSFER'), type: 4 })).toBe('INVALID_FIELD')
  })
  it.each([0, -1, 1.5, '1', true])('rejects invalid money amount %j', (amount) => {
    expect(validateEvent({ ...event('TRANSFER'), amount })).toBe('INVALID_FIELD')
  })
  it('supports large whole Taka and exact open text without normalization', () => {
    expect(validateEvent({ ...event('TRANSFER'), amount: 2 ** 40, memo: '  টাকা  ' })).toBeNull()
  })
  it('allows optional memo null and empty string but requires first_seen key', () => {
    for (const memo of [null, '']) expect(validateEvent({ ...event('TRANSFER'), memo })).toBeNull()
    const input = event('TRANSFER')
    delete input.counterparty.first_seen
    expect(validateEvent(input)).toBe('MISSING_FIELD')
    input.counterparty.first_seen = '2026-02-30'
    expect(validateEvent(input)).toBe('INVALID_FIELD')
  })
  it.each(['2026-02-30T22:00:00+06:00', '2026-12-10T24:00:00+06:00', '2026-12-10T22:60:00+06:00', '2026-12-10T22:00:60+06:00', '2026-12-10T22:00:00Z'])('rejects timestamp %s', (timestamp) => {
    expect(validTimestamp(timestamp)).toBe(false)
  })
  it('accepts leap day and rejects received_at preceding ts', () => {
    expect(validTimestamp('2024-02-29T00:00:00+06:00')).toBe(true)
    expect(validateEvent({ ...event('TRANSFER'), received_at: '2026-12-10T22:59:59+06:00' })).toBe('INVALID_FIELD')
  })
  it.each(['rail', 'entry_mode', 'verdict'])('rejects invalid enum %s on the applicable event', (field) => {
    const type = { rail: 'TRANSFER', entry_mode: 'CARD_TXN', verdict: 'ANALYST_VERDICT' }[field]!
    expect(validateEvent({ ...event(type), [field]: 'invalid' })).toBe('INVALID_FIELD')
  })
  it('ignores unrelated extra fields and leaves the request untouched', () => {
    const input = event('SIM_SWAP')
    input.amount = 'ignored'
    input.extension = { nested: null }
    const before = structuredClone(input)
    expect(validateEvent(input)).toBeNull()
    expect(input).toEqual(before)
  })
  it('validates account ownership and internal destinations only for money events', () => {
    expect(validateAccounts(event('TRANSFER'), config)).toBeNull()
    expect(validateAccounts({ ...event('TRANSFER'), account_id: 'missing' }, config)).toBe('UNKNOWN_ACCOUNT')
    expect(validateAccounts({ ...event('TRANSFER'), rail: 'INTERNAL' }, config)).toBe('UNKNOWN_ACCOUNT')
    expect(validateAccounts({ ...event('TRANSFER'), customer: { ...customer, id: 'wrong' } }, config)).toBe('INVALID_FIELD')
    expect(validateAccounts({ ...event('LOGIN'), account_id: 'missing' }, config)).toBeNull()
  })
  for (const name of Object.keys(customer)) {
    it(`requires customer.${name} and validates its JSON type`, () => {
      const input = event('TRANSFER')
      delete input.customer[name]
      expect(validateEvent(input)).toBe('MISSING_FIELD')
      input.customer[name] = null
      expect(validateEvent(input)).toBe('MISSING_FIELD')
      input.customer[name] = []
      expect(validateEvent(input)).toBe('INVALID_FIELD')
    })
  }
  for (const [type, block, fields] of [
    ['TRANSFER', 'counterparty', ['account_id', 'bank', 'name', 'first_seen']],
    ['BENEFICIARY_ADD', 'beneficiary', ['account_id', 'bank', 'name']],
    ['CARD_TXN', 'merchant', ['id', 'category', 'country']],
    ['SESSION_START', 'config', Object.keys(config)],
  ] as const) {
    for (const name of fields) {
      it(`requires ${block}.${name}`, () => {
        const input = event(type)
        delete input[block][name]
        expect(validateEvent(input)).toBe('MISSING_FIELD')
      })
    }
  }
  it('rejects duplicate accounts, impossible config values and missing account fields', () => {
    const input = event('SESSION_START')
    input.config.accounts.push({ ...input.config.accounts[0] })
    expect(validateEvent(input)).toBe('INVALID_FIELD')
    input.config.accounts.pop()
    for (const name of ['account_id', 'customer_id', 'balance']) {
      const broken = structuredClone(input)
      delete broken.config.accounts[0][name]
      expect(validateEvent(broken)).toBe('MISSING_FIELD')
    }
    for (const [name, value] of [['gap_timeout_ms', 0], ['hold_capacity_per_hour', -1], ['night_end', '2026-12-10T00:00:00+06:00']] as const) {
      expect(validateEvent({ ...input, config: { ...input.config, [name]: value } })).toBe('INVALID_FIELD')
    }
  })
  it('accepts future analyst references as prescribed no-effect verdicts', () => {
    expect(validateEvent(event('ANALYST_VERDICT'))).toBeNull()
  })
})

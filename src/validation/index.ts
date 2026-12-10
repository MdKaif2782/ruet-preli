export type EventRecord = Record<string, any>
export type ValidationError = 'MALFORMED_JSON' | 'MISSING_FIELD' | 'INVALID_FIELD' | 'UNKNOWN_TYPE' | 'UNKNOWN_ACCOUNT'

type Check = (value: unknown) => boolean
interface Field {
  check: Check
  optional?: boolean
  nullable?: boolean
}
type Shape = Record<string, Field>

const object = (value: unknown): value is EventRecord => typeof value === 'object' && value !== null && !Array.isArray(value)
const string: Field = { check: (value) => typeof value === 'string' }
const boolean: Field = { check: (value) => typeof value === 'boolean' }
const integer = (minimum: number): Field => ({ check: (value) => Number.isSafeInteger(value) && (value as number) >= minimum })
const enumeration = (...values: string[]): Field => ({ check: (value) => typeof value === 'string' && values.includes(value) })

export function validDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00.000Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function validTimestamp(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+06:00$/.test(value)) return false
  return validDate(value.slice(0, 10)) && Number(value.slice(11, 13)) < 24
    && Number(value.slice(14, 16)) < 60 && Number(value.slice(17, 19)) < 60
}

const timestamp: Field = { check: validTimestamp }
const objectField: Field = { check: object }
const customer: Shape = {
  id: string,
  segment: enumeration('STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'),
  age_band: enumeration('18-25', '26-35', '36-45', '46-59', '60+'),
  account_age_days: integer(0),
  last_active_days: integer(0),
  avg_monthly_out: integer(0),
  home_geo: string,
}
const payee: Shape = { account_id: string, bank: string, name: string }
const money: Shape = { customer: objectField, account_id: string, amount: integer(1) }
const memo: Field = { ...string, optional: true, nullable: true }

export const EVENT_FIELDS: Record<string, Shape> = {
  ANALYST_VERDICT: { ref_seq: integer(1), verdict: enumeration('FRAUD', 'LEGIT') },
  BENEFICIARY_ADD: { customer: objectField, beneficiary: objectField },
  BILL_PAY: { ...money, biller_category: string },
  CARD_TXN: { ...money, card_id: string, merchant: objectField, entry_mode: enumeration('ONLINE', 'POS') },
  DEVICE_CHANGE: { customer: objectField, old_device_id: string, new_device_id: string },
  LOGIN: { customer: objectField, device_id: string, geo: string, success: boolean },
  MFS_CASHOUT: { ...money, agent_id: string, geo: string, memo },
  PASSWORD_RESET: { customer: objectField, device_id: string, method: string },
  REMITTANCE_IN: { ...money, source_country: string },
  RULES_UPDATE: { rules: objectField },
  SALARY_CREDIT: { ...money, source: string },
  SESSION_END: {},
  SESSION_START: { config: objectField },
  SIM_SWAP: { customer: objectField },
  TRANSFER: {
    ...money, rail: enumeration('NPSB', 'BEFTN', 'RTGS', 'INTERNAL'),
    device_id: string, geo: string, counterparty: objectField, memo,
  },
}

function validateShape(value: EventRecord, shape: Shape): ValidationError | null {
  for (const [name, field] of Object.entries(shape)) {
    if (!Object.hasOwn(value, name)) {
      if (field.optional) continue
      return 'MISSING_FIELD'
    }
    if (value[name] === null) {
      if (field.nullable) continue
      return 'MISSING_FIELD'
    }
    if (!field.check(value[name])) return 'INVALID_FIELD'
  }
  return null
}

function validateConfig(config: EventRecord): ValidationError | null {
  const error = validateShape(config, {
    night_start: timestamp,
    night_end: timestamp,
    hold_capacity_per_hour: integer(0),
    gap_timeout_ms: integer(1),
    accounts: { check: Array.isArray },
    rules: objectField,
  })
  if (error) return error
  if (config.night_end < config.night_start) return 'INVALID_FIELD'
  const accountIds = new Set<string>()
  const customerIds = new Set<string>()
  for (const account of config.accounts) {
    if (!object(account)) return 'INVALID_FIELD'
    const accountError = validateShape(account, { account_id: string, customer_id: string, balance: integer(0) })
    if (accountError) return accountError
    if (accountIds.has(account.account_id) || customerIds.has(account.customer_id)) return 'INVALID_FIELD'
    accountIds.add(account.account_id)
    customerIds.add(account.customer_id)
  }
  return null
}

/** Validate an event without reading or mutating any session state. */
export function validateEvent(input: unknown): ValidationError | null {
  if (!object(input)) return 'MALFORMED_JSON'
  const envelopeError = validateShape(input, {
    session_id: string, seq: integer(1), type: string, ts: timestamp, received_at: timestamp,
  })
  if (envelopeError) return envelopeError
  if (!Object.hasOwn(EVENT_FIELDS, input.type)) return 'UNKNOWN_TYPE'
  if (input.received_at < input.ts) return 'INVALID_FIELD'
  if (input.type === 'SESSION_START' && input.seq !== 1) return 'INVALID_FIELD'
  const shape = EVENT_FIELDS[input.type]
  const eventError = validateShape(input, shape)
  if (eventError) return eventError
  if (shape.customer) {
    const customerError = validateShape(input.customer, customer)
    if (customerError) return customerError
  }
  if (input.type === 'TRANSFER') {
    return validateShape(input.counterparty, {
      ...payee, first_seen: { check: validDate, nullable: true },
    })
  }
  if (input.type === 'BENEFICIARY_ADD') return validateShape(input.beneficiary, payee)
  if (input.type === 'CARD_TXN') return validateShape(input.merchant, { id: string, category: string, country: string })
  if (input.type === 'SESSION_START') return validateConfig(input.config)
  return null
}

export const MONEY_OUT_TYPES = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']
export const MONEY_IN_TYPES = ['SALARY_CREDIT', 'REMITTANCE_IN']

export function validateAccounts(event: EventRecord, config: EventRecord): ValidationError | null {
  if (![...MONEY_OUT_TYPES, ...MONEY_IN_TYPES].includes(event.type)) return null
  const account = config.accounts.find((item: EventRecord) => item.account_id === event.account_id)
  if (!account) return 'UNKNOWN_ACCOUNT'
  if (event.type === 'TRANSFER' && event.rail === 'INTERNAL'
    && !config.accounts.some((item: EventRecord) => item.account_id === event.counterparty.account_id)) {
    return 'UNKNOWN_ACCOUNT'
  }
  if (account.customer_id !== event.customer.id) return 'INVALID_FIELD'
  return null
}

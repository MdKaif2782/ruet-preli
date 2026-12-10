/** Official keyword registry, transcribed from Rule Language §2. */
export const OUTGOING_TYPES = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'] as const

export const EVENT_FACTS: Record<string, string> = {
  'event.type': 'The event type',
  'event.amount': 'The amount in whole Taka',
  'event.account_id': "The customer's own account at the bank",
  'event.customer.id': 'The customer',
  'event.customer.segment': "The customer's segment",
  'event.customer.age_band': "The customer's age band",
  'event.customer.account_age_days': "Days since the customer's account was opened",
  'event.customer.last_active_days': 'Days since the customer was last active before tonight',
  'event.customer.avg_monthly_out': "The customer's average monthly outgoing amount in Taka",
  'event.customer.home_geo': "The customer's usual city or district",
  'event.geo': 'Where this event was made',
  'event.device_id': 'The device used',
  'event.rail': 'The transfer rail',
  'event.memo': 'Free text the customer wrote on a transfer or MFS cash-out',
  'event.counterparty.account_id': "The payee's account",
  'event.counterparty.bank': "The payee's bank",
  'event.counterparty.name': "The payee's name",
  'event.counterparty.first_seen': 'The date this customer first paid this payee, or null if never',
  'event.agent_id': 'The MFS agent who paid the cash out',
  'event.card_id': 'The card used',
  'event.merchant.id': 'The merchant',
  'event.merchant.category': 'What the merchant sells',
  'event.merchant.country': "The merchant's country",
  'event.entry_mode': 'How the card was used',
  'event.biller_category': 'What kind of bill',
  'event.source': 'Who paid the salary',
  'event.source_country': 'Where the remittance came from',
  'event.success': 'Whether the login worked',
  'event.old_device_id': 'The device before the change',
  'event.new_device_id': 'The device after the change',
  'event.method': 'How the password was reset',
  'event.beneficiary.account_id': 'The account saved as a payee',
  'event.beneficiary.bank': "The saved payee's bank",
  'event.beneficiary.name': "The saved payee's name",
  'event.ref_seq': 'The seq of the earlier event the verdict is about',
  'event.verdict': 'The analyst verdict',
}

export const BUILTIN_FACTS: Record<string, string> = {
  'account.balance': 'What the customer could still spend from account_id just before this event',
  'txn.hour': 'The hour a clock in Dhaka showed when the event happened, 0-23',
  'txn.geo_is_home': 'Whether geo is exactly customer.home_geo',
  'txn.amount_pct_of_monthly_avg': 'floor(amount x 100 / max(1, avg_monthly_out))',
  'counterparty.is_new': 'Whether this is a transfer to a payee this customer has never paid before',
  'counterparty.first_seen_days': 'Days ago, counted on a calendar in Dhaka, the customer first paid this payee',
  'counterparty.confirmed_fraud': 'Whether analysts have confirmed this payee as a fraudster',
  'counterparty.mins_since_beneficiary_add': 'Full minutes since this customer last added this payee as a beneficiary',
}

export interface FeatureDefinition {
  operation: 'count' | 'sum' | 'max' | 'distinct' | 'latest' | 'minutes'
  types: readonly string[]
  key: string
  window?: number
  includeCurrent?: boolean
  field?: string
  filter?: { field: string; op: 'eq' | 'gte' | 'lte' | 'is_missing'; value?: unknown }
  description: string
}

const failed = { field: 'success', op: 'eq', value: false } as const
const successful = { field: 'success', op: 'eq', value: true } as const

export const FEATURE_DEFINITIONS: Record<string, FeatureDefinition> = {
  'f.agents_90m': { operation: 'distinct', types: ['MFS_CASHOUT'], key: 'account_id', window: 90, includeCurrent: true, field: 'agent_id', description: 'Different MFS agents used by this account in 90 minutes, including this cash-out' },
  'f.bills_20m': { operation: 'count', types: ['BILL_PAY'], key: 'account_id', window: 20, description: 'Earlier bill payments from this account in 20 minutes' },
  'f.card_30m': { operation: 'count', types: ['CARD_TXN'], key: 'card_id', window: 30, description: 'Earlier payments on this card in 30 minutes' },
  'f.card_cnt_5m': { operation: 'count', types: ['CARD_TXN'], key: 'card_id', window: 5, description: 'Earlier payments on this card in 5 minutes' },
  'f.card_count_10m': { operation: 'count', types: ['CARD_TXN'], key: 'card_id', window: 10, description: 'Earlier payments on this card in 10 minutes' },
  'f.card_max_120m': { operation: 'max', types: ['CARD_TXN'], key: 'card_id', window: 120, includeCurrent: true, field: 'amount', description: 'Largest payment on this card in 120 minutes, including this payment' },
  'f.card_max_30m': { operation: 'max', types: ['CARD_TXN'], key: 'card_id', window: 30, field: 'amount', description: 'Largest earlier payment on this card in 30 minutes' },
  'f.card_txn_15m': { operation: 'count', types: ['CARD_TXN'], key: 'card_id', window: 15, description: 'Earlier payments on this card in 15 minutes' },
  'f.cash_count_60m': { operation: 'count', types: ['MFS_CASHOUT'], key: 'customer.id', window: 60, description: 'Earlier MFS cash-outs by this customer in 60 minutes' },
  'f.cash_max_45m': { operation: 'max', types: ['MFS_CASHOUT'], key: 'account_id', window: 45, field: 'amount', description: 'Largest earlier MFS cash-out from this account in 45 minutes' },
  'f.cashouts_10m': { operation: 'count', types: ['MFS_CASHOUT'], key: 'account_id', window: 10, description: 'Earlier MFS cash-outs from this account in 10 minutes' },
  'f.cp_senders_30m': { operation: 'distinct', types: ['TRANSFER'], key: 'counterparty.account_id', window: 30, includeCurrent: true, field: 'account_id', description: 'Different sending accounts transferring to this payee in 30 minutes, including this transfer' },
  'f.cust_amt_60m': { operation: 'sum', types: ['TRANSFER', 'LOGIN'], key: 'customer.id', window: 60, field: 'amount', description: 'Sum of amounts on earlier transfers or logins of this customer in 60 minutes' },
  'f.dev_big_60m': { operation: 'count', types: ['TRANSFER', 'MFS_CASHOUT'], key: 'device_id', window: 60, filter: { field: 'amount', op: 'gte', value: 10000 }, description: 'Earlier transfers or MFS cash-outs of at least 10000 on this device in 60 minutes' },
  'f.dev_fail_30m': { operation: 'count', types: ['LOGIN'], key: 'device_id', window: 30, filter: failed, description: 'Earlier failed logins on this device in 30 minutes' },
  'f.dev_people_60m': { operation: 'distinct', types: ['LOGIN', 'TRANSFER'], key: 'device_id', window: 60, field: 'customer.id', description: 'Different customers on earlier logins or transfers on this device in 60 minutes' },
  'f.devices_60m': { operation: 'distinct', types: ['LOGIN'], key: 'customer.id', window: 60, field: 'device_id', description: 'Different devices on earlier logins by this customer in 60 minutes' },
  'f.failed_25m': { operation: 'count', types: ['LOGIN'], key: 'customer.id', window: 25, filter: failed, description: 'Earlier failed logins by this customer in 25 minutes' },
  'f.last_memo': { operation: 'latest', types: ['TRANSFER'], key: 'account_id', field: 'memo', description: 'Memo of the latest earlier transfer from this account' },
  'f.last_out_memo': { operation: 'latest', types: ['TRANSFER', 'MFS_CASHOUT'], key: 'account_id', field: 'memo', description: 'Memo of the latest earlier transfer or MFS cash-out from this account' },
  'f.last_reset_method': { operation: 'latest', types: ['PASSWORD_RESET'], key: 'customer.id', field: 'method', description: 'Method of the latest earlier password reset for this customer' },
  'f.mins_since_device_change': { operation: 'minutes', types: ['DEVICE_CHANGE'], key: 'customer.id', description: 'Whole minutes since this customer last changed devices' },
  'f.mins_since_fail': { operation: 'minutes', types: ['LOGIN'], key: 'customer.id', filter: failed, description: 'Whole minutes since this customer last failed to log in' },
  'f.mins_since_login': { operation: 'minutes', types: ['LOGIN'], key: 'customer.id', filter: successful, description: 'Whole minutes since this customer last successfully logged in' },
  'f.mins_since_out': { operation: 'minutes', types: OUTGOING_TYPES, key: 'account_id', description: 'Whole minutes since the latest earlier transfer, MFS cash-out, card payment or bill payment from this account' },
  'f.mins_since_reset': { operation: 'minutes', types: ['PASSWORD_RESET'], key: 'customer.id', description: 'Whole minutes since this customer last reset their password' },
  'f.mins_since_sim_swap': { operation: 'minutes', types: ['SIM_SWAP'], key: 'customer.id', description: 'Whole minutes since this customer last swapped their SIM' },
  'f.new_device': { operation: 'latest', types: ['DEVICE_CHANGE'], key: 'customer.id', field: 'new_device_id', description: 'New device in the latest earlier device change of this customer' },
  'f.out_cnt_60m': { operation: 'count', types: OUTGOING_TYPES, key: 'account_id', window: 60, description: 'Earlier outgoing payments from this account in 60 minutes' },
  'f.out_new_sum_90m': { operation: 'sum', types: ['TRANSFER'], key: 'account_id', window: 90, field: 'amount', filter: { field: 'counterparty.first_seen', op: 'is_missing' }, description: 'Sum of earlier transfers from this account to new payees in 90 minutes' },
  'f.out_sum_30m_inc': { operation: 'sum', types: OUTGOING_TYPES, key: 'account_id', window: 30, field: 'amount', includeCurrent: true, description: 'Sum of outgoing payments from this account in 30 minutes, including this payment' },
  'f.payers_60m': { operation: 'distinct', types: ['TRANSFER'], key: 'counterparty.account_id', window: 60, field: 'account_id', description: 'Different sending accounts on earlier transfers to this payee in 60 minutes' },
  'f.senders_15m': { operation: 'distinct', types: ['TRANSFER'], key: 'counterparty.account_id', window: 15, field: 'account_id', includeCurrent: true, description: 'Different sending accounts transferring to this payee in 15 minutes, including this transfer' },
  'f.senders_to_cp_60m': { operation: 'distinct', types: ['TRANSFER'], key: 'counterparty.account_id', window: 60, field: 'account_id', includeCurrent: true, description: 'Different sending accounts transferring to this payee in 60 minutes, including this transfer' },
  'f.small_card_10m': { operation: 'count', types: ['CARD_TXN'], key: 'card_id', window: 10, filter: { field: 'amount', op: 'lte', value: 100 }, description: 'Earlier payments of at most 100 on this card in 10 minutes' },
  'f.tr_max_60m': { operation: 'max', types: ['TRANSFER'], key: 'account_id', window: 60, field: 'amount', description: 'Largest earlier transfer from this account in 60 minutes' },
}

for (const window of [20, 30, 45, 60]) {
  FEATURE_DEFINITIONS[`f.failed_logins_${window}m`] = { operation: 'count', types: ['LOGIN'], key: 'customer.id', window, filter: failed, description: `Earlier failed logins by this customer in ${window} minutes` }
}
for (const window of [10, 15, 20, 25, 30]) {
  FEATURE_DEFINITIONS[`f.out_count_${window}m`] = { operation: 'count', types: OUTGOING_TYPES, key: 'account_id', window, description: `Earlier outgoing payments from this account in ${window} minutes` }
}
for (const window of [15, 30, 60, 90]) {
  FEATURE_DEFINITIONS[`f.out_sum_${window}m`] = { operation: 'sum', types: OUTGOING_TYPES, key: 'account_id', window, field: 'amount', description: `Sum of earlier outgoing payments from this account in ${window} minutes` }
}

export const KEYWORD_REGISTRY = {
  ...EVENT_FACTS,
  ...BUILTIN_FACTS,
  ...Object.fromEntries(Object.entries(FEATURE_DEFINITIONS).map(([name, definition]) => [name, definition.description])),
}

export interface FactContext {
  balance: number
  confirmedFraud: readonly string[]
}

/** Own dotted properties only. JSON arrays cannot be traversed as event fields. */
export function readPath(value: unknown, path: string): unknown {
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key)) return null
    value = (value as Record<string, unknown>)[key]
  }
  return value ?? null
}

function passesFilter(event: unknown, filter: FeatureDefinition['filter']): boolean {
  if (!filter) return true
  const value = readPath(event, filter.field)
  if (filter.op === 'is_missing') return value === null
  if (filter.op === 'eq') return value === filter.value
  if (typeof value !== 'number' || typeof filter.value !== 'number') return false
  return filter.op === 'gte' ? value >= filter.value : value <= filter.value
}

function historicalFeature(definition: FeatureDefinition, event: any, history: readonly any[]): unknown {
  const key = readPath(event, definition.key)
  if (key === null) return null
  const now = Date.parse(event.ts)
  const earliest = definition.window === undefined ? -Infinity : now - definition.window * 60_000
  const candidates = definition.includeCurrent ? [...history, event] : history
  const matching = candidates.filter((past) => {
    const time = Date.parse(past.ts)
    return definition.types.includes(past.type) && readPath(past, definition.key) === key
      && time >= earliest && time <= now && passesFilter(past, definition.filter)
  })
  if (definition.operation === 'count') return matching.length
  const latest = matching.at(-1)
  if (definition.operation === 'minutes') return latest ? Math.floor((now - Date.parse(latest.ts)) / 60_000) : null
  if (definition.operation === 'latest') return latest ? readPath(latest, definition.field!) : null
  const values = matching.map((past) => readPath(past, definition.field!)).filter((value) => value !== null)
  if (definition.operation === 'distinct') return new Set(values).size
  const numbers = values.filter((value): value is number => typeof value === 'number' && Number.isInteger(value))
  if (definition.operation === 'max') return numbers.length ? numbers.reduce((maximum, value) => Math.max(maximum, value)) : null
  // BigInt keeps intermediate additions exact for all representable integer inputs.
  return Number(numbers.reduce((sum, value) => sum + BigInt(value), 0n))
}

export function getFact(name: string, event: any, history: readonly any[], context: FactContext): unknown {
  if (Object.hasOwn(EVENT_FACTS, name)) return readPath(event, name.slice(6))
  if (Object.hasOwn(FEATURE_DEFINITIONS, name)) return historicalFeature(FEATURE_DEFINITIONS[name]!, event, history)
  if (!OUTGOING_TYPES.includes(event.type)) return null
  switch (name) {
    case 'account.balance': return context.balance
    case 'txn.hour': return new Date(Date.parse(event.ts) + 6 * 60 * 60_000).getUTCHours()
    case 'txn.geo_is_home': return event.geo == null || event.customer?.home_geo == null ? null : event.geo === event.customer.home_geo
    case 'txn.amount_pct_of_monthly_avg': {
      if (!Number.isInteger(event.amount) || !Number.isInteger(event.customer?.avg_monthly_out)) return null
      return Number(BigInt(event.amount) * 100n / BigInt(Math.max(1, event.customer.avg_monthly_out)))
    }
  }
  if (event.type !== 'TRANSFER') return null
  switch (name) {
    case 'counterparty.is_new': return event.counterparty?.first_seen === null
    case 'counterparty.confirmed_fraud': return context.confirmedFraud.includes(event.counterparty?.account_id)
    case 'counterparty.first_seen_days': {
      if (event.counterparty?.first_seen == null) return null
      const today = new Date(Date.parse(event.ts) + 6 * 60 * 60_000).toISOString().slice(0, 10)
      return Math.floor((Date.parse(today) - Date.parse(event.counterparty.first_seen)) / 86_400_000)
    }
    case 'counterparty.mins_since_beneficiary_add': {
      const latest = [...history].reverse().find((past) => past.type === 'BENEFICIARY_ADD'
        && past.customer?.id === event.customer?.id
        && past.beneficiary?.account_id === event.counterparty?.account_id)
      return latest ? Math.floor((Date.parse(event.ts) - Date.parse(latest.ts)) / 60_000) : null
    }
    default: return null
  }
}

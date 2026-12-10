import { FEATURE_DEFINITIONS } from '../features/index.ts'

export const EVENT_NAMES: Record<string, string[]> = {
  LOGIN: ['login', 'log in'],
  DEVICE_CHANGE: ['device change', 'change of device'],
  SIM_SWAP: ['sim swap', 'sim replacement'],
  PASSWORD_RESET: ['password reset'],
  BENEFICIARY_ADD: ['beneficiary add', 'beneficiary addition', 'saved payee'],
  TRANSFER: ['transfer'],
  MFS_CASHOUT: ['mfs cash-out', 'mfs cash out', 'cash-out', 'cash out'],
  CARD_TXN: ['card payment', 'card transaction'],
  BILL_PAY: ['bill payment'],
  SALARY_CREDIT: ['salary credit', 'salary payment'],
  REMITTANCE_IN: ['incoming remittance', 'remittance'],
  ANALYST_VERDICT: ['analyst verdict'],
}

const fieldPatterns: [string, RegExp][] = [
  ['txn.amount_pct_of_monthly_avg', /(?:percent|percentage|pct|100).*(?:monthly|average)|(?:monthly|average).*(?:percent|percentage)/],
  ['txn.geo_is_home', /(?:whether|same|matches|match|equals).*(?:home|usual).*(?:city|district|place|location)|(?:home|usual).*(?:whether|matches|match|same)/],
  ['account.balance', /(?:available|spendable|remaining|current) balance|(?:could|can) still spend|balance (?:before|just before)|account(?:'s)? balance/],
  ['txn.hour', /(?:dhaka|bangladesh|local).*(?:hour|clock)|hour.*(?:dhaka|bangladesh|clock)|hour of (?:this|the) (?:event|transaction)/],
  ['counterparty.confirmed_fraud', /(?:payee|counterparty).*(?:confirmed|known).*(?:fraud)|(?:analyst|bank).*(?:confirmed|identified).*(?:payee|fraudster)/],
  ['counterparty.mins_since_beneficiary_add', /(?:minutes|ago|since|elapsed).*(?:beneficiary|added.*payee|saved.*payee)|(?:beneficiary|added.*payee|saved.*payee).*(?:minutes|ago|elapsed)/],
  ['counterparty.first_seen_days', /(?:days|calendar).*(?:first paid|first payment|first seen)|(?:first paid|first payment|first seen).*(?:days|calendar)/],
  ['counterparty.is_new', /(?:payee|counterparty).*(?:never paid|new)|never paid.*(?:payee|before)/],
  ['event.counterparty.first_seen', /(?:date|when).*(?:first paid|first payment)|first.seen date/],
  ['event.beneficiary.account_id', /account saved as a payee|(?:saved|added|beneficiary).*(?:account|identifier)|beneficiary.*account/],
  ['event.beneficiary.bank', /(?:saved|added|beneficiary).*bank/],
  ['event.beneficiary.name', /(?:saved|added|beneficiary).*(?:name|called)/],
  ['event.counterparty.account_id', /(?:payee|counterparty|recipient)(?:'s)? (?:account|identifier)/],
  ['event.counterparty.bank', /(?:payee|counterparty|recipient)(?:'s)? bank/],
  ['event.counterparty.name', /(?:payee|counterparty|recipient)(?:'s)? name/],
  ['event.merchant.category', /merchant.*(?:category|sells|kind|type)/],
  ['event.merchant.country', /merchant.*country|country.*merchant/],
  ['event.merchant.id', /merchant(?:'s)? (?:id|identity|identifier)|which merchant|the merchant is/],
  ['event.customer.account_age_days', /(?:days|long|age).*(?:account.*open|account.*old)|account.*(?:age|opened|old)/],
  ['event.customer.last_active_days', /(?:days|long).*(?:last active|inactive|dormant)|(?:last active|inactive|dormant).*(?:days|tonight)/],
  ['event.customer.avg_monthly_out', /(?:average|usual).*(?:monthly|per month).*(?:outgoing|spend|amount)|monthly outgoing (?:amount|average)/],
  ['event.customer.home_geo', /(?:home|usual).*(?:city|district|location|place)/],
  ['event.customer.age_band', /age band|customer.*aged|customer.*age|aged \d/],
  ['event.customer.segment', /segment|(?:elderly|salaried|student|business|expat|general) customers?|customer.*(?:elderly|salaried|student|business|expat|general)/],
  ['event.customer.id', /customer(?:'s)? (?:id|identifier|identity)|the customer is/],
  ['event.old_device_id', /(?:old|previous|before).*(?:device)|device.*before.*change/],
  ['event.new_device_id', /(?:new|after).*(?:device)|device.*after.*change/],
  ['event.device_id', /device (?:used|identifier|id)|device used|the device is/],
  ['event.agent_id', /(?:mfs|cash.out).*agent|agent(?:'s)? (?:id|identifier)|the agent is/],
  ['event.card_id', /card (?:used|identifier|id)|the card is/],
  ['event.entry_mode', /entry mode|how.*card.*used|(?:card|payment).*(?:online|point of sale|pos)/],
  ['event.biller_category', /(?:bill|biller).*category|kind of bill/],
  ['event.source_country', /where the remittance came from|(?:remittance|money).*(?:came|comes|sent|origin).*country|remittance.*country|source country/],
  ['event.source', /(?:who|employer|source).*(?:salary|paid)|salary.*(?:source|payer)/],
  ['event.success', /whether.*login|login.*(?:worked|success|successful)|log in.*success/],
  ['event.method', /(?:password|reset).*method|how.*password.*reset/],
  ['event.ref_seq', /(?:sequence|seq|number).*(?:earlier|referenced)|earlier event.*(?:number|sequence)|reference.*sequence/],
  ['event.verdict', /analyst.*verdict|verdict/],
  ['event.rail', /rail|sent (?:by|via|through)|(?:npsb|beftn|rtgs|internal transfer)/],
  ['event.memo', /memo|free text|text.*(?:customer|wrote)|customer.*wrote/],
  ['event.geo', /(?:where|place|location|city|district).*(?:event|made|payment)|event.*(?:place|location|city|district)/],
  ['event.account_id', /(?:own|source|sender).*account|customer(?:'s)? account (?:is|equals|identifier)|account (?:identifier|id)/],
  ['event.amount', /amount|(?:payment|transfer) (?:is|of) \d/],
  ['event.type', /event type|type of (?:event|payment)|kind of event|(?:it|this|event) (?:is|'s) (?:a |an )?(?:transfer|login|card payment|bill payment|mfs|salary|remittance)/],
]

export function eventTypesIn(text: string): string[] {
  const found: string[] = []
  for (const [type, names] of Object.entries(EVENT_NAMES)) {
    if (names.some((name) => text.includes(name))) found.push(type)
  }
  return found
}

function temporalFeature(text: string): string | undefined {
  if (!/latest|last|since|ago|elapsed|minutes.*passed/.test(text)) return undefined
  if (/memo/.test(text)) return /cash.out/.test(text) ? 'f.last_out_memo' : 'f.last_memo'
  if (/reset/.test(text) && /method/.test(text)) return 'f.last_reset_method'
  if (/device/.test(text) && /(?:new device|device.*(?:moved|changed) to)/.test(text) && !/minutes|ago|since/.test(text)) return 'f.new_device'
  if (/sim.*(?:swap|replace)|(?:swap|replace).*sim/.test(text)) return 'f.mins_since_sim_swap'
  if (/device.*chang|chang.*device/.test(text)) return 'f.mins_since_device_change'
  if (/password.*reset|reset.*password/.test(text)) return 'f.mins_since_reset'
  if (/log.?in|log in|logged in/.test(text)) {
    if (/fail|unsuccessful|equals false/.test(text)) return 'f.mins_since_fail'
    if (/success|worked|equals true/.test(text)) return 'f.mins_since_login'
  }
  if (/outgoing/.test(text) || eventTypesIn(text).filter((type) => ['TRANSFER','MFS_CASHOUT','CARD_TXN','BILL_PAY'].includes(type)).length === 4) return 'f.mins_since_out'
  return undefined
}

export function resolveFact(phrase: string): string {
  const text = phrase.toLowerCase().replace(/[’‘]/g, "'")
  // Window descriptions are semantic signatures. A non-published window remains unknown.
  const windowMatches = [...text.matchAll(/\b(?:in|during|past|last|preceding|previous)\s+(?:the\s+)?(\d+)\s*(?:-| )?minutes?\b/g)]
    .filter((match) => !/^\s+ago\b/.test(text.slice(match.index! + match[0].length)))
  const window = windowMatches.length ? Number(windowMatches.at(-1)![1]) : undefined
  if (window !== undefined) {
    const types = eventTypesIn(text)
    if (/outgoing/.test(text)) types.push(...['TRANSFER','MFS_CASHOUT','CARD_TXN','BILL_PAY'])
    const uniqueTypes = [...new Set(types)].sort()
    let operation = /largest|maximum|biggest|highest/.test(text) ? 'max'
      : /sum|total (?:amount|value|taka)|combined (?:amount|value)/.test(text) ? 'sum'
      : /different|distinct|unique/.test(text) ? 'distinct' : 'count'
    let key = /same device|this device|device has|device's/.test(text) ? 'device_id'
      : /same card|this card|card has|card's/.test(text) ? 'card_id'
      : /same payee|this payee|same recipient|payee account|to (?:the|this) payee/.test(text) ? 'counterparty.account_id'
      : /same customer|this customer|customer has|customer's|their .*log|customer .*log/.test(text) ? 'customer.id'
      : 'account_id'
    if (uniqueTypes.length === 1 && uniqueTypes[0] === 'CARD_TXN') key = 'card_id'
    if (/account.*(?:sent|made)|same account|from (?:this|the) account/.test(text)) key = 'account_id'
    const include = /(?:including|include|includes|counting|counts) (?:this|the current)|current event (?:also )?counts|this (?:one|event|payment) (?:also )?counts/.test(text)
      && !/(?:not|without|excluding) (?:counting |including )?(?:this|the current)|current event does not count/.test(text)
    const failed = /fail|unsuccessful|success equals false/.test(text)
    const newPayee = /never paid|new payee|first.seen.*(?:missing|null)/.test(text)
    const big = /(?:whose (?:event\.)?amount (?:is )?|cash.outs? of )(?:at least 10000|10000 (?:taka )?or more)/.test(text)
    const small = /(?:whose (?:event\.)?amount (?:is )?|payments? of )(?:at most 100|no more than 100|100 (?:taka )?or less)/.test(text)
    const candidates = Object.entries(FEATURE_DEFINITIONS).filter(([, definition]) => {
      if (definition.window !== window || definition.operation !== operation || definition.key !== key) return false
      if ([...definition.types].sort().join(',') !== uniqueTypes.join(',')) return false
      if (Boolean(definition.includeCurrent) !== include) return false
      if (definition.filter?.op === 'is_missing') return newPayee
      if (definition.filter?.op === 'gte') return big
      if (definition.filter?.op === 'lte') return small
      if (definition.filter?.op === 'eq') return failed
      return !failed && !newPayee && !big && !small
    })
    if (candidates.length === 1) return candidates[0][0]
    return 'unknown.' + text.replace(/[^a-z0-9]+/g, '_')
  }
  const temporal = temporalFeature(text)
  if (temporal) return temporal
  for (const [keyword, pattern] of fieldPatterns) if (pattern.test(text)) return keyword
  return 'unknown.' + text.replace(/[^a-z0-9]+/g, '_')
}

export function enumValue(text: string, fact: string): string | undefined {
  const word = text.toLowerCase().trim().replace(/^(?:a|an|the) /, '')
  if (fact === 'event.type') {
    for (const [type, names] of Object.entries(EVENT_NAMES)) if (names.some((name) => word === name || word === name + 's')) return type
  }
  if (fact === 'event.customer.segment') {
    const segment = /\b(student|salaried|business|elderly|general)\b/.exec(word)?.[1]
    if (segment) return segment.toUpperCase()
    if (/expat|expatriate/.test(word)) return 'EXPAT_FAMILY'
  }
  if (fact === 'event.customer.age_band') {
    if (/60\s*(?:\+|or more)|at least 60/.test(word)) return '60+'
    const range = /\b(18|26|36|46)\s*(?:-|to)\s*(25|35|45|59)\b/.exec(word)
    if (range) return range[1] + '-' + range[2]
  }
  if (fact === 'event.rail') {
    const rail = /\b(npsb|beftn|rtgs|internal)\b/.exec(word)?.[1]
    if (rail) return rail.toUpperCase()
    if (/within (?:this|the|same) bank/.test(word)) return 'INTERNAL'
  }
  if (fact === 'event.entry_mode') {
    if (/online/.test(word)) return 'ONLINE'
    if (/point.of.sale|\bpos\b/.test(word)) return 'POS'
  }
  if (fact === 'event.verdict') {
    if (/fraud/.test(word)) return 'FRAUD'
    if (/legit|legitimate/.test(word)) return 'LEGIT'
  }
  return undefined
}

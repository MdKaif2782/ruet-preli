import { FEATURE_DEFINITIONS } from '../features/index.ts'

export const EVENT_NAMES: Record<string, string[]> = {
  LOGIN: ['login', 'log in', 'log-in', 'logged in', 'logging in', 'sign in', 'signed in', 'sign-in'],
  DEVICE_CHANGE: ['device change', 'change of device'],
  SIM_SWAP: ['sim swap', 'sim replacement'],
  PASSWORD_RESET: ['password reset'],
  BENEFICIARY_ADD: ['beneficiary add', 'beneficiary addition', 'saved payee'],
  TRANSFER: ['transfer', 'sent money', 'sending money'],
  MFS_CASHOUT: ['mfs cash-out', 'mfs cash out', 'cash-out', 'cash out', 'cashout', 'cashed out'],
  CARD_TXN: ['card payment', 'card transaction', 'card purchase', 'card charge', 'payments on the card', 'payments on this card', 'charges on'],
  BILL_PAY: ['bill payment', 'bills', 'paid a bill', 'pay a bill'],
  SALARY_CREDIT: ['salary credit', 'salary payment'],
  REMITTANCE_IN: ['incoming remittance', 'remittance'],
  ANALYST_VERDICT: ['analyst verdict'],
}

const fieldPatterns: [string, RegExp][] = [
  ['txn.amount_pct_of_monthly_avg', /(?:percent|percentage|pct|100).*(?:monthly|average)|(?:monthly|average).*(?:percent|percentage)/],
  ['txn.geo_is_home', /(?:whether|same|matches|match|equals).*(?:home|usual).*(?:city|district|place|location|geo)|(?:home|usual).*(?:whether|matches|match|same)|(?:where|location|place|made|happen|geo|city|district|outside|away from|from (?:the|their)).*(?:in|at|is|from|outside|away from|than) (?:the )?(?:customer's|their|his|her) (?:own )?(?:home|usual)/],
  ['account.balance', /(?:available|spendable|remaining|current) balance|(?:could|can) still spend|balance (?:before|just before)|account(?:'s)? balance/],
  ['txn.hour', /(?:dhaka|bangladesh|local).*(?:hour|clock)|hour.*(?:dhaka|bangladesh|clock)|hour of (?:this|the) (?:event|transaction)|\bhour\b|o'clock/],
  ['counterparty.confirmed_fraud', /(?:payee|counterparty).*(?:confirmed|known).*(?:fraud)|(?:analyst|bank).*(?:confirmed|identified).*(?:payee|fraudster)/],
  ['counterparty.mins_since_beneficiary_add', /(?:minutes|ago|since|elapsed).*(?:beneficiary|added.*payee|saved.*payee)|(?:beneficiary|added.*payee|saved.*payee).*(?:minutes|ago|elapsed)/],
  ['counterparty.first_seen_days', /(?:days?|calendar).*(?:first paid|first payment|first seen|first sent)|(?:first paid|first payment|first seen|first sent).*(?:days?\b|calendar)/],
  ['counterparty.is_new', /(?:payee|counterparty|recipient).*(?:never (?:been )?paid|new|paid before|already paid|previously paid|sent (?:money )?(?:to )?before)|(?:never|already|previously|has|have|had) (?:\w+ )?paid.*(?:payee|recipient|before)|paid (?:the|this) payee before/],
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
  ['event.customer.account_age_days', /(?:days|long|age).*(?:account.*open|account.*old)|account.*(?:age|opened|old|\bopen\b)/],
  ['event.customer.last_active_days', /(?:days|long).*(?:last active|inactive|dormant)|(?:last active|inactive|dormant).*(?:days|tonight)/],
  ['event.customer.avg_monthly_out', /(?:average|usual).*(?:monthly|per month).*(?:outgoing|spend|amount)|monthly outgoing (?:amount|average)/],
  ['event.customer.home_geo', /(?:home|usual).*(?:city|district|location|place)/],
  ['event.customer.age_band', /age band|customer.*aged|customer.*age|aged \d/],
  ['event.customer.segment', /segment|(?:elderly|salaried|student|business|expat|general) customers?|customer.*(?:elderly|salaried|student|business|expat|general)/],
  ['event.customer.id', /customer(?:'s)? (?:id|identifier|identity)|the customer is/],
  ['event.old_device_id', /(?:old|previous|before).*(?:device)|device.*before.*change/],
  ['event.new_device_id', /(?:new|after).*(?:device)|device.*after.*change/],
  ['event.device_id', /device (?:used|identifier|id)|device used|the device is|(?:from|on|using) (?:the )?device zq/],
  ['event.agent_id', /(?:mfs|cash.out).*agent|agent(?:'s)? (?:id|identifier)|the agent is/],
  ['event.entry_mode', /entry mode|how.*card.*used|(?:card|payment).*(?:online|point of sale|pos)/],
  ['event.card_id', /card (?:used|identifier|id)|the card is/],
  ['event.biller_category', /(?:bill|biller).*(?:category|kind|type)|kind of bill|bill (?:being )?paid (?:is )?for|bill is for|bill (?:is )?(?:an? )?zq/],
  ['event.source_country', /where the remittance came from|remittance (?:came|comes|was sent|is sent|arrived) from|(?:remittance|money).*(?:came|comes|sent|origin).*country|remittance.*country|source country/],
  ['event.source', /(?:who|employer|source).*(?:salary|paid)|salary.*(?:source|payer|paid by|came from|comes from|from)/],
  ['event.success', /whether.*(?:login|log in)|(?:login|log.in|sign.in) (?:attempt )?(?:worked|did not work|didn't work|failed|was unsuccessful|was successful|succeeded|did not succeed|didn't succeed|is successful|is unsuccessful)|login.*success|log in.*success/],
  ['event.method', /(?:password|reset).*method|how.*password.*reset/],
  ['event.ref_seq', /(?:sequence|seq|number).*(?:earlier|referenced)|earlier event.*(?:number|sequence)|reference.*sequence/],
  ['event.verdict', /^(?!.*(?:event type|type of (?:the |this )?event|kind of event)).*(?:analyst.*verdict|verdict)/],
  ['event.rail', /rail|sent (?:by|via|through)|(?:npsb|beftn|rtgs|internal transfer)/],
  ['event.memo', /memo|free text|text.*(?:customer|wrote)|customer.*wrote/],
  ['event.geo', /(?:where|place|location|city|district).*(?:event|made|payment)|event.*(?:place|location|city|district)|(?:made|happened|done|took place|cashed out|logged in) in zq|(?:transfer|cash.out|login|payment) (?:was |is )?(?:made |done )?(?:in|from) zq/],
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
  if (!/latest|last|most recent|since|ago|elapsed|minutes.*passed/.test(text)) return undefined
  if (/memo/.test(text)) return /cash.out/.test(text) ? 'f.last_out_memo' : 'f.last_memo'
  if (/reset/.test(text) && /method|\bhow\b|\bvia\b|\bthrough\b|done by|\bby zq\d+z|\bby (?:sms|call)/.test(text) && !/minutes|\bago\b/.test(text)) return 'f.last_reset_method'
  if (/device/.test(text) && /(?:new device|device.*(?:moved|changed) to)/.test(text) && !/minutes|ago|since/.test(text)) return 'f.new_device'
  if (/sim.*(?:swap|replace)|(?:swap|replace).*sim/.test(text)) return 'f.mins_since_sim_swap'
  if (/device.*chang|chang.*device/.test(text)) return 'f.mins_since_device_change'
  if (/password.*reset|reset.*password/.test(text)) return 'f.mins_since_reset'
  if (/log.?in|log in|logged in|signed in|sign.?in/.test(text)) {
    if (/fail|unsuccessful|equals false|did not (?:work|succeed)/.test(text)) return 'f.mins_since_fail'
    if (/success|worked|equals true|logged in|signed in/.test(text)) return 'f.mins_since_login'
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
    let operation = /largest|maximum|biggest|highest|max\b/.test(text) ? 'max'
      : /\bsum\b|summed|total (?:of|amount|value|taka|sent|paid)|combined (?:amount|value|total)|how much|added up|in total|totall?ing/.test(text) && !/total number/.test(text) ? 'sum'
      : /different|distinct|unique|separate/.test(text) ? 'distinct' : 'count'
    let key = /same device|this device|that device|device has|device's|on (?:the|this) device/.test(text) ? 'device_id'
      : /same card|this card|that card|card has|card's|on (?:the|this) card/.test(text) ? 'card_id'
      : /same payee|this payee|that payee|same recipient|this recipient|payee account|payee's account|to (?:the|this) payee|same counterparty|this counterparty/.test(text) ? 'counterparty.account_id'
      : /same customer|this customer|that customer|customer has|customer's|their .*log|customer .*log|customer (?:had|made|failed|tried|used|logged|cashed|took)/.test(text) ? 'customer.id'
      : 'account_id'
    if (/account.*(?:sent|made|paid)|same account|(?:from|of|on|by) (?:this|the|that) account/.test(text) && key !== 'counterparty.account_id') key = 'account_id'
    if (types.length === 0 && key === 'card_id') types.push('CARD_TXN')
    if (types.length === 0 && key === 'counterparty.account_id') types.push('TRANSFER')
    if (key === 'counterparty.account_id' && /accounts?|senders?|payers?|sources?/.test(text) && operation === 'count') operation = 'distinct'
    const uniqueTypes = [...new Set(types)].sort()
    const excluded = /(?:not|without|excluding|except) (?:counting |including )?(?:this|the current|the present)|current (?:event|one) does not count|(?:this|the current) (?:one|event|transfer|payment|cash-out|card payment|bill payment|login) (?:is |being )?(?:not included|excluded|not counted|does not count)/.test(text)
    const include = !excluded && /(?:including|include|includes|included|counting|counts|plus|with) (?:this|the current|the present)|current (?:event|one) (?:also )?counts|(?:this|the current) (?:one|event|payment|transfer|cash-out|card payment|bill payment|login) (?:is |being )?(?:also )?(?:included|counted|counts)/.test(text)
    const failed = /fail|unsuccessful|success equals false|did not (?:work|succeed)/.test(text)
    const newPayee = /never (?:been )?paid|new payee|payees? (?:they|it|the customer|this customer) (?:had|has) never|first.seen.*(?:missing|null)/.test(text)
    const big = /(?:whose (?:event\.)?amount (?:is )?|with an amount (?:of )?|(?:cash.outs?|transfers?|payments?) (?:each )?of |worth )(?:at least 10000|10000 (?:taka )?or more)/.test(text)
    const small = /(?:whose (?:event\.)?amount (?:is )?|with an amount (?:of )?|(?:card )?payments? (?:each )?of |charges? of |worth )(?:at most 100|no more than 100|100 (?:taka )?or less)/.test(text)
    const filterMatches = (definition: typeof FEATURE_DEFINITIONS[string]) => {
      if (definition.filter?.op === 'is_missing') return newPayee
      if (definition.filter?.op === 'gte') return big
      if (definition.filter?.op === 'lte') return small
      if (definition.filter?.op === 'eq') return failed
      return !failed && !newPayee && !big && !small
    }
    // Window, event kinds, operation and filter identify a row. The key and whether the
    // current event counts disambiguate rows that share them; they are relaxed only
    // when exactly one row of the table remains.
    const base = Object.entries(FEATURE_DEFINITIONS).filter(([, definition]) =>
      definition.window === window && definition.operation === operation
      && [...definition.types].sort().join(',') === uniqueTypes.join(',') && filterMatches(definition))
    const exact = base.filter(([, definition]) => definition.key === key && Boolean(definition.includeCurrent) === include)
    if (exact.length === 1) return exact[0][0]
    const byKey = base.filter(([, definition]) => definition.key === key)
    if (byKey.length === 1 && !(excluded && byKey[0][1].includeCurrent) && !(include && !byKey[0][1].includeCurrent)) return byKey[0][0]
    const byInclude = base.filter(([, definition]) => Boolean(definition.includeCurrent) === include)
    if (byInclude.length === 1) return byInclude[0][0]
    if (base.length === 1 && !(excluded && base[0][1].includeCurrent) && !(include && !base[0][1].includeCurrent)) return base[0][0]
    return 'unknown.' + text.replace(/[^a-z0-9]+/g, '_')
  }
  const kind = /^(?:it'?s|it is|this is|the event is|this event is|the event type is|the type of (?:the |this )?event is)\s+(?:a |an )?(.+)$/.exec(text.trim())
  if (kind && enumValue(kind[1], 'event.type')) return 'event.type'
  const temporal = temporalFeature(text)
  if (temporal) return temporal
  for (const [keyword, pattern] of fieldPatterns) if (pattern.test(text)) return keyword
  return 'unknown.' + text.replace(/[^a-z0-9]+/g, '_')
}

export function enumValue(text: string, fact: string): string | undefined {
  const word = text.toLowerCase().trim().replace(/^(?:a|an|the) /, '')
  if (fact === 'event.type') {
    for (const [type, names] of Object.entries(EVENT_NAMES)) if (names.some((name) => word === name || word === name + 's')) return type
    for (const [type, names] of Object.entries(EVENT_NAMES)) if (names.some((name) => word === 'incoming ' + name || word === name.replace(/^incoming /, ''))) return type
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

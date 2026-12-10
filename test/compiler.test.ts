import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { compileRule, compileRuleset } from '../src/compiler/index.ts'
import { compare, compareRuleIds, evaluateCondition, evaluateRules, referencedFacts } from '../src/rules/index.ts'
import { FEATURE_DEFINITIONS, EVENT_FACTS } from '../src/features/index.ts'
import type { Condition, Operator, SpokenRuleset } from '../src/compiler/types.ts'

function rule(condition: string, outcome = "decline it as an account takeover and don't check any further rules") {
  return compileRule({ id: 'R', priority: 1, enabled: true, text: `If ${condition}, then ${outcome}.` })
}
const leaf = (fact: string, op: Operator, value: unknown): Condition => ({ fact, op, value })
function set(texts: string[]): SpokenRuleset {
  return { version: 'test', default: { decision: 'APPROVE', reason: 'NONE' }, rules: texts.map((text, priority) => ({ id: 'R'+priority, enabled: true, priority, text })) }
}

describe('published Night 0 compiler examples', () => {
  it('compiles both equivalent wordings into the exact published AST', () => {
    const fixture = JSON.parse(readFileSync('specs/Night_Watch_Night_0.json', 'utf8'))
    const initial = compileRuleset(fixture.deliveries[0].event.config.rules)
    const updated = compileRuleset(fixture.deliveries[4].event.rules)
    expect(initial.rules[0]).toEqual(updated.rules[0])
    expect(initial.rules[0].when).toEqual({ all: [
      leaf('f.mins_since_sim_swap', 'lte', 60),
      leaf('counterparty.is_new', 'eq', true),
      { any: [leaf('event.amount', 'gte', 50000), leaf('f.out_count_10m', 'gte', 1)] },
    ] })
    expect(updated.rules[1].when).toEqual({ all: [
      leaf('f.failed_logins_45m','gte',2), leaf('f.mins_since_sim_swap','lte',60),
    ] })
  })
})

describe('comparison operators and values', () => {
  it.each([
    ['the amount is at least 5000000000', 'gte', 5000000000],
    ['the amount is 500 Taka or more', 'gte', 500],
    ['the amount is no more than 500', 'lte', 500],
    ['the amount is 500 Taka or less', 'lte', 500],
    ['the amount is more than 500', 'gt', 500],
    ['the amount is less than -5', 'lt', -5],
    ['the amount equals the string "7000"', 'eq', '7000'],
    ['the amount is not equal to the number 1', 'neq', 1],
    ['the amount is something other than 5', 'neq', 5],
    ['the amount is missing or null', 'is_missing', null],
    ['the amount is one of these: 2, 4 and 6', 'in', [2,4,6]],
    ['the amount is none of these: 2, 4 and 6', 'not_in', [2,4,6]],
    ['the amount is one of an empty list of values, which is never true', 'in', []],
    ['the amount is none of an empty list of values, which is always true', 'not_in', []],
  ] as const)('%s', (text, op, value) => {
    expect(rule(text).when).toEqual(leaf('event.amount',op,value))
  })
  it('preserves every quoted string byte and does not interpret connectors in values', () => {
    expect(rule('the memo contains any of these, ignoring case: "টাকা AND or", "  Cash  ", ""').when)
      .toEqual(leaf('event.memo','contains_any',['টাকা AND or','  Cash  ','']))
    expect(rule('the memo equals "approve it as card testing and keep checking the rest"').then.reason).toBe('ACCOUNT_TAKEOVER')
  })
  it('keeps missing unknown facts and undefined windows', () => {
    const unknown = rule('the customer risk score is missing or null').when
    expect('fact' in unknown && unknown.fact.startsWith('unknown.')).toBe(true)
    expect(evaluateCondition(unknown, {})).toBe(true)
    const window = rule('the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 17 minutes before this event is at least 2').when
    expect('fact' in window && window.fact.startsWith('unknown.')).toBe(true)
  })
  it.each([
    ['the customer is elderly','event.customer.segment','ELDERLY'],
    ['the customer is aged 60 or more','event.customer.age_band','60+'],
    ['it is a transfer','event.type','TRANSFER'],
    ['the transfer is sent by RTGS','event.rail','RTGS'],
    ['the card payment is online','event.entry_mode','ONLINE'],
    ['the analyst verdict is legitimate','event.verdict','LEGIT'],
    ['whether the payee is new equals the number 1','counterparty.is_new',1],
  ])('translates %s', (text, fact, value) => {
    expect(rule(text as string).when).toEqual(leaf(fact as string, 'eq', value))
  })
})

describe('event fields and built-in paraphrases', () => {
  for (const [name, description] of Object.entries(EVENT_FACTS)) {
    it(name, () => {
      expect(rule(description + ' is missing or null').when).toEqual(leaf(name,'is_missing',null))
    })
  }
  it.each([
    ['what the customer could still spend just before this event', 'account.balance'],
    ['the hour a clock in Dhaka showed when the event happened', 'txn.hour'],
    ["whether the payment location matches the customer's home city", 'txn.geo_is_home'],
    ["the amount as a percentage of the customer's average monthly outgoing amount", 'txn.amount_pct_of_monthly_avg'],
    ['whether the payee is new', 'counterparty.is_new'],
    ['how many calendar days ago this customer first paid this payee', 'counterparty.first_seen_days'],
    ['whether the analysts have confirmed this payee as a fraudster', 'counterparty.confirmed_fraud'],
    ['full minutes since this customer last added this payee as a beneficiary', 'counterparty.mins_since_beneficiary_add'],
  ])('%s', (phrase, fact) => {
    expect(rule(phrase + ' is missing or null').when).toEqual(leaf(fact,'is_missing',null))
  })
  it('protects published enum lists from logical splitting', () => {
    expect(rule('the transfer rail is one of RTGS, NPSB and BEFTN').when).toEqual(leaf('event.rail','in',['RTGS','NPSB','BEFTN']))
    expect(rule('the customer segment is none of elderly and student').when).toEqual(leaf('event.customer.segment','not_in',['ELDERLY','STUDENT']))
    expect(rule('the event type is one of transfer, card payment or bill payment').when).toEqual(leaf('event.type','in',['TRANSFER','CARD_TXN','BILL_PAY']))
  })
})

describe('nested condition grammar', () => {
  it('respects nested both and either and negation', () => {
    expect(rule('both the amount is more than 100 and either the memo equals "A" or it is not the case that the merchant category is missing or null').when)
      .toEqual({all:[leaf('event.amount','gt',100),{any:[
        leaf('event.memo','eq','A'),{not:leaf('event.merchant.category','is_missing',null)},
      ]}]})
  })
  it('negates a whole explicit group', () => {
    expect(rule('it is not the case that both the amount is at least 10 and the amount is less than 20').when)
      .toEqual({not:{all:[leaf('event.amount','gte',10),leaf('event.amount','lt',20)]}})
  })
  it('supports spoken lists and empty groups', () => {
    expect(rule('all of these: the amount is at least 10; the memo equals "x"; it is a transfer').when)
      .toEqual({all:[leaf('event.amount','gte',10),leaf('event.memo','eq','x'),leaf('event.type','eq','TRANSFER')]})
    expect(rule('any one of these: the amount is at least 10; the memo equals "x"').when)
      .toEqual({any:[leaf('event.amount','gte',10),leaf('event.memo','eq','x')]})
    expect(rule('all of an empty list of conditions are met, which is always true').when).toEqual({all:[]})
    expect(rule('any of an empty list of conditions are met, which is never true').when).toEqual({any:[]})
  })
})

describe('every historical feature has a semantic phrase', () => {
  const types: Record<string,string> = {
    LOGIN:'logins', TRANSFER:'transfers', MFS_CASHOUT:'MFS cash-outs', CARD_TXN:'card payments',
    BILL_PAY:'bill payments', PASSWORD_RESET:'password resets', DEVICE_CHANGE:'device changes', SIM_SWAP:'SIM swaps',
  }
  const keys: Record<string,string> = {account_id:'account','customer.id':'customer',card_id:'card',device_id:'device','counterparty.account_id':'payee account'}
  for (const [name, definition] of Object.entries(FEATURE_DEFINITIONS)) {
    it(name, () => {
      let phrase: string
      if (definition.window !== undefined) {
        const operation = {count:'number',sum:'sum of amounts',max:'largest amount',distinct:'number of different values'}[definition.operation as 'count']
        const eventNames = definition.types.map((type)=>types[type]).join(' or ')
        const filter = definition.filter?.op === 'eq' ? ' whose success equals false'
          : definition.filter?.op === 'gte' ? ' whose amount is at least 10000'
          : definition.filter?.op === 'lte' ? ' whose amount is no more than 100'
          : definition.filter?.op === 'is_missing' ? ' to new payees' : ''
        phrase = `the ${operation} among earlier ${eventNames} of the same ${keys[definition.key]}${filter} in the ${definition.window} minutes before this event`
        if (definition.includeCurrent) phrase += ' including this event'
      } else {
        const temporal: Record<string,string> = {
          'f.last_memo':'the memo of the latest earlier transfer from the same account',
          'f.last_out_memo':'the memo of the latest earlier transfer or MFS cash-out from the same account',
          'f.last_reset_method':"the method of the customer's latest password reset",
          'f.new_device':"the new device from the customer's latest device change",
          'f.mins_since_device_change':"the minutes since the customer's latest device change",
          'f.mins_since_fail':"the minutes since the customer's latest failed login",
          'f.mins_since_login':"the minutes since the customer's latest successful login",
          'f.mins_since_out':'the minutes since the latest outgoing payment (a transfer, MFS cash-out, card payment or bill payment)',
          'f.mins_since_reset':"the minutes since the customer's latest password reset",
          'f.mins_since_sim_swap':"the minutes since the customer's latest SIM swap",
        }
        phrase = temporal[name]
      }
      const condition = rule(phrase + ' is missing or null').when
      expect(condition).toEqual(leaf(name,'is_missing',null))
      expect(rule(phrase + ' is at least 3').when).toEqual(leaf(name,'gte',3))
    })
  }
})

describe('strict evaluator', () => {
  it.each(['eq','neq','gt','gte','lt','lte','in','not_in','contains_any'] as Operator[])('%s rejects absent facts', (op) => {
    expect(compare(undefined,op,1)).toBe(false)
    expect(compare(null,op,1)).toBe(false)
  })
  it('rejects wrong scalar types and keeps strict equality', () => {
    expect(compare(true,'eq',1)).toBe(false)
    expect(compare(true,'neq',1)).toBe(false)
    expect(compare('1','gt',0)).toBe(false)
    expect(compare(1,'in',[true,'1'])).toBe(false)
    expect(compare(1,'not_in',[true,'1'])).toBe(true)
    expect(compare(' A ','eq','A')).toBe(false)
    expect(compare('A','eq','a')).toBe(false)
  })
  it('handles Unicode NFC, case folding, empty lists and negation', () => {
    expect(compare('CAFÉ টাকা','contains_any',['cafe\u0301'])).toBe(true)
    expect(compare('','contains_any',[''])).toBe(true)
    expect(compare('x','contains_any',[])).toBe(false)
    expect(compare('x','in',[])).toBe(false)
    expect(compare('x','not_in',[])).toBe(true)
    expect(evaluateCondition({all:[]},{})).toBe(true)
    expect(evaluateCondition({any:[]},{})).toBe(false)
    expect(evaluateCondition({not:leaf('unknown','neq',1)},{})).toBe(true)
  })
  it('evaluates exact integer boundaries beyond 32 bits', () => {
    expect(compare(5000000000,'gt',5000000000)).toBe(false)
    expect(compare(5000000000,'gte',5000000000)).toBe(true)
    expect(compare(5000000000,'lt',5000000000)).toBe(false)
    expect(compare(5000000000,'lte',5000000000)).toBe(true)
  })
  it('orders supplementary Unicode by code point', () => {
    expect(compareRuleIds('\uE000','😀')).toBeLessThan(0)
    expect(compareRuleIds('a','aa')).toBeLessThan(0)
  })
  it('honors enabled, priority, matching stop and gathers all referenced facts', () => {
    const compiled = compileRuleset(set([
      "If the amount is more than 10, then decline it as mule activity and don't check any further rules.",
      "If the amount is at least 1, then hold it as card testing and keep checking the rest.",
      "If the available balance is at least 5, then decline it as an account takeover and freeze the account and don't check any further rules.",
      "If the customer's latest SIM swap was 10 minutes ago or less, then hold it as mule activity and keep checking the rest.",
    ]))
    expect(referencedFacts(compiled)).toEqual(['event.amount','account.balance','f.mins_since_sim_swap'])
    const result = evaluateRules(compiled,{'event.amount':5,'account.balance':5,'f.mins_since_sim_swap':0})
    expect(result).toEqual({decision:'DECLINE',reason_codes:['CARD_TESTING','ACCOUNT_TAKEOVER'],matched_rules:['R1','R2'],freeze:true})
    compiled.rules[2].enabled = false
    expect(evaluateRules(compiled,{'event.amount':5,'account.balance':5}).decision).toBe('HOLD')
  })
  it('returns independent cached AST copies', () => {
    const input = set(["If the amount is at least 1, then approve it with no fraud reason and keep checking the rest."])
    const first = compileRuleset(input)
    first.rules[0].enabled = false
    expect(compileRuleset(input).rules[0].enabled).toBe(true)
  })
})

describe('feature thresholds are distinct from historical filters', () => {
  it.each([100,10000])('retains an unfiltered outgoing sum with threshold %s', (value) => {
    const phrase = 'the sum of amounts among earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this event'
    expect(rule(phrase + ' is at least ' + value).when).toEqual(leaf('f.out_sum_30m','gte',value))
  })
  it('extracts a threshold before the filtered feature phrase', () => {
    expect(rule('there are at least 3 earlier transfers or MFS cash-outs on the same device whose amount is at least 10000 in the 60 minutes before this event').when)
      .toEqual(leaf('f.dev_big_60m','gte',3))
  })
  it('handles a feature filter that uses equality', () => {
    expect(rule('the number of earlier logins of the same device whose success equals false in the 30 minutes before this event is at least 2').when)
      .toEqual(leaf('f.dev_fail_30m','gte',2))
  })
})

describe('independent desk paraphrases', () => {
  it.each([
    ["the customer last swapped their SIM 15 minutes ago or less", 'f.mins_since_sim_swap', 'lte', 15],
    ["the customer last changed devices 5 minutes ago or less", 'f.mins_since_device_change', 'lte', 5],
    ["the customer last reset their password 7 minutes ago or less", 'f.mins_since_reset', 'lte', 7],
    ["the customer last successfully logged in 12 minutes ago or less", 'f.mins_since_login', 'lte', 12],
    ["the customer last failed to log in 13 minutes ago or less", 'f.mins_since_fail', 'lte', 13],
    ["the customer has failed to log in at least 3 times in the past 30 minutes", 'f.failed_logins_30m', 'gte', 3],
    ["there were at least 4 failed logins on this device in the last 30 minutes", 'f.dev_fail_30m', 'gte', 4],
    ["this account has made 3 or more bill payments during the preceding 20 minutes", 'f.bills_20m', 'gte', 3],
    ["the largest earlier card payment on this card in the previous 30 minutes is more than 900", 'f.card_max_30m', 'gt', 900],
    ["the total amount of earlier transfers or logins by the same customer during the last 60 minutes is at least 800", 'f.cust_amt_60m', 'gte', 800],
    ["the number of distinct customers using the same device for logins or transfers in the last 60 minutes is at least 3", 'f.dev_people_60m', 'gte', 3],
    ["the number of different devices this customer used for logins in the last 60 minutes is more than 2", 'f.devices_60m', 'gt', 2],
    ["the number of different source accounts transferring to this payee in the last 60 minutes is at least 2", 'f.payers_60m', 'gte', 2],
    ["the number of different source accounts transferring to this payee in the last 15 minutes including this transfer is at least 2", 'f.senders_15m', 'gte', 2],
    ["the memo on this account's latest transfer equals \"Cash\"", 'f.last_memo', 'eq', 'Cash'],
    ["the method of the customer's latest password reset equals \"CALL_CENTER\"", 'f.last_reset_method', 'eq', 'CALL_CENTER'],
    ["the new device from this customer's latest device change equals \"D-new\"", 'f.new_device', 'eq', 'D-new'],
    ["the customer has never paid this payee before", 'counterparty.is_new', 'eq', true],
    ["the payee has been confirmed as a fraudster by the analysts", 'counterparty.confirmed_fraud', 'eq', true],
    ["the number of calendar days since this customer first paid the payee is less than 7", 'counterparty.first_seen_days', 'lt', 7],
  ] as const)('%s', (text, fact, op, value) => {
    expect(rule(text).when).toEqual(leaf(fact,op,value))
  })
  it('supports outcome first with continuation in a separate sentence', () => {
    const actual = compileRule({id:'R',priority:0,enabled:true,text:'Hold it for the analysts as a social engineering scam when both the customer is elderly and the amount is at least 10000 Taka. Once that matches, keep checking the rest.'})
    expect(actual.when).toEqual({all:[leaf('event.customer.segment','eq','ELDERLY'),leaf('event.amount','gte',10000)]})
    expect(actual.then).toEqual({decision:'HOLD',reason:'SOCIAL_ENGINEERING_SCAM',freeze:false})
    expect(actual.stop).toBe(false)
  })
  it('supports five levels of explicitly paired nesting', () => {
    const actual = rule('both the amount is at least 1 and either the memo equals "a" or both the amount is less than 10 and either the memo equals "b" or both the amount is at least 2 and the memo equals "c"').when
    expect(evaluateCondition(actual, {'event.amount':5,'event.memo':'c'})).toBe(true)
    expect(evaluateCondition(actual, {'event.amount':10,'event.memo':'c'})).toBe(false)
  })
})

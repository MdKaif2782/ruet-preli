import { describe, expect, it } from 'vitest'
import { initialState, processEvent, type SessionState } from '../src/ledger/index.ts'
import type { CompiledRuleset } from '../src/compiler/types.ts'

function setup(): SessionState {
  return initialState({ config: {
    hold_capacity_per_hour: 1,
    accounts: [
      { account_id: 'A-1', customer_id: 'C-1', balance: 1000 },
      { account_id: 'A-2', customer_id: 'C-2', balance: 500 },
    ],
    rules: { version: 'v1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
  } })
}
function money(seq: number, amount = 100, overrides: Record<string, any> = {}) {
  return {
    seq, type: 'TRANSFER', account_id: 'A-1', amount, rail: 'NPSB',
    ts: `2026-12-10T23:00:${String(seq).padStart(2, '0')}+06:00`,
    customer: { id: 'C-1', avg_monthly_out: 1000 },
    counterparty: { account_id: 'A-2', first_seen: null }, ...overrides,
  }
}
function setDecision(state: SessionState, decision: 'HOLD' | 'DECLINE' | 'APPROVE', freeze = false) {
  state.ruleset = {
    version: 'v1', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'r', priority: 1, enabled: true, when: { all: [] }, then: { decision, reason: 'ACCOUNT_TAKEOVER', freeze }, stop: true }],
  } as CompiledRuleset
}
function verdict(state: SessionState, seq: number, ref_seq: number, verdict: 'FRAUD' | 'LEGIT') {
  return processEvent(state, { seq, type: 'ANALYST_VERDICT', ref_seq, verdict })
}

describe('bank pipeline', () => {
  it('credits incoming money to frozen accounts without evaluating rules', () => {
    const state = setup()
    state.frozen.push('A-1')
    setDecision(state, 'DECLINE', true)
    for (const type of ['SALARY_CREDIT', 'REMITTANCE_IN']) {
      const response = processEvent(state, money(2, 100, { type })).body
      expect(response.decision).toBe('APPROVE')
      expect(response.reason_codes).toEqual(['NONE'])
      expect(response.matched_rules).toEqual([])
      expect(response.facts).toEqual({})
    }
    expect(state.balances['A-1']).toBe(1200)
  })
  it('applies frozen before funds and funds before rules', () => {
    const state = setup()
    setDecision(state, 'HOLD')
    expect(processEvent(state, money(2, 1001)).body.reason_codes).toEqual(['INSUFFICIENT_FUNDS'])
    state.frozen.push('A-1')
    const result = processEvent(state, money(3, 1001)).body
    expect(result.reason_codes).toEqual(['ACCOUNT_FROZEN'])
    expect(result.actions).toEqual([])
    expect(result.matched_rules).toEqual([])
    expect(state.balances['A-1']).toBe(1000)
    expect(state.history).toHaveLength(2)
  })
  it('approves exact available funds and prevents subsequent spending', () => {
    const state = setup()
    expect(processEvent(state, money(2, 1000)).body.balance_after).toBe(0)
    expect(processEvent(state, money(3, 1)).body.decision).toBe('DECLINE')
  })
  it('approves outgoing events of all four kinds and stores their history', () => {
    const state = setup()
    for (const [index, type] of ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'].entries()) {
      expect(processEvent(state, money(index + 2, 100, { type })).body.decision).toBe('APPROVE')
    }
    expect(state.balances['A-1']).toBe(600)
    expect(state.history).toHaveLength(4)
  })
  it('credits internal receivers only after approval or a LEGIT capture', () => {
    const state = setup()
    processEvent(state, money(2, 100, { rail: 'INTERNAL' }))
    expect(state.balances).toEqual({ 'A-1': 900, 'A-2': 600 })
    setDecision(state, 'HOLD')
    processEvent(state, money(3, 200, { rail: 'INTERNAL' }))
    expect(state.balances).toEqual({ 'A-1': 700, 'A-2': 600 })
    verdict(state, 4, 3, 'LEGIT')
    expect(state.balances).toEqual({ 'A-1': 700, 'A-2': 800 })
    verdict(state, 5, 3, 'LEGIT')
    expect(state.balances).toEqual({ 'A-1': 700, 'A-2': 800 })
  })
  it('releases FRAUD holds once and confirms fraudulent transfer payees', () => {
    const state = setup()
    setDecision(state, 'HOLD')
    processEvent(state, money(2, 300))
    verdict(state, 3, 2, 'FRAUD')
    verdict(state, 4, 2, 'FRAUD')
    expect(state.balances['A-1']).toBe(1000)
    expect(state.confirmedFraud).toEqual(['A-2'])
    expect(state.holds).toEqual({})
    expect(state.holdsPerHour['2026-12-10T23']).toBe(1)
  })
  it('confirms fraud even when the referenced transfer was declined', () => {
    const state = setup()
    setDecision(state, 'DECLINE')
    processEvent(state, money(2, 300))
    verdict(state, 3, 2, 'FRAUD')
    expect(state.confirmedFraud).toEqual(['A-2'])
    expect(state.balances['A-1']).toBe(1000)
  })
  it('ignores verdicts for absent and nonmoney references', () => {
    const state = setup()
    processEvent(state, { seq: 2, type: 'LOGIN' })
    verdict(state, 3, 100, 'FRAUD')
    verdict(state, 4, 2, 'LEGIT')
    expect(state.balances).toEqual({ 'A-1': 1000, 'A-2': 500 })
  })
  it('exhausts hourly capacity without recovering it after verdict and resets at midnight', () => {
    const state = setup()
    setDecision(state, 'HOLD')
    processEvent(state, money(2))
    verdict(state, 3, 2, 'FRAUD')
    const overflow = processEvent(state, money(4)).body
    expect(overflow.decision).toBe('APPROVE')
    expect(overflow.reason_codes).toEqual(['HOLD_CAPACITY_EXCEEDED'])
    expect(overflow.matched_rules).toEqual(['r'])
    expect(processEvent(state, money(5, 100, { ts: '2026-12-11T00:00:00+06:00' })).body.decision).toBe('HOLD')
    expect(state.holdsPerHour).toEqual({ '2026-12-10T23': 1, '2026-12-11T00': 1 })
  })
  it('freezes when a matching decline rule requests it and declines subsequent outflows', () => {
    const state = setup()
    setDecision(state, 'DECLINE', true)
    expect(processEvent(state, money(2)).body.actions).toEqual([{ type: 'FREEZE', account_id: 'A-1' }])
    state.ruleset.rules = []
    expect(processEvent(state, money(3)).body.reason_codes).toEqual(['ACCOUNT_FROZEN'])
    expect(state.frozen).toEqual(['A-1'])
  })
  it('computes every enabled reference before short-circuiting and omits event fields', () => {
    const state = setup()
    setDecision(state, 'DECLINE')
    state.ruleset.rules.push({
      id: 'later', enabled: true, priority: 2, when: { all: [
        { fact: 'f.out_count_10m', op: 'gte', value: 1 },
        { fact: 'account.balance', op: 'gte', value: 1 },
        { fact: 'event.amount', op: 'gte', value: 1 },
      ] }, then: { decision: 'HOLD', reason: 'NONE', freeze: false }, stop: false,
    })
    const response = processEvent(state, money(2)).body
    expect(response.matched_rules).toEqual(['r'])
    expect(response.facts).toEqual({ 'f.out_count_10m': 0, 'account.balance': 1000 })
  })
  it('keeps prior rules after failed updates and stores compilation failures in history', () => {
    const state = setup()
    setDecision(state, 'DECLINE')
    const rules = structuredClone(state.ruleset)
    const response = processEvent(state, { seq: 2, type: 'RULES_UPDATE', rules: {
      version: 'bad', default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'bad', priority: 1, enabled: true, text: 'unparseable' }],
    } })
    expect(response).toEqual({ status: 422, body: { error: 'COMPILATION_FAILED' } })
    expect(state.ruleset).toEqual(rules)
    expect(state.history).toHaveLength(1)
  })
  it('initial compilation failure retains configured accounts and default', () => {
    const event = { seq: 1, type: 'SESSION_START', config: {
      ...setup().config, rules: {
        version: 'bad', default: { decision: 'HOLD', reason: 'NONE' },
        rules: [{ id: 'bad', priority: 1, enabled: true, text: 'unparseable' }],
      },
    } }
    const state = initialState(event)
    expect(processEvent(state, event).status).toBe(422)
    expect(processEvent(state, money(2)).body.decision).toBe('HOLD')
  })
  it('survives JSON persistence and remains isolated across sessions', () => {
    const original = setup()
    setDecision(original, 'HOLD')
    processEvent(original, money(2, 200))
    const restored: SessionState = JSON.parse(JSON.stringify(original))
    verdict(restored, 3, 2, 'FRAUD')
    expect(restored.balances['A-1']).toBe(1000)
    expect(original.balances['A-1']).toBe(800)
    expect(setup().holds).toEqual({})
  })
  it('supports integer amounts beyond 32 bits', () => {
    const state = setup()
    state.balances['A-1'] = 2 ** 42
    expect(processEvent(state, money(2, 2 ** 40 + 1)).body.balance_after).toBe(2 ** 42 - 2 ** 40 - 1)
  })
})

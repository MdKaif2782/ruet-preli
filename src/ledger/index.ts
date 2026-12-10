import { compileRuleset } from '../compiler/index.ts'
import type { CompiledRuleset } from '../compiler/types.ts'
import { getFact } from '../features/index.ts'
import { evaluateRules, referencedFacts } from '../rules/index.ts'
import { MONEY_IN_TYPES, MONEY_OUT_TYPES, type EventRecord } from '../validation/index.ts'

export interface Hold {
  accountId: string
  amount: number
  recipient?: string
}

export interface SessionState {
  config: EventRecord
  history: EventRecord[]
  ruleset: CompiledRuleset
  balances: Record<string, number>
  holds: Record<string, Hold>
  frozen: string[]
  confirmedFraud: string[]
  holdsPerHour: Record<string, number>
}

export interface EventResult {
  status: number
  body: Record<string, any>
}

export function initialState(event: EventRecord): SessionState {
  return {
    config: structuredClone(event.config),
    history: [],
    ruleset: { version: event.config.rules.version, default: event.config.rules.default, rules: [] },
    balances: Object.fromEntries(event.config.accounts.map((account: EventRecord) => [account.account_id, account.balance])),
    holds: {},
    frozen: [],
    confirmedFraud: [],
    holdsPerHour: {},
  }
}

function ack(): EventResult {
  return { status: 200, body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] } }
}

function credit(state: SessionState, account: string, amount: number): void {
  state.balances[account] += amount
}

function applyVerdict(state: SessionState, event: EventRecord): void {
  const reference = state.history.find((past) => past.seq === event.ref_seq)
  if (!reference) return
  if (event.verdict === 'FRAUD' && reference.type === 'TRANSFER') {
    const payee = reference.counterparty.account_id
    if (!state.confirmedFraud.includes(payee)) state.confirmedFraud.push(payee)
  }
  const hold = state.holds[event.ref_seq]
  if (!hold) return
  if (event.verdict === 'FRAUD') credit(state, hold.accountId, hold.amount)
  if (event.verdict === 'LEGIT' && hold.recipient) credit(state, hold.recipient, hold.amount)
  delete state.holds[event.ref_seq]
}

function moneyResponse(state: SessionState, event: EventRecord): EventResult {
  const result = {
    decision: 'APPROVE',
    reason_codes: ['NONE'],
    matched_rules: [] as string[],
    actions: [] as { type: string; account_id: string }[],
    balance_after: state.balances[event.account_id],
    facts: {} as Record<string, unknown>,
    explanation: '',
  }

  if (MONEY_IN_TYPES.includes(event.type)) {
    credit(state, event.account_id, event.amount)
  } else if (state.frozen.includes(event.account_id)) {
    result.decision = 'DECLINE'
    result.reason_codes = ['ACCOUNT_FROZEN']
  } else if (state.balances[event.account_id] < event.amount) {
    result.decision = 'DECLINE'
    result.reason_codes = ['INSUFFICIENT_FUNDS']
  } else {
    const facts = Object.fromEntries(referencedFacts(state.ruleset).map((name) => [name,
      getFact(name, event, state.history, {
        balance: state.balances[event.account_id], confirmedFraud: state.confirmedFraud,
      }) ?? null,
    ]))
    result.facts = Object.fromEntries(Object.entries(facts).filter(([name]) => !name.startsWith('event.')))
    const evaluated = evaluateRules(state.ruleset, facts)
    result.decision = evaluated.decision
    result.reason_codes = evaluated.reason_codes
    result.matched_rules = evaluated.matched_rules

    // The date is part of the key so an hour on the following day has fresh capacity.
    const hour = event.ts.slice(0, 13)
    if (result.decision === 'HOLD' && (state.holdsPerHour[hour] ?? 0) >= state.config.hold_capacity_per_hour) {
      result.decision = 'APPROVE'
      result.reason_codes = ['HOLD_CAPACITY_EXCEEDED']
    }
    if (result.decision === 'DECLINE' && evaluated.freeze) {
      state.frozen.push(event.account_id)
      result.actions.push({ type: 'FREEZE', account_id: event.account_id })
    }
    if (result.decision === 'HOLD') {
      state.holdsPerHour[hour] = (state.holdsPerHour[hour] ?? 0) + 1
      const hold: Hold = { accountId: event.account_id, amount: event.amount }
      if (event.type === 'TRANSFER' && event.rail === 'INTERNAL') hold.recipient = event.counterparty.account_id
      state.holds[event.seq] = hold
    }
    if (result.decision !== 'DECLINE') state.balances[event.account_id] -= event.amount
    if (result.decision === 'APPROVE' && event.type === 'TRANSFER' && event.rail === 'INTERNAL') {
      credit(state, event.counterparty.account_id, event.amount)
    }
  }
  result.balance_after = state.balances[event.account_id]
  result.explanation = `${result.decision}: ${result.reason_codes.join(', ')}. Matched rules: ${result.matched_rules.join(', ') || 'none'}. Available balance ${result.balance_after} Taka.`
  return { status: 200, body: result }
}

/** A synchronous transition. The session adapter commits state and cached response atomically. */
export function processEvent(state: SessionState, event: EventRecord): EventResult {
  let result = ack()
  if (event.type === 'SESSION_START' || event.type === 'RULES_UPDATE') {
    try {
      state.ruleset = compileRuleset(event.type === 'SESSION_START' ? event.config.rules : event.rules)
    } catch {
      result = { status: 422, body: { error: 'COMPILATION_FAILED' } }
    }
  } else if (event.type === 'ANALYST_VERDICT') {
    applyVerdict(state, event)
  } else if ([...MONEY_IN_TYPES, ...MONEY_OUT_TYPES].includes(event.type)) {
    result = moneyResponse(state, event)
  }
  state.history.push(structuredClone(event))
  return result
}

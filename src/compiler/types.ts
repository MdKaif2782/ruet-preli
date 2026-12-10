export type Decision = 'APPROVE' | 'HOLD' | 'DECLINE'
export type Reason = 'ACCOUNT_TAKEOVER' | 'MULE_ACTIVITY' | 'SOCIAL_ENGINEERING_SCAM' | 'CARD_TESTING' | 'DORMANT_REACTIVATION' | 'NONE'
export type Operator = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'not_in' | 'contains_any' | 'is_missing'
export type Condition =
  | { fact: string; op: Operator; value: unknown }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }

export interface SpokenRuleset {
  version: string
  default: { decision: Decision; reason: Reason }
  rules: { id: string; priority: number; enabled: boolean; text: string }[]
}
export interface CompiledRule {
  id: string
  priority: number
  enabled: boolean
  when: Condition
  then: { decision: Decision; reason: Reason; freeze: boolean }
  stop: boolean
}
export interface CompiledRuleset {
  version: string
  default: { decision: Decision; reason: Reason }
  rules: CompiledRule[]
}

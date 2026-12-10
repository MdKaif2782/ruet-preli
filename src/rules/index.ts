import type { CompiledRule, CompiledRuleset, Condition, Decision, Operator } from '../compiler/types.ts'

export function compare(fact: unknown, operator: Operator, value: unknown): boolean {
  if (operator === 'is_missing') return fact === null || fact === undefined
  if (fact === null || fact === undefined) return false
  switch (operator) {
    case 'eq':
    case 'neq': {
      if (typeof fact !== typeof value || value === null || typeof fact === 'object') return false
      return operator === 'eq' ? fact === value : fact !== value
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof fact !== 'number' || typeof value !== 'number') return false
      if (operator === 'gt') return fact > value
      if (operator === 'gte') return fact >= value
      if (operator === 'lt') return fact < value
      return fact <= value
    }
    case 'in':
    case 'not_in': {
      if (!Array.isArray(value) || !['string', 'number', 'boolean'].includes(typeof fact)) return false
      const found = value.some((element) => typeof fact === typeof element && fact === element)
      return operator === 'in' ? found : !found
    }
    case 'contains_any': {
      if (typeof fact !== 'string' || !Array.isArray(value) || value.some((item) => typeof item !== 'string')) return false
      const normalized = fact.normalize('NFC').toLowerCase()
      return value.some((item: string) => normalized.includes(item.normalize('NFC').toLowerCase()))
    }
  }
}

export function evaluateCondition(condition: Condition, facts: Record<string, unknown>): boolean {
  if ('all' in condition) return condition.all.every((child) => evaluateCondition(child, facts))
  if ('any' in condition) return condition.any.some((child) => evaluateCondition(child, facts))
  if ('not' in condition) return !evaluateCondition(condition.not, facts)
  return compare(facts[condition.fact], condition.op, condition.value)
}

/** Unicode scalar order, including supplementary characters outside the BMP. */
export function compareRuleIds(left: string, right: string): number {
  const a = Array.from(left, (character) => character.codePointAt(0)!)
  const b = Array.from(right, (character) => character.codePointAt(0)!)
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    if (a[index] !== b[index]) return a[index] - b[index]
  }
  return a.length - b.length
}

export function referencedFacts(ruleset: CompiledRuleset): string[] {
  const names = new Set<string>()
  function visit(condition: Condition) {
    if ('fact' in condition) names.add(condition.fact)
    else if ('not' in condition) visit(condition.not)
    else ('all' in condition ? condition.all : condition.any).forEach(visit)
  }
  for (const rule of ruleset.rules) if (rule.enabled) visit(rule.when)
  return [...names]
}

// The documents do not specify aggregation for competing non-stop outcomes.
// Isolate the severity policy so it can be changed without changing evaluation.
export function aggregateMatches(matches: CompiledRule[], fallback: CompiledRuleset['default']) {
  const severity: Record<Decision, number> = { APPROVE: 0, HOLD: 1, DECLINE: 2 }
  let decision = fallback.decision
  if (matches.length) {
    decision = matches.reduce((current, rule) =>
      severity[rule.then.decision] > severity[current] ? rule.then.decision : current, 'APPROVE' as Decision)
  }
  // ["NONE"] means nothing to report, so it never accompanies a fraud family.
  const unique = [...new Set(matches.map((rule) => rule.then.reason))]
  const reasons = unique.some((reason) => reason !== 'NONE') ? unique.filter((reason) => reason !== 'NONE') : unique
  return {
    decision,
    reason_codes: reasons.length ? reasons : [fallback.reason],
    matched_rules: matches.map((rule) => rule.id),
    freeze: decision === 'DECLINE' && matches.some((rule) => rule.then.decision === 'DECLINE' && rule.then.freeze),
  }
}

export function evaluateRules(ruleset: CompiledRuleset, facts: Record<string, unknown>) {
  const sorted = ruleset.rules.filter((rule) => rule.enabled)
    .sort((a, b) => a.priority - b.priority || compareRuleIds(a.id, b.id))
  const matches: CompiledRule[] = []
  for (const rule of sorted) {
    if (evaluateCondition(rule.when, facts)) {
      matches.push(rule)
      if (rule.stop) break
    }
  }
  return aggregateMatches(matches, ruleset.default)
}

import { describe, expect, it } from 'vitest'
import { compileRuleset } from '../src/compiler/index.ts'
import { aggregateMatches } from '../src/rules/index.ts'
import type { CompiledRule } from '../src/compiler/types.ts'

const ruleset = (...texts: string[]) => ({
  version: 'v', default: { decision: 'APPROVE' as const, reason: 'NONE' as const },
  rules: texts.map((text, index) => ({ id: 'R' + index, priority: index, enabled: true, text })),
})

describe('best-effort compilation never discards a whole ruleset', () => {
  it('keeps well-understood rules when one rule is gibberish', () => {
    const compiled = compileRuleset(ruleset(
      'not a rule at all',
      'If the amount is at least 500, decline it as mule activity, and keep checking the rest.',
    ))
    expect(compiled.rules[0].when).toEqual({ any: [] })
    expect(compiled.rules[1].when).toEqual({ fact: 'event.amount', op: 'gte', value: 500 })
  })
  it('replaces only the misunderstood leaf with a never-true unknown fact', () => {
    const compiled = compileRuleset(ruleset(
      'If both the amount is at least 500 and the frobnication quotient wibbles sideways, hold it for the analysts as card testing, and keep checking the rest.',
    ))
    const when = compiled.rules[0].when as { all: any[] }
    expect(when.all[0]).toEqual({ fact: 'event.amount', op: 'gte', value: 500 })
    expect(when.all[1].fact.startsWith('unknown.')).toBe(true)
    expect(compiled.rules[0].then).toEqual({ decision: 'HOLD', reason: 'CARD_TESTING', freeze: false })
  })
  it('still rejects structurally malformed rulesets', () => {
    expect(() => compileRuleset({ version: 'v', default: { decision: 'APPROVE', reason: 'NONE' } } as any)).toThrow()
    expect(() => compileRuleset(ruleset(42 as any))).toThrow()
  })
})

describe('reason aggregation', () => {
  const rule = (id: string, decision: CompiledRule['then']['decision'], reason: CompiledRule['then']['reason']): CompiledRule =>
    ({ id, priority: 0, enabled: true, when: { all: [] }, then: { decision, reason, freeze: false }, stop: false })
  const fallback = { decision: 'APPROVE' as const, reason: 'NONE' as const }
  it('drops NONE when a fraud family is reported', () => {
    expect(aggregateMatches([rule('a', 'APPROVE', 'NONE'), rule('b', 'HOLD', 'MULE_ACTIVITY')], fallback).reason_codes).toEqual(['MULE_ACTIVITY'])
  })
  it('keeps NONE when it is the only reason', () => {
    expect(aggregateMatches([rule('a', 'APPROVE', 'NONE'), rule('b', 'HOLD', 'NONE')], fallback).reason_codes).toEqual(['NONE'])
  })
  it('deduplicates in first-match order', () => {
    expect(aggregateMatches([rule('a', 'HOLD', 'CARD_TESTING'), rule('b', 'DECLINE', 'MULE_ACTIVITY'), rule('c', 'HOLD', 'CARD_TESTING')], fallback).reason_codes)
      .toEqual(['CARD_TESTING', 'MULE_ACTIVITY'])
  })
})

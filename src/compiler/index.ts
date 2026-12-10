import type { CompiledRule, CompiledRuleset, Condition, Decision, Operator, Reason, SpokenRuleset } from './types.ts'
import { enumValue, resolveFact } from './phrases.ts'

export class CompilationError extends Error {
  constructor(message = 'Cannot compile rule text') {
    super(message)
    this.name = 'CompilationError'
  }
}

const reasons: Record<string, Reason> = {
  'account takeover': 'ACCOUNT_TAKEOVER',
  'mule activity': 'MULE_ACTIVITY',
  'social engineering scam': 'SOCIAL_ENGINEERING_SCAM',
  'card testing': 'CARD_TESTING',
  'dormant reactivation': 'DORMANT_REACTIVATION',
  'no fraud reason': 'NONE',
}
interface LiteralContext { strings: string[]; lenient?: boolean }

/** A leaf the compiler could not understand. It never matches; its name is not a keyword. */
const UNCOMPILED: Condition = { fact: 'unknown.uncompiled', op: 'eq', value: null }

function maskStrings(text: string, context: LiteralContext): string {
  return text.replace(/"(?:\\.|[^"\\])*"/g, (quoted) => {
    let value: string
    try { value = JSON.parse(quoted) as string }
    catch { throw new CompilationError('Malformed quoted string') }
    context.strings.push(value)
    return `zq${context.strings.length - 1}z`
  })
}

function valueOf(text: string, fact: string, context: LiteralContext): unknown {
  const value = text.trim().replace(/^(?:the )?(?:number|integer|boolean|string)\s+/, '')
    .replace(/[.,;]+$/, '').trim()
  const literal = /^zq(\d+)z$/.exec(value)
  if (literal) return context.strings[Number(literal[1])]
  if (/^-?\d+$/.test(value)) {
    const number = Number(value)
    if (!Number.isSafeInteger(number)) throw new CompilationError('Integer exceeds exact JSON number range')
    return number
  }
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null') return null
  const translated = enumValue(value, fact)
  if (translated !== undefined) return translated
  throw new CompilationError('Unrecognized comparison value')
}

function parseLeaf(source: string, context: LiteralContext): Condition {
  let text = source.trim().replace(/^[,;:\s]+|[,;:.\s]+$/g, '')
  text = text.replace(/^(?:that |then |also |on top of both of those |on top of that )/, '')
  if (!text) throw new CompilationError('Empty condition')
  if (/^(?:all|every).*empty list of conditions/.test(text)) return { all: [] }
  if (/^(?:any|one).*empty list of conditions/.test(text)) return { any: [] }
  const fact = resolveFact(text)
  if (fact.startsWith('f.')) {
    text = text
      .replace(/whose (?:event\.)?success equals false/g, '')
      .replace(/whose (?:event\.)?amount (?:is )?(?:at least 10000|10000 (?:taka )?or more|at most 100|no more than 100|100 (?:taka )?or less)/g, '')
      .replace(/whose (?:event\.)?(?:counterparty\.)?first.seen is missing or null/g, '')
  }
  if (/\b(?:is|are) missing or null$/.test(text)) return { fact, op: 'is_missing', value: null }

  const list = /\b(contains any of these(?:,? ignoring case)?|is one of|is none of)\s*(?:these\s*)?:?\s*([\s\S]*)/.exec(text)
  if (list) {
    const op: Operator = list[1].startsWith('contains') ? 'contains_any' : list[1] === 'is one of' ? 'in' : 'not_in'
    if (/empty list/.test(list[2])) return { fact, op, value: [] }
    const items = list[2].replace(/^\[|\]$/g, '').split(/\s*(?:,|\band\b|\bor\b|\bplus\b)\s*/).filter(Boolean)
    return { fact, op, value: items.map((item) => valueOf(item, fact, context)) }
  }

  // Typed scalar comparisons take precedence over implied boolean and enum phrases.
  const explicit = /(?:is not equal to|does not equal|is something other than|is equal to|equals|equal to)\s+(.+)$/.exec(text)
  if (explicit) return {
    fact,
    op: /not equal|other than/.test(explicit[0]) ? 'neq' : 'eq',
    value: valueOf(explicit[1], fact, context),
  }

  if (fact === 'event.customer.age_band') {
    const age = enumValue(text, fact)
    if (age) return { fact, op: 'eq', value: age }
  }
  // The numeric threshold may precede its noun ("sent at least 2 payments").
  // Window numbers and the published feature filters belong to the fact, not the comparison.
  const numericComparisons = [...text.matchAll(/(at least|no less than|no more than|at most|more than|less than)\s+(-?\d+)|(-?\d+)\s*(?:taka\s*|minutes?\s*(?:ago\s*)?|times?\s*)?(or more|or less)/g)]
  const numeric = numericComparisons.filter((match) => {
    const prefix = text.slice(0, match.index)
    return !fact.startsWith('f.') || !/(?:whose (?:event\.)?amount (?:is )?|cash.outs? of |payments? of )$/.test(prefix)
  }).at(-1)
  if (numeric) {
    const phrase = numeric[1] ?? numeric[4]
    const op: Operator = ['at least', 'no less than', 'or more'].includes(phrase) ? 'gte'
      : ['no more than', 'at most', 'or less'].includes(phrase) ? 'lte'
      : phrase === 'more than' ? 'gt' : 'lt'
    return { fact, op, value: Number(numeric[2] ?? numeric[3]) }
  }

  const simple = /\b(?:is|was|are)\s+((?:(?:the )?(?:number|integer|string|boolean)\s+)?(?:zq\d+z|true|false|null|-?\d+))(?:\s+(?:taka|minutes?|ago))*$/.exec(text)
  if (simple) return { fact, op: 'eq', value: valueOf(simple[1], fact, context) }

  if (fact === 'counterparty.is_new') return { fact, op: 'eq', value: true }
  if (fact === 'counterparty.confirmed_fraud') return { fact, op: 'eq', value: true }
  if (fact === 'txn.geo_is_home') return { fact, op: 'eq', value: true }
  if (fact === 'event.success') return { fact, op: 'eq', value: !/unsuccessful|failed|did not/.test(text) }
  const translated = enumValue(text.replace(/^(?:it'?s|it is|this is|the event is)\s+/, ''), fact)
  if (translated !== undefined) return { fact, op: 'eq', value: translated }
  throw new CompilationError('Condition has no recognized comparison')
}

type Token = { kind: 'atom'; text: string } | { kind: 'and' | 'or' | 'separator' | 'all' | 'any' | 'both' | 'either' | 'not' | 'open' | 'close' }

function tokenizeCondition(input: string): Token[] {
  // Fact descriptions contain event enumerations and fixed phrases with conjunctions.
  // Shield their connectors before identifying the logical grammar.
  let text = input
    .replace(/\(([^()]*)\)/g, (whole, inner: string) =>
      /transfer|cash.out|card payment|bill payment|both ends/.test(inner) && !/\bis (?:at|more|less|equal)|\bequals\b/.test(inner)
        ? inner.replace(/[,;]|\band\b|\bor\b/g, ' plus ') : whole)
    .replace(/\bboth ends of (?:the )?(?:time )?window (?:are )?included\b/g, '')
    .replace(/\bcity or district\b/g, 'city plus district')
    .replace(/, or null if never/g, '')
    .replace(/\bor more\b/g, 'ormore')
    .replace(/\bor less\b/g, 'orless')
    .replace(/\bmissing or null\b/g, 'missingornull')
    .replace(/\b(?:which is|which are) (?:always|never) true\b/g, '')
    .replace(/\b(?:on top of both of those|on top of that)\s*/g, '')
    .replace(/\b(transfers?|logins?|mfs cash-outs?|card payments?|bill payments?)\s+(?:or|and)\s+(?=(?:transfers?|logins?|mfs cash-outs?|card payments?|bill payments?)\b)/g, '$1 plus ')
    .replace(/(?:,\s*)?once (?:that|this|it) matches[\s\S]*$/, '')
    .replace(/\b(all of these|all the following)(?: conditions)?(?: are met| hold| apply)?\s*:/g, ' allgroup ')
    .replace(/\b(any one of these|any of these|any of the following)(?: conditions)?(?: is met| holds| applies)?\s*:/g, ' anygroup ')
    .replace(/\b(?:two|three|four|five|\d+) (?:things|conditions)(?: come together| are met| hold| apply)?\s*:/g, ' allgroup ')
    .replace(/\bit is not the case that\s*/g, ' notgroup ')
  const protectedParts: string[] = []
  // Lists may contain conjunctions and commas, but every literal is a separate value.
  const enumWords = [
    'npsb', 'beftn', 'rtgs', 'internal', 'students?', 'salaried', 'business', 'elderly',
    'general', 'expat(?:riate)? famil(?:y|ies)', 'online', 'pos', 'point of sale',
    'fraud', 'legit(?:imate)?', 'transfers?', 'logins?', 'mfs cash-outs?', 'card payments?',
    'bill payments?', 'salary credits?', 'incoming remittances?', 'sim swaps?', 'device changes?',
    'password resets?', 'beneficiary adds?', 'analyst verdicts?',
  ].join('|')
  const listValue = '(?:(?:the )?(?:string|number|boolean)\\s+)?(?:zq\\d+z|-?\\d+|true|false|null|' + enumWords + ')'
  const listPattern = new RegExp('\\b(?:contains any of these(?:,? ignoring case)?|is one of|is none of)\\s*(?:these\\s*)?:?\\s*(?:(?:an? )?empty list of values|' + listValue + '(?:\\s*(?:,|and|or|plus)\\s*' + listValue + ')*)', 'g')
  text = text.replace(listPattern, (part) => {
    protectedParts.push(part)
    return `zp${protectedParts.length - 1}z`
  })
  const restore = (value: string) => value.replace(/zp(\d+)z/g, (_, number: string) => protectedParts[Number(number)])
    .replace(/ormore/g, 'or more').replace(/orless/g, 'or less').replace(/missingornull/g, 'missing or null')
  const tokens: Token[] = []
  let current = ''
  function flush() {
    const atom = restore(current).trim().replace(/^[:.\s]+|[:.\s]+$/g, '')
    if (atom) tokens.push({ kind: 'atom', text: atom })
    current = ''
  }
  const separators = /\b(allgroup|anygroup|notgroup|both|either|and|or)\b|[,;]|[()]/g
  let offset = 0
  for (const match of text.matchAll(separators)) {
    current += text.slice(offset, match.index)
    flush()
    const word = match[0]
    const replacements: Record<string, Token['kind']> = { allgroup: 'all', anygroup: 'any', notgroup: 'not', ',': 'separator', ';': 'separator', '(': 'open', ')': 'close' }
    const kind = replacements[word] ?? word as Token['kind']
    // A comma followed by "and" is one separator.
    if (kind === 'and' && tokens.at(-1)?.kind === 'separator') tokens.pop()
    tokens.push({ kind } as Token)
    offset = match.index! + word.length
  }
  current += text.slice(offset)
  flush()
  while (tokens.at(-1)?.kind === 'separator') tokens.pop()
  return tokens
}

function parseCondition(text: string, context: LiteralContext): Condition {
  // Empty groups are atoms because their explanatory "all"/"any" is not a scope opener.
  const tokens = tokenizeCondition(text)
  let position = 0
  function primary(): Condition {
    const token = tokens[position++]
    if (!token) throw new CompilationError('Missing condition')
    if (token.kind === 'atom') {
      if (!context.lenient) return parseLeaf(token.text, context)
      try { return parseLeaf(token.text, context) }
      catch (error) {
        if (error instanceof CompilationError) return { ...UNCOMPILED }
        throw error
      }
    }
    if (token.kind === 'not') return { not: primary() }
    if (token.kind === 'open') {
      const inner = expression()
      if (tokens[position++]?.kind !== 'close') throw new CompilationError('Unclosed condition group')
      return inner
    }
    if (token.kind === 'both' || token.kind === 'either') {
      const separator = token.kind === 'both' ? 'and' : 'or'
      const children = [primary()]
      if (tokens[position]?.kind === 'separator') position++
      if (tokens[position]?.kind !== separator) throw new CompilationError('Incomplete paired condition')
      position++
      children.push(primary())
      return token.kind === 'both' ? { all: children } : { any: children }
    }
    if (token.kind === 'all' || token.kind === 'any') {
      const inner = expression()
      if (token.kind === 'all') return 'all' in inner ? inner : { all: [inner] }
      // Commas in a spoken any-list stand for OR.
      return 'all' in inner ? { any: inner.all } : 'any' in inner ? inner : { any: [inner] }
    }
    throw new CompilationError('Unexpected group connector')
  }
  function expression(minimumPrecedence = 0): Condition {
    let left = primary()
    while (position < tokens.length) {
      const token = tokens[position]
      if (!['and', 'or', 'separator'].includes(token.kind)) break
      const precedence = token.kind === 'or' ? 1 : 2
      if (precedence < minimumPrecedence) break
      position++
      // Spoken lists often use ", and".
      if (tokens[position]?.kind === 'and' && token.kind === 'separator') position++
      const right = expression(precedence + 1)
      if (token.kind === 'or') left = { any: [...('any' in left ? left.any : [left]), right] }
      else left = { all: [...('all' in left ? left.all : [left]), right] }
    }
    return left
  }
  const condition = expression()
  if (position !== tokens.length) throw new CompilationError('Unconsumed condition text')
  return condition
}

export function compileRule(rule: SpokenRuleset['rules'][number], lenient = false): CompiledRule {
  const context: LiteralContext = { strings: [], lenient }
  const text = maskStrings(rule.text, context).toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
  const decisionMatch = /\b(approve|hold|decline) it\b/.exec(text)
  if (!decisionMatch) throw new CompilationError('Missing outcome')
  const stop = /(?:don't|do not|dont) check any (?:further|more|other) rules/.test(text)
  if (!stop && !lenient && !/keep checking the rest/.test(text)) throw new CompilationError('Missing stop instruction')
  const reason = Object.entries(reasons).find(([words]) => text.includes(words))?.[1] ?? (lenient ? 'NONE' : undefined)
  if (!reason) throw new CompilationError('Missing outcome reason')
  const decision = decisionMatch[1].toUpperCase() as Decision
  const freeze = /freeze the account/.test(text)
  let conditionText: string
  const introducer = /\b(?:if|when)\b/.exec(text)
  if (!introducer) throw new CompilationError('Missing condition introduction')
  if (introducer.index < decisionMatch.index) {
    conditionText = text.slice(introducer.index + introducer[0].length, decisionMatch.index)
      .replace(/(?:,?\s*then|,|\.)\s*$/, '')
  } else {
    conditionText = text.slice(introducer.index + introducer[0].length)
      .replace(/(?:[.,]?\s*(?:and )?(?:once (?:that|this|it) matches,?\s*)?)(?:don't check any further rules|keep checking the rest)[\s\S]*$/, '')
  }
  return {
    id: rule.id,
    priority: rule.priority,
    enabled: rule.enabled,
    when: parseCondition(conditionText, context),
    then: { decision, reason, freeze },
    stop,
  }
}

/**
 * A 422 is never the expected answer and keeps the previous ruleset, so one
 * misunderstood rule would corrupt every rule of the update. Compile each rule
 * strictly, then leniently (uncompilable leaves never match), and finally as a
 * rule that never matches, so every other rule still takes effect.
 */
export function compileBestEffort(rule: SpokenRuleset['rules'][number]): CompiledRule {
  if (typeof rule?.text !== 'string' || typeof rule.id !== 'string') throw new TypeError('Malformed rule')
  try { return compileRule(rule) }
  catch (error) { if (!(error instanceof CompilationError)) throw error }
  try { return compileRule(rule, true) }
  catch (error) { if (!(error instanceof CompilationError)) throw error }
  return {
    id: rule.id, priority: rule.priority, enabled: rule.enabled,
    when: { any: [] }, then: { decision: 'APPROVE', reason: 'NONE', freeze: false }, stop: false,
  }
}

const compilationCache = new Map<string, CompiledRuleset>()

export function compileRuleset(input: SpokenRuleset): CompiledRuleset {
  const key = JSON.stringify(input)
  const cached = compilationCache.get(key)
  if (cached) return structuredClone(cached)
  const compiled: CompiledRuleset = {
    version: input.version,
    default: { ...input.default },
    rules: input.rules.map(compileBestEffort),
  }
  if (compilationCache.size >= 128) compilationCache.delete(compilationCache.keys().next().value!)
  compilationCache.set(key, compiled)
  return structuredClone(compiled)
}

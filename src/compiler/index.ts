import type { CompiledRule, CompiledRuleset, Condition, Decision, Operator, Reason, SpokenRuleset } from './types.ts'
import { enumValue, EVENT_NAMES, resolveFact } from './phrases.ts'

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
      .replace(/(?:whose (?:event\.)?amount (?:is )?|with an amount (?:of )?)(?:at least 10000|10000 (?:taka )?or more|at most 100|no more than 100|100 (?:taka )?or less)/g, '')
      .replace(/whose (?:event\.)?(?:counterparty\.)?first.seen is missing or null/g, '')
  }
  if (/\b(?:is|are) missing or null$/.test(text)) return { fact, op: 'is_missing', value: null }

  const list = /\b(contains any of(?: these)?(?:,? ignoring case)?|is one of|is none of|are one of|are none of)\s*(?:these\s*)?:?\s*([\s\S]*)/.exec(text)
  if (list) {
    const op: Operator = list[1].startsWith('contains') ? 'contains_any' : /^(?:is|are) one of$/.test(list[1]) ? 'in' : 'not_in'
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
  const numericComparisons = [...text.matchAll(/(at least|no less than|no more than|at most|more than|less than|fewer than|greater than)\s+(-?\d+)|(-?\d+)((?:\s+(?!or\b)[a-z][a-z'-]*){0,3})\s+(or more|or less|or fewer|or greater|or higher|or lower)/g)]
  const numeric = numericComparisons.filter((match) => {
    const prefix = text.slice(0, match.index)
    return !fact.startsWith('f.') || !/(?:whose (?:event\.)?amount (?:is )?|with an amount (?:of )?|cash.outs? of |payments? of )$/.test(prefix)
  }).at(-1)
  if (numeric) {
    const phrase = numeric[1] ?? numeric[5]
    const op: Operator = ['at least', 'no less than', 'or more', 'or greater', 'or higher'].includes(phrase) ? 'gte'
      : ['no more than', 'at most', 'or less', 'or fewer', 'or lower'].includes(phrase) ? 'lte'
      : ['more than', 'greater than'].includes(phrase) ? 'gt' : 'lt'
    const number = Number(numeric[2] ?? numeric[3])
    if (!Number.isSafeInteger(number)) throw new CompilationError('Integer exceeds exact JSON number range')
    return { fact, op, value: number }
  }

  const simple = /\b(?:is|was|are)\s+((?:(?:the )?(?:number|integer|string|boolean)\s+)?(?:zq\d+z|true|false|null|-?\d+))(?:\s+(?:taka|minutes?|ago))*$/.exec(text)
  if (simple) return { fact, op: 'eq', value: valueOf(simple[1], fact, context) }

  const negated = /\b(?:not|isn't|wasn't|hasn't|haven't|doesn't|didn't|no longer)\b|\boutside\b|\baway from\b|\bother than\b|\bdiffer/.test(text)
  if (fact === 'counterparty.is_new') {
    const known = /\b(?:already|previously) (?:paid|sent)|\bpaid(?: \w+){0,3} before|known payee|existing payee|not (?:a )?new/.test(text) && !/never/.test(text)
    return { fact, op: 'eq', value: !known }
  }
  if (fact === 'counterparty.confirmed_fraud') return { fact, op: 'eq', value: !negated }
  if (fact === 'txn.geo_is_home') return { fact, op: 'eq', value: !negated }
  if (fact === 'event.success') return { fact, op: 'eq', value: !/unsuccessful|failed|did not|didn't|not succe|not work/.test(text) }
  const translated = enumValue(text.replace(/^(?:it'?s|it is|this is|the event is)\s+/, ''), fact)
    ?? enumValue(/\b(?:is|was|are)\s+(?:a |an |the )?(.+)$/.exec(text)?.[1] ?? '', fact)
  if (translated !== undefined) return { fact, op: 'eq', value: translated }
  const trailing = /\s((?:(?:the )?(?:number|integer|string|boolean)\s+)?(?:zq\d+z|true|false|null))$/.exec(text)
  if (trailing) return { fact, op: 'eq', value: valueOf(trailing[1], fact, context) }
  throw new CompilationError('Condition has no recognized comparison')
}

const CURRENT_EVENT_PHRASE = "(?:and |but )?(?:(?:not |without )?(?:including|counting|excluding)|plus|with) (?:this|the current|the present) (?:one|event|transfer|payment|cash-out|mfs cash-out|card payment|bill payment|login)(?: (?:too|as well|also|itself))?|(?:this|the current) (?:one|event|transfer|payment|cash-out|mfs cash-out|card payment|bill payment|login) (?:is |being )?(?:also )?(?:included|excluded|not included|counted|not counted|counts(?: too| as well)?|does not count|doesn't count)"

const CONTINUATION = /^(?:in|during|within|over|from|to|of|on|by|for|with|without|whose|which|that|who|where|when|is|are|was|were|has|have|had|equals?|counted|counting|including|included|excluding|not counting|measured|calculated|computed|taken|before|after|since|than|among|ignoring|plus)\b/

function countOf(word?: string): string {
  if (!word) return ''
  const index = ['two', 'three', 'four', 'five', 'six'].indexOf(word)
  return String(index >= 0 ? index + 2 : Number(word))
}

type Token = { kind: 'atom'; text: string } | { count?: number; kind: 'and' | 'or' | 'separator' | 'semi' | 'all' | 'any' | 'both' | 'either' | 'not' | 'open' | 'close' }

function tokenizeCondition(input: string): Token[] {
  // Fact descriptions contain event enumerations and fixed phrases with conjunctions.
  // Shield their connectors before identifying the logical grammar.
  let text = input
    .replace(/\(([^()]*)\)/g, (whole, inner: string) =>
      /transfer|cash.out|card payment|bill payment|both ends/.test(inner) && !/\bis (?:at|more|less|equal)|\bequals\b/.test(inner)
        ? inner.replace(/[,;]|\band\b|\bor\b/g, ' plus ') : whole)
    .replace(/\(?\s*(?:with )?both ends(?: of (?:the |this |that )?(?:time )?window)? (?:are |being )?(?:included|inclusive|counted)\s*\)?/g, '')
    .replace(new RegExp(',\\s*(' + CURRENT_EVENT_PHRASE + ')\\s*(?:,|(?=\\s+(?:is|are|was|equals)\\b))', 'g'), ' $1 ')
    .replace(/,\s*,/g, ',')
    .replace(/\bcity or district\b/g, 'city plus district')
    .replace(/, or null if never/g, '')
    .replace(/\bor more\b/g, 'ormore')
    .replace(/\bor less\b/g, 'orless')
    .replace(/\bmissing or null\b/g, 'missingornull')
    .replace(/\b(?:which is|which are|which would be|that is) (?:always|never) true\b/g, '')
    .replace(/,\s*(?=[,.;]|$)/g, '')
    .replace(/\b(?:on top of both of those|on top of that)\s*/g, '')
    .replace(/\b(transfers?|logins?|logged in|log in|mfs cash-outs?|cash-outs?|card payments?|bill payments?)\s+(?:or|and)\s+(?=(?:made |sent |did |)(?:transfers?|transferred|logins?|logged in|log in|mfs cash-outs?|cash-outs?|card payments?|bill payments?)\b)/g, '$1 plus ')
    .replace(/(?:,\s*)?once (?:that|this|it) matches[\s\S]*$/, '')
    .replace(/\b(?<!contains )(?:at least one|any one|any|either one|one or more) of (?:these|the following|(?:two|three|four|five|six|\d+) (?:things|conditions))(?: \w+){0,4}?\s*:/g, ' anygroup ')
    .replace(/\b(?:all|each|every one|every|both) of (?:these|the following|(two|three|four|five|six|\d+) (?:things|conditions))(?: \w+){0,4}?\s*:/g, (_, count?: string) => ` allgroup${countOf(count)} `)
    .replace(/\b(?:all|each|every one|every) (?:these|the following)(?: \w+){0,4}?\s*:/g, ' allgroup ')
    .replace(/\b(two|three|four|five|six|\d+) (?:things|conditions)(?: \w+){0,4}?\s*:/g, (_, count?: string) => ` allgroup${countOf(count)} `)
    .replace(/\bit is not the case that\s*/g, ' notgroup ')
  const protectedParts: string[] = []
  // Lists may contain conjunctions and commas, but every literal is a separate value.
  const enumWords = [
    '18-25', '26-35', '36-45', '46-59', '60\\+', 'npsb', 'beftn', 'rtgs', 'internal', 'students?', 'salaried', 'business', 'elderly',
    'general', 'expat(?:riate)? famil(?:y|ies)', 'online', 'pos', 'point of sale',
    'fraud', 'legit(?:imate)?', 'transfers?', 'logins?', 'mfs cash-outs?', 'card payments?',
    'bill payments?', 'salary credits?', 'incoming remittances?', 'sim swaps?', 'device changes?',
    'password resets?', 'beneficiary adds?', 'analyst verdicts?',
  ].join('|')
  const listValue = '(?:(?:the )?(?:string|number|boolean)\\s+)?(?:zq\\d+z|' + enumWords + '|-?\\d+(?![\\d-])|true|false|null)'
  const listPattern = new RegExp('\\b(?:contains any of(?: these)?(?:,? ignoring case)?|is one of|is none of|are one of|are none of)\\s*(?:these\\s*)?:?\\s*(?:(?:an? )?empty list of values|' + listValue + '(?:\\s*(?:,|and|or|plus)\\s*' + listValue + ')*)', 'g')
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
  const separators = /\b(allgroup\d*|anygroup|notgroup|both|either|and|or)\b|[,;]|[()]/g
  let offset = 0
  for (const match of text.matchAll(separators)) {
    current += text.slice(offset, match.index)
    flush()
    const word = match[0]
    const replacements: Record<string, Token['kind']> = { allgroup: 'all', anygroup: 'any', notgroup: 'not', ',': 'separator', ';': 'semi', '(': 'open', ')': 'close' }
    const counted = /^allgroup(\d+)$/.exec(word)
    const kind = counted ? 'all' : replacements[word] ?? word as Token['kind']
    // A comma followed by "and" is one separator.
    if ((kind === 'and' || kind === 'or') && tokens.at(-1)?.kind === 'separator') tokens.pop()
    if ((kind === 'and' || kind === 'or') && tokens.at(-1)?.kind === 'semi') { offset = match.index! + word.length; continue }
    tokens.push((counted ? { kind, count: Number(counted[1]) } : { kind }) as Token)
    offset = match.index! + word.length
  }
  current += text.slice(offset)
  flush()
  while (tokens.at(-1)?.kind === 'separator' || tokens.at(-1)?.kind === 'semi') tokens.pop()
  // A comma-delimited phrase that starts with a preposition, relative word or verb continues
  // the fact description or comparison before it ("..., in the 60 minutes before this event, is at least 2").
  for (let index = tokens.length - 2; index >= 1; index--) {
    const [before, separator, after] = [tokens[index - 1], tokens[index], tokens[index + 1]]
    if (before.kind === 'atom' && separator.kind === 'separator' && after.kind === 'atom' && CONTINUATION.test(after.text)) {
      tokens.splice(index - 1, 3, { kind: 'atom', text: before.text + ' ' + after.text })
      index--
    }
  }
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
      depth++
      const inner = expression(token.kind === 'all' ? token.count : undefined)
      depth--
      if (token.kind === 'all') return 'all' in inner ? inner : { all: [inner] }
      // Commas in a spoken any-list stand for OR.
      return 'all' in inner ? { any: inner.all } : 'any' in inner ? inner : { any: [inner] }
    }
    throw new CompilationError('Unexpected group connector')
  }
  // A spoken list: items joined by commas and a final "and" / "or". A bare comma takes the
  // meaning of the next explicit connector in the same list (else the previous one, else and).
  // Where both connectors occur, "and" binds tighter than "or".
  // Semicolons separate the items of the outermost list; lists nested in an item end at one.
  const lead = tokens.findIndex((token) => token.kind !== 'not')
  const semicolonDepth = ['all', 'any'].includes(tokens[lead]?.kind) ? 1 : 0
  let depth = 0
  // While the last item of a counted list is parsed, its nested list owns every remaining semicolon.
  let absorb = 0
  function expression(count?: number): Condition {
    const items = [primary()]
    const connectors: Token['kind'][] = []
    while (position < tokens.length && ['and', 'or', 'separator', 'semi'].includes(tokens[position].kind)) {
      if (tokens[position].kind === 'semi' && depth > semicolonDepth && !absorb) break
      const kind = tokens[position++].kind
      connectors.push(kind === 'semi' ? 'separator' : kind)
      if (tokens[position]?.kind === 'separator') position++
      const last = count !== undefined && items.length === count - 1
      if (last) absorb++
      items.push(primary())
      if (last) absorb--
    }
    if (items.length === 1) return items[0]
    const resolved = connectors.map((connector, index) => {
      if (connector !== 'separator') return connector
      return connectors.slice(index + 1).find((kind) => kind !== 'separator')
        ?? connectors.slice(0, index).reverse().find((kind) => kind !== 'separator') ?? 'and'
    })
    const groups: Condition[][] = [[items[0]]]
    resolved.forEach((connector, index) => {
      if (connector === 'or') groups.push([items[index + 1]])
      else groups.at(-1)!.push(items[index + 1])
    })
    const conjunctions = groups.map((group) => group.length === 1 ? group[0] : { all: group })
    return conjunctions.length === 1 ? conjunctions[0] : { any: conjunctions }
  }
  const condition = expression()
  if (position !== tokens.length) throw new CompilationError('Unconsumed condition text')
  return condition
}

const OUTCOME_CLAUSE = /\b(?:approve|hold|decline) it\b(?: for the analysts)?(?:,? (?:as (?:an? )?(?:account takeover|mule activity|social engineering scam|card testing|dormant reactivation)|with no fraud reason))?/g
const FREEZE_CLAUSE = /(?:\b(?:and|then) )?\bfreeze the account\b/g
const STOP_CLAUSE = /(?:\bonce (?:that|this|it) matches\b,? *)?(?:\b(?:and|but) )?(?:\bthen )?\b(?:(?:don't|do not|dont) check any (?:further|more|other) rules|keep checking the rest)\b/g
const OPENER = /^(?:if|when|whenever|in case|should|for any|for every)\b\s*/

/** What is left once the outcome, freeze and stop clauses are removed is the condition. */
function extractCondition(text: string): string {
  const segments = text.replace(STOP_CLAUSE, ' § ').replace(OUTCOME_CLAUSE, ' § ').replace(FREEZE_CLAUSE, ' § ')
    .split('§')
    .map((segment) => segment
      .replace(/^(?:\s|[,.;:]|\b(?:then|and|but)\b)+/, '')
      .replace(/(?:\s|[,.;:]|\b(?:then|and|but|in that case)\b)+$/, ''))
    .filter(Boolean)
  const opened = segments.find((segment) => OPENER.test(segment))
    ?? segments.find((segment) => /\b(?:if|when|whenever|in case)\b/.test(segment))
  if (!opened) throw new CompilationError('Missing condition introduction')
  const opener = OPENER.exec(opened)
  let condition = opener ? opened.slice(opener[0].length) : opened.slice(/\b(?:if|when|whenever|in case)\b\s*/.exec(opened)!.index).replace(/^(?:if|when|whenever|in case)\s*/, '')
  const word = opener?.[0].trim()
  if (word === 'should') {
    condition = condition.replace(/\bhave been\b/g, 'was').replace(/\bbe\b/g, 'is').replace(/\bhave\b/g, 'has')
      .replace(/\bcontain\b/g, 'contains').replace(/\bequal\b(?! to)/g, 'equals')
  }
  // "For any transfer whose amount ..." and "an MFS cash-out of at least N" name the event kind and a fact.
  const kinds = Object.values(EVENT_NAMES).flat().join('|')
  if (word === 'for any' || word === 'for every') condition = condition.replace(new RegExp(`^(${kinds}) whose `), 'it is a $1 and the ')
  condition = condition.replace(new RegExp(`^((?:it'?s|it is|this is) an? (?:${kinds})) whose (?!(?:event\\.)?success)`), '$1 and the ')
  return condition.replace(new RegExp(`^((?:it'?s|it is|this is) an? (?:${kinds})) of ((?:at least|no more than|more than|less than|at most) \\d+|\\d+(?: taka)? or (?:more|less))`), '$1 and the amount is $2')
}

export function compileRule(rule: SpokenRuleset['rules'][number], lenient = false): CompiledRule {
  const context: LiteralContext = { strings: [], lenient }
  const text = maskStrings(rule.text, context).toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
  const decisionMatch = /\b(approve|hold|decline) it\b/.exec(text)
  if (!decisionMatch) throw new CompilationError('Missing outcome')
  const stop = /(?:don't|do not|dont) check any (?:further|more|other) rules/.test(text)
  if (!stop && !lenient && !/keep checking the rest/.test(text)) throw new CompilationError('Missing stop instruction')
  // The reason is said with the outcome: take the first one after the decision words.
  const reasonAt = (from: number) => Object.entries(reasons)
    .map(([words, code]) => ({ index: text.indexOf(words, from), code }))
    .filter(({ index }) => index >= 0).sort((a, b) => a.index - b.index)[0]?.code
  const reason = reasonAt(decisionMatch.index) ?? reasonAt(0) ?? (lenient ? 'NONE' : undefined)
  if (!reason) throw new CompilationError('Missing outcome reason')
  const decision = decisionMatch[1].toUpperCase() as Decision
  const freeze = /freeze the account/.test(text)
  const conditionText = extractCondition(text)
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

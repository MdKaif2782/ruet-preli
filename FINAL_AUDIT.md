# Night Watch: final specification audit

Deployment: <https://preli-triplets.cseju.cloud> (Node 22 on a VPS, one SQLite file per session). Second deployment of the same code: <https://ruet-preli-triplets.cseju.cloud> (Cloudflare Worker with one SQLite Durable Object per session).
Audited against `specs/Night_Watch_Problem_Statement.pdf` and `specs/Night_Watch_Rule_Language.pdf`, both read in full, including the whole keyword table.

Synthetic results below come from our own tests. They are not official grader scores.

## Requirement, implementation and test matrix

| Requirement (source) | Implementation | Evidence |
| --- | --- | --- |
| `GET /health` returns 200 `{"status":"ok"}` (PS §5) | `src/routes/status.ts` | `test/status.test.ts`; production check with curl |
| One response per event, synchronously, within 8 s (PS §5, §12) | `src/session/object.ts` waits for the event's turn, then answers | Production load test: p95 325 ms, max 654 ms |
| Sessions fully isolated (PS §6) | One Durable Object per `session_id` | Grader isolation dimension (52 checks); session tests |
| Reordering by `seq`, gap timeout from `config.gap_timeout_ms` (PS §6, §6.2) | Pending table plus timer and alarm; the wait is measured from the oldest buffered arrival | Grader out-of-order dimension; smoke gap is about 1.5 s |
| Late copy after give-up gets 409 `STALE_SEQ` (PS §8.4) | `next_seq` cursor check | Grader and smoke (late copy sent 4.2 s later) |
| Duplicate gets the identical first response, even after a rules change (PS §6) | `responses` table stores status and body per seq | Grader idempotency dimension; eviction test |
| Different payload for a known seq gets 409 `PAYLOAD_MISMATCH` (PS §8.4) | Canonical JSON comparison, ignoring `received_at` | `test/session.test.ts` |
| A 400 changes no state and does not take its seq (PS §8.4) | Validation runs before anything is stored | Grader validation dimension (invalid, then valid with the same seq) |
| Error codes MALFORMED_JSON, MISSING_FIELD, INVALID_FIELD, UNKNOWN_TYPE, UNKNOWN_SESSION, UNKNOWN_ACCOUNT (PS §8.4) | `src/validation/index.ts`, session object | `test/validation.test.ts` covers every event type and nested block |
| A 422 takes its seq's turn and a duplicate repeats it (RL §1.8) | Stored like any other response | `test/session.test.ts`, `test/ledger.test.ts` |
| After a failed SESSION_START, the default applies; after a failed RULES_UPDATE, the old rules stay (RL §1.8) | `processEvent` keeps the previous ruleset | Ledger tests |
| Decision pipeline steps 1–7 in order (PS §10.2) | `src/ledger/index.ts` `moneyResponse` | Ledger tests; grader ledger dimension |
| Money in is always credited, even into a frozen account (PS §10.1, §10.5) | Step 1 runs before the frozen check | Grader ledger dimension |
| HOLD reserves the amount; LEGIT captures and credits an INTERNAL receiver; FRAUD releases (PS §10.1, §10.4) | `holds` map and `applyVerdict` | Ledger and restart tests; grader |
| Verdict has no money effect if the event is not an open hold (PS §10.4) | Lookup in history and holds | Ledger tests |
| A FRAUD verdict on any TRANSFER confirms its payee (PS §10.4) | `confirmedFraud` list | Grader consequences dimension |
| Hold capacity per Dhaka clock hour, never returned (PS §10.3) | Key `ts.slice(0,13)`; the count stays after a verdict | Ledger midnight and hour tests |
| Freeze only when the final decision is DECLINE and a matched DECLINE rule freezes (PS §10.2 step 6) | `aggregateMatches().freeze` | Rule and ledger tests |
| Facts: every feature and built-in that an enabled rule reads, including rules skipped by stop; no `event.*` facts (PS §8.2) | `referencedFacts` over all enabled rules | Grader facts dimension (stop and disabled cases) |
| Strict types, missing and null, `not` over a missing fact (RL §1.4) | `src/rules/index.ts` `compare` | Operator tests |
| Priority, then id in code-point order; disabled rules skipped; stop flag (RL §1.2) | `evaluateRules` | Rule tests; grader tie-break check |
| Every keyword of RL §2: 36 event fields, 8 built-ins, 49 features | `src/features/index.ts` | `test/features.test.ts`: per-row expectations and inclusive window edges |
| History includes events from before a RULES_UPDATE (RL §1.6) | History is kept for every processed event | Grader; eviction test |
| Dhaka hour and Dhaka calendar days (RL §1.5) | Fixed +06:00 offset | Feature tests; grader `txn.hour` and `first_seen_days` across midnight |
| English rules compiled to the exact AST (RL §1.7) | `src/compiler/*` | Two internal hand-written corpora (210 and 169 rules), unit tests, Night 0 |

## Changes made in this audit

1. Best-effort compilation. RL §1.8 says a 422 is never the expected answer, and a 422 keeps the old ruleset, so one unreadable rule spoiled the whole update. Now an unreadable leaf never matches and an unreadable rule never matches, so every other rule still applies. A 422 remains only for structurally malformed rulesets.
2. `["NONE"]` never appears next to a fraud family.
3. Duplicate comparison ignores `received_at`, which is delivery metadata.
4. Compiler generalisation:
   - spoken lists whose bare commas take the list's own connector ("A, B, or C");
   - semicolon-separated outer lists with comma-separated inner lists;
   - appositive phrases (", including this one,", ", counted on a calendar in Dhaka,");
   - unit words before "or more" and "or less";
   - polarity of boolean built-ins ("a payee they have paid before", "not made in the customer's home city");
   - feature rows chosen by window, event kinds, operation and filter, with key and include-current relaxed only when exactly one row remains;
   - many field paraphrases;
   - the reason is taken from the outcome clause;
   - the condition is whatever remains after the outcome, freeze and stop clauses are removed, so "Should", "Whenever", "In case" and "For any" openers and any clause order work;
   - a counted list ("three things come together") keeps its own item count when its last item is itself a list.

## Specification ambiguities and our assumptions

- **Several matching rules (unspecified).** The decision is the most severe matched decision: DECLINE over HOLD over APPROVE. `reason_codes` lists the matched rules' unique reasons in evaluation order, without NONE if any fraud family is present. `matched_rules` lists every matched id.
- **Gap timer start.** The wait runs from the arrival of the oldest buffered event, so missing slots before it are given up together.
- **Integers beyond 2^53.** Inputs must be safe integers; larger values are rejected as INVALID_FIELD. The PDFs give no upper bound. Sums use BigInt internally.
- **Customer and account mismatch.** A money event whose account belongs to another customer is INVALID_FIELD. The spec guarantees this never happens in valid traffic.
- **Unparseable wording.** It compiles to "never matches" instead of 422. Guessing is impossible, and 422 is never expected.

## Remaining weaknesses

- The compiler is a deterministic rule-based parser, not a model. Unseen phrasing outside the §1.7 conventions can still produce an unknown fact, which never matches. This is the main residual risk to the facts and rule-engine dimensions.
- Rules that compare one fact with another fact (for example "the new device is something other than the device used") are outside the language and do not compile.
- The primary service runs on a single VPS shared with other applications, with no swap and no Cloudflare protection in front. Availability over the 48-hour window depends on that machine. The Cloudflare Worker deployment holds separate state and is not an automatic fallback.

## Submission readiness

- All tests pass (see TEST_REPORT.md).
- Production passes Night 0 (7/7), the smoke suite and the independent grader (813/813).
- The deploy script refuses to deploy after 2026-12-10 22:00 Asia/Dhaka.

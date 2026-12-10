# Night Watch: test report

Measured on 2026-12-10 (about 18:48 Asia/Dhaka) at commit `6459483`, deployed as Cloudflare version `e49313b7-1a82-4329-a401-3d6d8d0bb255`.

Everything below is our own testing. The organisers provide no grader or hidden test set before the deadline, so **none of these figures is an official score**. The only official material tested is the Night 0 fixture.

## Local suite (Vitest)

Typecheck passes. 772 of 772 tests pass, 0 fail.

| File | Tests | Covers |
| --- | ---: | --- |
| `test/compiler-corpus.test.ts` | 211 | Internal corpus, round 1: hand-written English rules and expected ASTs |
| `test/compiler-corpus-2.test.ts` | 170 | Internal corpus, round 2: adversarial wording |
| `test/compiler.test.ts` | 162 | Operators, grouping, field and feature phrases |
| `test/validation.test.ts` | 116 | Required fields, types, error codes |
| `test/features.test.ts` | 74 | Keyword table rows and window edges |
| `test/ledger.test.ts` | 15 | Pipeline, holds, verdicts, freeze, capacity |
| `test/session.test.ts` | 10 | Workers runtime: ordering, duplicates, eviction, concurrency |
| `test/status.test.ts` | 8 | Health and status routes |
| `test/robustness.test.ts` | 6 | Best-effort compilation, reason aggregation |

## Compiler corpora

Both corpora were written by our own AI agents from the specification, not from compiler output. They show generalisation over the wordings we thought of, not over the organisers' wordings.

| Corpus | Failures when first run | Now |
| --- | ---: | ---: |
| Round 1 (210 rules) | up to 14 across successive runs | 0 |
| Round 2 (169 rules) | 31 | 0 |

The compiler was fixed against these failures, so a 100% pass rate on them is expected and is not an estimate of hidden-test accuracy.

Keyword coverage: every event field, all 8 built-in facts and every feature row of the keyword table appears in at least one rule in these corpora.

## Synthetic grader (`scripts/grader.mjs`)

813 of 813 checks pass, both locally and in production. Expected answers were computed by hand from the specification.

| Dimension | Checks | Passed |
| --- | ---: | ---: |
| Facts and features | 99 | 99 |
| Rule engine | 216 | 216 |
| Concurrency | 194 | 194 |
| Out-of-order | 66 | 66 |
| Consequences | 19 | 19 |
| Ledger | 93 | 93 |
| Idempotency | 40 | 40 |
| Validation | 34 | 34 |
| Isolation | 52 | 52 |

## Production verification

- `GET /health`: 200 `{"status":"ok"}`.
- Night 0 replay: 7 of 7 deliveries match (mean 168 ms, max 580 ms).
- Smoke suite: all 8 scenarios pass (funds race, isolation, cached duplicate, payload mismatch, 1500 ms gap, pending duplicate, stale seq, invalid then corrected). Gap request: 1661 ms.
- Load: 273 requests from 3 concurrent nights in bursts of 30: p50 203 ms, p95 318 ms, p99 561 ms, max 584 ms. The limit is 8 s.

Latencies include network transit from the development machine.

## Remaining weaknesses

- Unseen phrasing can still compile to an unknown fact that never matches. This is the main risk.
- A nested list that is not the last item of a counted list has no defined end in the specification, so it may group differently from what the desk meant.
- Rules that compare one fact with another are outside the language and do not compile.
- Assumptions for ambiguities (multiple matching rules, gap timer start, very large integers) are listed in FINAL_AUDIT.md.

## Performance phase (19:01 Asia/Dhaka)

No production change. Re-verified on the same deployment: 772/772 tests, grader 813/813, Night 0 7/7, smoke 8/8. Details are in PERFORMANCE_REPORT.md.

## Self-hosted deployment (19:17)

<https://preli-triplets.cseju.cloud>: grader 813/813, Night 0 7/7, smoke 8/8, restart and kill -9 persistence checks pass. See PERFORMANCE_REPORT.md, including the `Python-urllib` block by Cloudflare's proxy.

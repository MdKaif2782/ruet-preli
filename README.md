# Night Watch

A deterministic banking rule service for the RUET Night Watch preliminary round, hosted at <https://preli-triplets.cseju.cloud> (self-hosted Node server). The same code also runs as a Cloudflare Worker at <https://ruet-preli-triplets.cseju.cloud>.

## API

- GET /health returns HTTP 200 with {"status":"ok"}.
- POST /decide accepts an official Night Watch event and returns its decision synchronously.
- GET /hello checks the supplementary D1 and R2 bindings.

All sessions use separate SQLite Durable Objects. Pending events, sequence progression, exact response replays, rules, balances, reservations, freezes and history survive object eviction. A synchronous SQL transaction commits each decision and its state changes together. Waiting for missing sequences happens outside those transactions. Timers use wall time, while banking features and capacity use event timestamps in Bangladesh time.

## Develop and test

Requires Node.js 22.18 or later and npm.

```sh
npm ci
npm run typecheck
npm test
npm run dev
npm run replay -- http://localhost:8787
npm run smoke -- http://localhost:8787
npm run grade -- http://localhost:8787
```

`npm run grade` is an independent synthetic grader. It plays nine nights with hand-computed expected answers and reports pass rates by scoring dimension. Its expectations come from the specification, not from `src/`. Results are in TEST_REPORT.md and the specification audit is in FINAL_AUDIT.md.

Vitest runs pure module tests and Workers runtime integration tests. The HTTP replay follows Night 0 delivery waves and checks every graded field. The smoke suite tests concurrency, balances, isolation, gaps, duplicates and corrected invalid requests with fresh session IDs.

## Source layout

- src/api validates and routes requests to the session object.
- src/session owns durable sequencing, pending requests and response caching.
- src/validation implements required fields and supported value types.
- src/compiler resolves English phrases and builds typed rule conditions.
- src/rules evaluates conditions, priorities, stop flags and outcomes.
- src/features contains the complete machine-readable keyword registry.
- src/ledger implements the official decision pipeline and banking state.
- specs contains the supplied official PDFs and Night 0 fixture.
- IMPLEMENTATION_CHECKLIST.md records requirements, audit evidence and assumptions.

Compilation happens on SESSION_START and RULES_UPDATE. Because a 422 is never the expected answer and discards the whole update, the compiler works best-effort: a phrase it cannot read becomes a condition that never matches, and the rest of the ruleset still applies. Only a structurally malformed ruleset returns the official 422 and keeps default-only or previous rules. The compiler is deterministic and uses no external model API.

## Deployment

The primary deployment is a Node 22 server on a VPS behind nginx, with one SQLite file per session (`server/`). The domain points straight at the server (DNS only, no Cloudflare proxy). Deploy it with `VPS_HOST=user@host server/deploy-vps.sh`.

### Cloudflare Worker (second deployment)

Set local credentials in .env using .env.example. Run npm run deploy before the contest deadline. The script loads credentials without executing the file as shell code, reuses the named project resources, applies D1 migrations and deploys the Worker and SQLite Durable Object migration.

```sh
npm run deploy
npm run replay -- https://ruet-preli-triplets.cseju.cloud
npm run smoke -- https://ruet-preli-triplets.cseju.cloud
```

D1 and R2 remain available for diagnostics. Authoritative decisions use the session object. Local credentials, Wrangler state, generated bindings, dependencies and test caches are ignored by Git.

The deployment script locks at 2026-12-10 22:00 Asia/Dhaka. The deployed service is intended to remain available through 2026-12-12 22:00 Asia/Dhaka. Source commits must also stop at the deadline.

## Specification assumptions

The PDFs omit general aggregation of multiple matching outcomes. The evaluator chooses DECLINE over HOLD over APPROVE, retains every matched ID in evaluation order, and deduplicates reasons in first-match order. NONE is dropped when a fraud family is also reported.

Numeric inputs are validated as safe JSON integers. Intermediate feature sums and percentages use BigInt. Results outside the JavaScript safe integer range remain a limitation because the official numeric upper bound is unspecified.

Payload equality includes all supplied fields except received_at, which is delivery metadata, and ignores object-key ordering. Unlisted event properties are ignored by fact resolution. Gap expiry uses the oldest buffered request's actual arrival time and skips missing slots before the lowest buffered sequence.

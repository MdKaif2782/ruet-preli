# Night Watch — Team Triplets

**Night Watch** is a deterministic, real-time financial rule and ledger engine built for the RUET CSE Fest 2K27 AI Hackathon (Mission 01: Online Preliminary). It compiles spoken English fraud policies into typed abstract syntax trees (ASTs) at session start and mid-night rule updates, reorders unreliable and concurrent network deliveries per session, computes windowed behavioral features in Bangladesh Standard Time (`UTC+06:00`), and enforces atomic financial state transitions across deposits, holds, captures, releases, account freezes, and confirmed fraudster tracking.

- **Verified Production Endpoint:** `https://preli-triplets.cseju.cloud` (`GET /health`, `POST /decide`)
- **Primary Runtime:** Self-hosted Node.js 22 HTTPS service behind `nginx`, using embedded per-session SQLite (`node:sqlite`, WAL mode)

---

## Verified results

> [!NOTE]
> All metrics below are **internal verification results** from our automated test suites, independent synthetic grader, and production benchmarks. The organizers do not expose a live leaderboard or pre-deadline grader, so **none of these figures is an official competition score**. Historical load measurements from the earlier Cloudflare Worker deployment are explicitly separated from the latest direct VPS measurements.

| Metric | Result | Scope & Source |
|---|---|---|
| Local regression tests | **772 / 772** passed | 754 unit + 18 Workers-runtime tests ([TEST_REPORT.md](TEST_REPORT.md)) |
| Independent synthetic grader | **813 / 813** checks passed | 9 simulated nights across all 9 scoring dimensions ([scripts/grader.mjs](scripts/grader.mjs)) |
| Night 0 replay | **7 / 7** deliveries matched | Official practice night including wave `[4, 3]` ([specs/Night_Watch_Night_0.json](specs/Night_Watch_Night_0.json)) |
| Production smoke scenarios | **8 / 8** passed | Funds race, isolation, duplicates, gaps, validation ([scripts/smoke.mjs](scripts/smoke.mjs)) |
| Round-2 adversarial compiler failures resolved | **31 / 31** resolved | 169-rule adversarial paraphrase corpus ([test/compiler-corpus-2.test.ts](test/compiler-corpus-2.test.ts)) |
| Warm request median from Dhaka (current VPS) | **54–55 ms** (p95: **57–63 ms**) | Direct Node.js VPS, reused TLS ([PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md)) |
| First-session request median (current VPS) | **66–74 ms** | Direct Node.js VPS `SESSION_START` ([PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md)) |
| Previous production load test (historical Worker) | **273** requests | 3 concurrent nights in bursts of 30 ([PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md)) |
| Previous production load p95 (historical Worker) | **318 ms** | Earlier Cloudflare Worker verification run ([TEST_REPORT.md](TEST_REPORT.md)) |
| Previous production load maximum (historical Worker) | **584 ms** | Earlier Cloudflare Worker verification run ([TEST_REPORT.md](TEST_REPORT.md)) |
| Competition request timeout | **8,000 ms** | Official per-`/decide` SLA ([Problem Statement §12](specs/Night_Watch_Problem_Statement.pdf)) |

---

## Contents

1. [System architecture](#system-architecture)
2. [Request processing lifecycle](#request-processing-lifecycle)
3. [Natural-language compiler](#natural-language-compiler)
4. [Messy event delivery and concurrency](#messy-event-delivery-and-concurrency)
5. [Financial correctness](#financial-correctness)
6. [Specification coverage](#specification-coverage)
7. [Testing methodology](#testing-methodology)
8. [Adversarial compiler validation](#adversarial-compiler-validation)
9. [Performance engineering](#performance-engineering)
10. [Engineering decisions and trade-offs](#engineering-decisions-and-trade-offs)
11. [Known limitations](#known-limitations)
12. [Technical conclusion](#technical-conclusion)

---

## System architecture

The production deployment at `https://preli-triplets.cseju.cloud` runs a single bundled Node.js 22 server ([server/node.ts](server/node.ts)) behind `nginx` TLS termination ([server/nginx.conf](server/nginx.conf)), without a Cloudflare proxy in front. Each `session_id` maps deterministically via SHA-256 to an isolated `NightSession` owner ([src/session/object.ts](src/session/object.ts)) and its own SQLite database file in WAL mode.

Inside each session, the **compilation path** (`SESSION_START` and `RULES_UPDATE`) is strictly separated from the **financial transaction path** (money-in, money-out, and `ANALYST_VERDICT` events):

```mermaid
flowchart TB
    Client["Incoming Bank Events (HTTPS)"] --> Nginx["nginx TLS Termination (proxy_next_upstream off)"]
    Nginx --> NodeHTTP["Node.js 22 HTTP Server & Hono Router (server/node.ts, src/index.ts)"]
    NodeHTTP -->|GET /health| Health["Liveness Check (src/routes/status.ts)"]
    NodeHTTP -->|POST /decide| Validation["Stateless Envelope & Schema Validation (src/api/decide.ts, src/validation/index.ts)"]

    Validation -->|400 MALFORMED_JSON / MISSING_FIELD / INVALID_FIELD / UNKNOWN_TYPE| Client
    Validation -->|Valid Event| Router["Session Routing by session_id (openSession)"]

    Router --> SessionOwner["NightSession Single-Owner Actor (src/session/object.ts)"]

    subgraph SessionState["Per-Session Durable Boundary (SQLite WAL: sha256(session_id).db)"]
        Responses[("responses table: seq, payload, status, body")]
        Pending[("pending table: seq, payload, arrived")]
        SessionRow[("session table: next_seq, state")]
    end

    SessionOwner -->|Duplicate / Conflict Check| Responses
    SessionOwner -->|Session & Account Check| SessionRow
    SessionOwner -->|Buffer by seq| Pending
    Pending -->|In-Order Drain Loop + 1500 ms Gap Timer| Drain["Sequential Event Processor (processEvent)"]

    subgraph CompilePath["Compilation Path (SESSION_START / RULES_UPDATE)"]
        Compiler["Deterministic English Compiler (src/compiler/index.ts, phrases.ts)"]
        CompiledRules["Typed CompiledRuleset AST"]
        Compiler --> CompiledRules
    end

    subgraph TxnPath["Financial Transaction Path (Money & Verdict Events)"]
        Features["Feature & Built-in Extractor (src/features/index.ts)"]
        Evaluator["Rule Evaluator: priority + id code-point order (src/rules/index.ts)"]
        Ledger["Financial Ledger: Deposits, Freeze, Funds, Holds, Verdicts (src/ledger/index.ts)"]
        Features --> Evaluator --> Ledger
    end

    Drain -->|SESSION_START / RULES_UPDATE| Compiler
    Drain -->|Money / ANALYST_VERDICT| Features
    CompiledRules -->|Persist Ruleset| SessionRow
    Ledger -->|Atomic transactionSync Commit| SessionState
    Drain -->|Resolve In-Memory Waiters| Client
```

While [src/session/object.ts](src/session/object.ts) retains the `DurableObject` class shape via a minimal shim ([server/cloudflare-shim.ts](server/cloudflare-shim.ts)), the primary production architecture is the direct Node.js + per-session SQLite deployment described above.

---

## Request processing lifecycle

Every `POST /decide` request passes through stateless validation before touching any session state, then enters idempotency/sequence checks, buffers in `pending` if higher than `next_seq`, and executes state mutations inside a synchronous SQLite `BEGIN ... COMMIT` transaction (`transactionSync`). Waiting for missing sequence numbers occurs strictly outside database transactions so concurrent arrivals never block SQLite writes.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client / Grader
    participant V as Validation (src/validation)
    participant S as NightSession (src/session)
    participant DB as SQLite WAL (.db)
    participant L as Compiler / Ledger (src/compiler, src/ledger)

    C->>V: POST /decide (JSON event)
    V->>V: Validate JSON, envelope, event fields, safe integers, timestamps
    alt Invalid syntax or schema
        V-->>C: 400 (MALFORMED_JSON / MISSING_FIELD / INVALID_FIELD / UNKNOWN_TYPE)
    else Valid event schema
        V->>S: Route to session_id owner
        S->>DB: Query responses WHERE seq = event.seq
        alt Already committed
            S->>S: Canonical JSON compare (excluding received_at)
            alt Payload matches
                S-->>C: Replay exact cached status & JSON body
            else Payload differs
                S-->>C: 409 PAYLOAD_MISMATCH
            end
        else Not yet committed
            S->>DB: Read session row (next_seq, state)
            alt No session & not (SESSION_START seq=1)
                S-->>C: 400 UNKNOWN_SESSION
            else event.seq < next_seq
                S-->>C: 409 STALE_SEQ
            else Account missing or customer mismatch
                S-->>C: 400 UNKNOWN_ACCOUNT / INVALID_FIELD
            else Acceptable seq
                S->>DB: Check pending; INSERT INTO pending(seq, payload, arrived)
                S->>S: Register Promise waiter in waiters[seq]
                loop drain() while pending.seq == next_seq OR gap_timeout_ms elapsed
                    S->>DB: Reconstruct history from responses ORDER BY seq
                    rect rgb(235, 245, 255)
                        Note over S,DB: Atomic SQLite Transaction Boundary (BEGIN ... COMMIT)
                        S->>L: processEvent(state, event)
                        L-->>S: EventResult + mutated balances / holds / frozen / ruleset
                        S->>DB: UPDATE session (next_seq = seq + 1, state)
                        S->>DB: INSERT INTO responses (seq, payload, status, body)
                        S->>DB: DELETE FROM pending WHERE seq = event.seq
                    end
                    S-->>C: Resolve all waiters[seq] with deterministic response
                end
            end
        end
    end
```

---

## Natural-language compiler

The spoken-English rule compiler ([src/compiler/index.ts](src/compiler/index.ts), [src/compiler/phrases.ts](src/compiler/phrases.ts), [src/compiler/types.ts](src/compiler/types.ts)) translates natural-language rules into typed ASTs conforming to `Night Watch Rule Language §1.1–§1.7` and the full §2 keyword table (36 `event.*` fields, 8 built-in facts, and 49 `f.*` historical features).

```mermaid
flowchart LR
    Raw["Spoken Rule Text"] --> Mask["1. Quoted Literal Masking (zq0z...)"]
    Mask --> Outcome["2. Outcome, Reason, Freeze & Stop Extraction"]
    Outcome --> Extract["3. Condition Clause Extraction & Opener Normalization"]
    Extract --> Shield["4. Phrase Shielding & List Value Masking (zp0z...)"]
    Shield --> Tokenize["5. Grammar Tokenization (all/any/not/both/either/comma/semi)"]
    Tokenize --> Parse["6. Recursive-Descent AST Builder (precedence & counted-list absorb)"]
    Parse --> Leaf["7. Leaf Comparison & Feature Semantic Signature Resolver"]
    Leaf --> Guard["8. Best-Effort Fallback (strict -> lenient UNCOMPILED -> never-match)"]
    Guard --> AST["CompiledRule AST"]
```

### Compiler stages and guarantees

- **Quoted literal masking:** `maskStrings` extracts double-quoted literals via `JSON.parse` before any lowercasing or keyword scanning, substituting `zq<n>z` placeholders. Embedded trap strings such as `"hold it as mule activity"`, `"and don't check any further rules"`, `"either this or that"`, or Bangla text (`"টাকা দিন, এখনই!"`) are preserved byte-for-byte and cannot trigger false outcomes or group splits.
- **Condition and outcome extraction:** `compileRule` locates the decision verb (`approve it`, `hold it`, `decline it`), captures `stop` (`don't check any further rules` vs `keep checking the rest`), selects the first fraud reason appearing after the decision phrase (avoiding traps in quoted strings or preceding context), and detects `freeze the account`. `extractCondition` removes outcome, freeze, and stop clauses regardless of sentence position, then strips condition openers (`if`, `when`, `whenever`, `in case`, `should`, `for any`, `for every`) and normalizes subjunctive verbs (`should ... be` -> `is`) and shorthand (`for any transfer whose ...`, `an MFS cash-out of at least N`).
- **Feature semantic signatures:** Rather than hardcoding one phrasing per feature ID, `resolveFact` extracts a semantic tuple—`(window, types, operation, key, includeCurrent, filter)`—and matches it against `FEATURE_DEFINITIONS` ([src/features/index.ts](src/features/index.ts)). `key` and `includeCurrent` are relaxed only when a single row remains and explicit inclusion/exclusion is not violated. Unlisted windows or undefined measures (such as "risk score") resolve to `unknown.<slug>`.
- **Tokenization & logical precedence:** `tokenizeCondition` protects parenthesized event lists (`(transfers, MFS cash-outs, card payments or bill payments)`), `or more`/`or less`/`missing or null` boundaries, and list-operator rhs literals (`zp<n>z`), then merges comma-delimited continuations (`CONTINUATION`). In `parseCondition`, bare commas inherit the next explicit connector in the same list (defaulting to `and`), and `and` binds tighter than `or`.
- **Nested and counted condition groups:** Paired combinators (`both ... and`, `either ... or`), explicit groups (`all of these:`, `any one of these:`), parentheses, and counted groups (`three things come together:`) support up to and beyond 5 levels of nesting. Outer semicolon-delimited lists track `semicolonDepth`, while counted groups use an `absorb` counter on their final item so nested semicolon lists inside that item stay scoped to it.
- **Negation & natural boolean polarity:** `it is not the case that` emits `{ not: ... }`; `is not equal to` / `is something other than` emit `neq`; `is none of` emits `not_in`. `parseLeaf` resolves natural boolean polarity for `counterparty.is_new` ("paid before" -> `false`, "never paid before" -> `true`), `counterparty.confirmed_fraud`, `txn.geo_is_home` ("outside home city" -> `false`), and `event.success` ("login failed" -> `false`), while letting explicit typed comparisons (`equals the number 1`) take precedence.
- **Unknown-fact handling & best-effort compilation:** Under `Rule Language §1.4` and `§1.8`, unknown facts read as missing (making all operators except `is_missing` evaluate to `false`), and `422 COMPILATION_FAILED` is never the expected response because it discards the entire `RULES_UPDATE`. `compileBestEffort` tries strict compilation, then lenient compilation (turning unparseable leaves into `{ fact: 'unknown.uncompiled', op: 'eq', value: null }`), and finally a never-matching rule (`{ any: [] }`), reserving `422` strictly for structurally malformed ruleset objects.
- **Deterministic evaluation:** [src/rules/index.ts](src/rules/index.ts) sorts enabled rules by ascending `priority` and ties by Unicode scalar `codePointAt(0)` order on `id` (`compareRuleIds`). Evaluation enforces strict JSON type equality, `BigInt`/safe-integer comparisons, Unicode NFC lowercasing for `contains_any`, `stop` short-circuiting, `DECLINE > HOLD > APPROVE` severity aggregation, and `reason_codes` deduplication (dropping `NONE` whenever any fraud family matched).

### Real-schema AST example

From the official Night 0 practice night ([specs/Night_Watch_Night_0.json](specs/Night_Watch_Night_0.json), rule `R-ATO-03`), spoken input:

```json
{
  "id": "R-ATO-03",
  "priority": 20,
  "enabled": true,
  "text": "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest."
}
```

Compiles to the exact `CompiledRule` AST ([src/compiler/types.ts](src/compiler/types.ts)):

```json
{
  "id": "R-ATO-03",
  "priority": 20,
  "enabled": true,
  "when": {
    "all": [
      { "fact": "f.failed_logins_45m", "op": "gte", "value": 2 },
      { "fact": "f.mins_since_sim_swap", "op": "lte", "value": 60 }
    ]
  },
  "then": {
    "decision": "HOLD",
    "reason": "ACCOUNT_TAKEOVER",
    "freeze": false
  },
  "stop": false
}
```

### Why deterministic parsing instead of an external LLM

We deliberately chose a deterministic rule-based parser over delegating rule compilation or event decisions to an external LLM API:

1. **Latency margin:** `compileRuleset` executes in sub-millisecond CPU time (and caches up to 128 compiled rulesets in memory per process), preserving nearly the entire `8,000 ms` request budget for network transit and sequence-gap waits. External LLM calls would introduce variable tail latency and risk timeouts during `RULES_UPDATE` bursts.
2. **48-hour reliability:** With no outbound model API dependency, the engine cannot fail due to third-party rate limits, API outages, or credential expiration during the 48-hour evaluation window.
3. **Exact reproducibility:** `Problem Statement §2` requires identical outputs for identical nights. Deterministic parsing guarantees zero stochastic drift across retries, restarts, or duplicate deliveries.
4. **Prompt-injection immunity:** Untrusted customer strings (`event.memo`, `counterparty.name`) are masked before compilation and treated strictly as data during rule evaluation.

No experimental or hybrid LLM fallback path is implemented or deployed.

---

## Messy event delivery and concurrency

Night Watch handles out-of-order arrivals, packet loss, duplicate deliveries, conflicting payloads, and 30-request concurrency rushes inside [src/session/object.ts](src/session/object.ts):

- **Strict sequence ordering:** Each session persists `next_seq`. Incoming valid events with `seq > next_seq` are inserted into `pending(seq, payload, arrived)` and attach a callback to the in-memory `waiters` map. The `drain()` loop only pops `ORDER BY seq LIMIT 1` when `pending.seq === next_seq` or the gap timer expires.
- **Gap timeout handling:** When `pending.seq > next_seq`, `drain()` waits until `MIN(arrived) + config.gap_timeout_ms` (`1,500 ms`, measured from the oldest buffered event's arrival). Once expired, missing slots before the lowest buffered `seq` are skipped together and `next_seq` advances to `event.seq + 1`.
- **Stale sequence rejection:** Any event arriving with `event.seq < session.next_seq` (after its slot was already processed or skipped) receives HTTP `409 STALE_SEQ` with no state mutation.
- **Duplicate response replay & conflicting duplicates:** Before buffering, `fetch()` strips delivery metadata `received_at` and computes a canonical key-sorted JSON string (`canonical()`). If `seq` exists in `responses`, identical payloads immediately replay the exact original `status` and `body`—even after a mid-night `RULES_UPDATE`—while differing payloads return `409 PAYLOAD_MISMATCH`. Duplicates arriving while the first copy is still waiting in `pending` attach to `waiters[seq]` and receive the same resolved response.
- **Session isolation & double-spend prevention:** Each `session_id` has its own `NightSession` instance and its own `<sha256(session_id)>.db` SQLite file. Because `drain()` processes one event at a time synchronously for a session, two concurrent withdrawals from the same account cannot interleave balance checks and debits.
- **Persistence after restart:** SQLite runs with `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL`. `session` (balances, holds, frozen accounts, `confirmedFraud`, `holdsPerHour`, compiled ruleset, `next_seq`), `pending`, and `responses` all survive process restarts, `kill -9`, and idle session eviction (`15 min` idle close in [server/node.ts](server/node.ts)). On reopen, `NightSession` reschedules any pending gap timer (`this.schedule()`) and reconstructs `history` from `responses ORDER BY seq`.

### Out-of-order arrival example (`1, 3, 2` -> processed `1, 2, 3`)

```mermaid
sequenceDiagram
    participant C as Network Waves
    participant S as NightSession (next_seq = 1)
    participant DB as SQLite (pending / responses)

    C->>S: seq=1 (SESSION_START)
    S->>DB: INSERT pending(seq=1); drain() commits seq=1, next_seq=2
    S-->>C: HTTP 200 ACK (seq=1)

    C->>S: seq=3 arrives early (out of order)
    S->>DB: INSERT pending(seq=3, arrived=T0)
    S->>S: Arm gap timer (T0 + 1500 ms); HTTP request awaits waiters[3]
    Note over S: seq=3 > next_seq(2), so drain() halts

    C->>S: seq=2 arrives (before T0 + 1500 ms)
    S->>DB: INSERT pending(seq=2, arrived=T1)
    S->>S: drain() wakes up
    S->>DB: BEGIN -> processEvent(seq=2) -> COMMIT (next_seq=3)
    S-->>C: Resolve waiters[2] -> HTTP 200 (seq=2)
    S->>DB: BEGIN -> processEvent(seq=3) -> COMMIT (next_seq=4)
    S-->>C: Resolve waiters[3] -> HTTP 200 (seq=3)
```

### Atomic ledger transactions

Each state transition inside `drain()` executes within `storage.transactionSync(() => { ... })` (`BEGIN` / `COMMIT` / `ROLLBACK` in [server/node.ts](server/node.ts)):

1. Reconstruct `state.history` from `responses ORDER BY seq`.
2. Execute `processEvent(state, event)` synchronously (compile ruleset, apply verdict, or evaluate financial pipeline).
3. Persist `session` (`next_seq = event.seq + 1` and serialized `state` with `history: []` to keep the row compact).
4. Insert `(seq, payload, status, body)` into `responses` and delete `seq` from `pending`.

If any step throws, `ROLLBACK` restores the exact pre-event state, guaranteeing that ledger mutations and cached idempotent replies never diverge.

---

## Financial correctness

The financial pipeline in [src/ledger/index.ts](src/ledger/index.ts) (`processEvent`, `moneyResponse`, `applyVerdict`) implements `Problem Statement §10.1–§10.5` in exact precedence order:

1. **Deposits (`SALARY_CREDIT`, `REMITTANCE_IN`):** Credited immediately (`state.balances[account_id] += amount`), even when the account is frozen. Returns `APPROVE` with `reason_codes: ["NONE"]`, `matched_rules: []`, and `facts: {}` without evaluating fraud rules.
2. **Frozen accounts:** For money-out events (`TRANSFER`, `MFS_CASHOUT`, `CARD_TXN`, `BILL_PAY`), if `account_id` is in `state.frozen`, immediately returns `DECLINE` with `["ACCOUNT_FROZEN"]`.
3. **Available funds:** If `state.balances[account_id] < event.amount`, immediately returns `DECLINE` with `["INSUFFICIENT_FUNDS"]`.
4. **Rule evaluation:** Computes `referencedFacts(state.ruleset)` across all enabled rules (even those skipped by `stop` flags or short-circuiting), strips `event.*` fields from the response `facts` object, and runs `evaluateRules`.
5. **Hold capacity:** If the rule decision is `HOLD` and `holdsPerHour[event.ts.slice(0, 13)] >= config.hold_capacity_per_hour` (Dhaka clock hour), converts the decision to `APPROVE` and `reason_codes` to `["HOLD_CAPACITY_EXCEEDED"]`, keeping `matched_rules` intact. Capacity is never refunded on analyst verdict and resets cleanly across Dhaka hour/day boundaries.
6. **Freeze:** Only if the final decision is `DECLINE` and at least one matched `DECLINE` rule has `freeze: true`, `account_id` is added to `state.frozen` and `actions` emits `[{ type: "FREEZE", account_id }]`.
7. **Balance reservations & internal credits:** `APPROVE` deducts `amount` from `balances[account_id]` (and immediately credits `counterparty.account_id` on `INTERNAL` transfers). `HOLD` deducts `amount` from available `balances[account_id]` and stores `{ accountId, amount, recipient? }` in `holds[seq]`. `DECLINE` leaves balances unchanged.
8. **Analyst verdicts & confirmed fraudster tracking:** `ANALYST_VERDICT` looks up `ref_seq` in `history`. A `FRAUD` verdict on any `TRANSFER` (whether previously approved, held, or declined) permanently adds `counterparty.account_id` to `confirmedFraud` (`counterparty.confirmed_fraud === true` thereafter). If `holds[ref_seq]` is still open: `LEGIT` captures the hold (and credits `hold.recipient` on `INTERNAL` transfers); `FRAUD` releases `hold.amount` back to `hold.accountId`; the hold is then deleted so repeated verdicts are no-ops.

### Held transaction state lifecycle

```mermaid
stateDiagram-v2
    [*] --> Evaluated : Money-Out Event passes Steps 1-3
    Evaluated --> Declined : Final decision DECLINE (no balance change, freeze if rule requests)
    Evaluated --> Approved : Final decision APPROVE (debit sender, credit INTERNAL payee)
    Evaluated --> ApprovedOverflow : Rule HOLD but holdsPerHour >= capacity (HOLD_CAPACITY_EXCEEDED, debit sender)
    Evaluated --> Held : Final decision HOLD within capacity (reserve amount, increment holdsPerHour)

    Held --> Captured : ANALYST_VERDICT LEGIT (hold closed, credit INTERNAL payee if applicable)
    Held --> Released : ANALYST_VERDICT FRAUD (hold closed, refund sender, mark payee confirmedFraud if TRANSFER)
    Captured --> Captured : Repeated ANALYST_VERDICT (no money effect)
    Released --> Released : Repeated ANALYST_VERDICT (no money effect)
```

### Numerical double-spend prevention example

Suppose account `A-1` opens with `10,000` Taka and two concurrent transfer requests arrive:

- **Seq 2 (`6,000` Taka):** Passes Steps 1–3 (`10,000 >= 6,000`), matches a `HOLD` rule within hourly capacity. Available balance becomes `10,000 - 6,000 = 4,000` Taka (`balance_after: 4000`), and `holds[2]` reserves `6,000` Taka. Both commit atomically.
- **Seq 3 (`5,000` Taka):** Enters `drain()` strictly after Seq 2 commits. Step 3 checks available balance `4,000 < 5,000` and returns `DECLINE` (`INSUFFICIENT_FUNDS`, `balance_after: 4000`). The `6,000` Taka reserved by Seq 2 cannot be spent twice.
- **Seq 4 (`ANALYST_VERDICT` `FRAUD` on `ref_seq: 2`):** Releases `6,000` Taka back to `A-1`, restoring available balance to `10,000` Taka (and marking the transfer payee in `confirmedFraud`).

---

## Specification coverage

The table below maps the official scoring dimensions (`Problem Statement §11`, 100 marks total) and core API/language contracts to their implementation and internal verification evidence. Detailed requirement-by-requirement traceability is maintained in [FINAL_AUDIT.md](FINAL_AUDIT.md) and [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md).

| Scoring Dimension / Spec Area | Weight / Ref | Implemented Mechanism | Source Module(s) | Verification Method | Verified Result |
|---|---|---|---|---|---|
| **Facts & features** | 18 marks (RL §1.5–1.6, §2) | All 36 `event.*` fields, 8 built-ins, 49 `f.*` features; inclusive `[t-W, t]` windows; Dhaka `+06:00` hour/day; `referencedFacts` across disabled/stop rules | [src/features/index.ts](src/features/index.ts), [src/rules/index.ts](src/rules/index.ts) | Unit keyword/edge tests + Grader Nights A, A2, G + Night 0 | **74/74** feature tests; **99/99** grader checks |
| **Rule engine** | 14 marks (RL §1.1–1.4, §1.7–1.8) | Deterministic English-to-AST compiler, strict types, `priority` + code-point `id` sort, `stop`, `DECLINE > HOLD > APPROVE`, best-effort compilation | [src/compiler/index.ts](src/compiler/index.ts), [src/compiler/phrases.ts](src/compiler/phrases.ts), [src/rules/index.ts](src/rules/index.ts) | Round 1 & 2 corpora + operator/robustness tests + Grader Nights A, A2, P | **549/549** compiler/corpus/robustness tests; **216/216** grader checks |
| **Concurrency** | 12 marks (PS §3, §6.2, §12) | Single-owner `NightSession`, serialized `drain()` loop, synchronous `transactionSync` commits | [src/session/object.ts](src/session/object.ts), [server/node.ts](server/node.ts) | 30-request shuffled bursts + Workers integration + Smoke + Grader Night D | **194/194** grader checks; **10/10** session integration tests |
| **Out-of-order handling** | 12 marks (PS §6, §6.2) | `pending` SQLite buffer, `MIN(arrived) + gap_timeout_ms` (`1500 ms`), `409 STALE_SEQ` | [src/session/object.ts](src/session/object.ts) | Night 0 `[4, 3]` wave + Smoke 1500 ms gap + Grader Night F | **66/66** grader checks; **7/7** Night 0 |
| **Consequences (Taka)** | 12 marks (PS §6.1, §10.4, §11.1) | Exact rule enforcement, `FRAUD` verdict marks `confirmedFraud` payee across all transfer outcomes | [src/ledger/index.ts](src/ledger/index.ts), [src/features/index.ts](src/features/index.ts) | Grader Night B (`counterparty.confirmed_fraud` after `HOLD` & `DECLINE`) | **19/19** grader checks |
| **Ledger** | 10 marks (PS §10.1–10.5) | 7-step pipeline: deposits -> freeze -> funds -> rules -> Dhaka hourly capacity -> freeze action -> reserve/debit/capture/release | [src/ledger/index.ts](src/ledger/index.ts) | Ledger unit suite + Restart/eviction hold checks + Grader Nights A, B | **15/15** ledger tests; **93/93** grader checks |
| **Idempotency** | 9 marks (PS §6, §8.4, RL §1.8) | Canonical JSON (ignoring `received_at`) in `responses` & `pending`; `409 PAYLOAD_MISMATCH`; cached `422` | [src/session/object.ts](src/session/object.ts) | Duplicate replay across `RULES_UPDATE`, eviction, pending duplicates (Grader Night C, F) | **40/40** grader checks |
| **Validation** | 7 marks (PS §7, §8.4) | Stateless schema, type, safe-integer, timestamp, enum, and session/account checks; `400` leaves `seq` unconsumed | [src/validation/index.ts](src/validation/index.ts), [src/api/decide.ts](src/api/decide.ts) | Exhaustive field/type matrix + Grader Night C invalid-then-valid | **116/116** validation tests; **34/34** grader checks |
| **Isolation** | 6 marks (PS §6) | Per-`session_id` `NightSession` and isolated `<sha256>.db` SQLite file | [server/node.ts](server/node.ts), [src/session/object.ts](src/session/object.ts) | Interleaved multi-session same-account runs (Grader Night E1/E2) | **52/52** grader checks |
| **API health & routes** | PS §5, §5.1 | `GET /health` -> `200 {"status":"ok"}`, `POST /decide`, `Cache-Control: no-store` | [src/routes/status.ts](src/routes/status.ts), [src/index.ts](src/index.ts) | Route unit tests + production HTTP checks | **8/8** status tests |

---

## Testing methodology

Because the organizers provide no grading server before submission lock, all testing was structured to prevent circular validation. Expected outputs for the synthetic grader ([scripts/grader.mjs](scripts/grader.mjs)) and both English rule corpora ([test/compiler-corpus.test.ts](test/compiler-corpus.test.ts), [test/compiler-corpus-2.test.ts](test/compiler-corpus-2.test.ts)) were authored directly from `Night Watch Problem Statement` and `Night Watch Rule Language`—without importing `src/` or copying implementation outputs.

### Verification layers

- **Unit testing (`vitest` unit project — 754 tests):** Validates pure logic in [src/compiler/](src/compiler/index.ts), [src/features/](src/features/index.ts), [src/rules/](src/rules/index.ts), [src/validation/](src/validation/index.ts), and [src/ledger/](src/ledger/index.ts). Every published feature row (`49/49`) has independent expected values and boundary checks at exact `[t - W, t]` vs `[t - W - 1s]` edges ([test/features.test.ts](test/features.test.ts)). Numeric tests verify amounts beyond 32 bits (`2^40`, `2^42`, `9007199254740991`).
- **Integration testing (`vitest` workers project — 18 tests):** Runs the HTTP router and `NightSession` Durable Object inside `@cloudflare/vitest-plugin` ([test/status.test.ts](test/status.test.ts), [test/session.test.ts](test/session.test.ts)), testing `evictDurableObject` persistence across open `INTERNAL` holds, `ANALYST_VERDICT` captures, account freezes, and `RULES_UPDATE` history visibility.
- **Independent synthetic grader ([scripts/grader.mjs](scripts/grader.mjs) — 813 checks):** Streams 9 parallel simulated nights (`nightA`, `nightA2`, `nightB`, `nightG`, `nightC`, `nightD`, `nightF`, `nightE`, `nightP`) against any target URL. Checks HTTP status, `decision`, `reason_codes`, `matched_rules`, `actions`, `balance_after`, present `facts`, and forbidden `facts` (verifying `event.*` and disabled-rule facts are omitted).
- **Night 0 replay ([scripts/replay.mjs](scripts/replay.mjs) — 7 deliveries):** Replays [specs/Night_Watch_Night_0.json](specs/Night_Watch_Night_0.json) wave-by-wave, including concurrent out-of-order block `[4, 3]` with 25 ms stagger, asserting every graded field.
- **Adversarial paraphrase & malformed-input testing:** Two independent corpora (`210` + `169` rules) cover every event field, built-in fact, feature, quoted trap string, Bangla text, and 4–5 level nesting. Validation tests (`116` cases) and Grader Night C exercise `MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, `UNKNOWN_SESSION`, and `UNKNOWN_ACCOUNT`, confirming a `400` never consumes `seq`.
- **Concurrency, duplicate, gap & invariant testing:** Grader Night D and [scripts/smoke.mjs](scripts/smoke.mjs) fire 30 concurrent shuffled money-out requests against a single account to verify exact balance conservation (`10` approvals + `20` `INSUFFICIENT_FUNDS`, or `7` approvals + `23` declines with a final affordable `1,000`-Taka transfer). Grader Night F tests reversed 6-event waves, `1,500 ms` gap expiry (`>= 1400 ms` and `< 8000 ms`), and `409 STALE_SEQ` delivered `4.2 s` after give-up.
- **Persistence & restart testing ([scripts/restart-check.mjs](scripts/restart-check.mjs)):** Verified on the live VPS across both `systemctl restart` and `kill -9`, confirming cached replies, rules, available balances, and an open `HOLD` survive process termination and release properly on a subsequent `ANALYST_VERDICT: FRAUD`.

### Testing coverage matrix

| Suite / Tool | Target | Cases / Checks | Focus Areas |
|---|---|---:|---|
| [test/compiler-corpus.test.ts](test/compiler-corpus.test.ts) | Compiler AST | 211 tests (210 rules) | Round-1 independent English rules, full keyword table coverage |
| [test/compiler-corpus-2.test.ts](test/compiler-corpus-2.test.ts) | Compiler AST | 170 tests (169 rules) | Round-2 adversarial wording, openers, quoted traps, 4–5 level nesting |
| [test/compiler.test.ts](test/compiler.test.ts) | Compiler & rules | 162 tests | Night 0 AST exact match, operators, type strictness, tie-breaking, `stop` |
| [test/validation.test.ts](test/validation.test.ts) | Input validation | 116 tests | All 14 event types, nested blocks, safe integers, Dhaka timestamps |
| [test/features.test.ts](test/features.test.ts) | Feature engine | 74 tests | All 49 `f.*` rows, inclusive windows, `BigInt` sums, `null`/missing paths |
| [test/ledger.test.ts](test/ledger.test.ts) | Bank pipeline | 15 tests | Deposit/freeze/funds order, holds, `INTERNAL` capture, hourly reset, `422` |
| [test/session.test.ts](test/session.test.ts) | Session runtime | 10 tests | Reversed 30-request waves, gaps, duplicates, eviction, `422` persistence |
| [test/status.test.ts](test/status.test.ts) | HTTP routes | 8 tests | `/health`, `/hello`, CORS preflight, 404 JSON responses |
| [test/robustness.test.ts](test/robustness.test.ts) | Resilience | 6 tests | Best-effort rule/leaf fallback, `NONE` suppression, reason deduplication |
| [scripts/grader.mjs](scripts/grader.mjs) | Full E2E HTTP | 813 checks | All 9 official scoring dimensions across 9 concurrent nights |
| [scripts/replay.mjs](scripts/replay.mjs) | Official fixture | 7 deliveries | Night 0 exact wave and field verification |
| [scripts/smoke.mjs](scripts/smoke.mjs) | Live production | 8 scenarios | Funds race, isolation, duplicates, gaps, stale `seq`, invalid-then-valid |
| [scripts/restart-check.mjs](scripts/restart-check.mjs) | VPS durability | 2-phase check | `systemctl restart` and `kill -9` durability with open holds |

---

## Adversarial compiler validation

We built two independent English rule corpora directly from `Rule Language §1.3–§1.7` and §2:

- **Round 1 ([test/compiler-corpus.test.ts](test/compiler-corpus.test.ts)):** 210 rules covering every event field, all 8 built-in facts, and every feature row. Initial runs surfaced up to 14 failures across iterations; all were resolved to **0 failures**.
- **Round 2 ([test/compiler-corpus-2.test.ts](test/compiler-corpus-2.test.ts)):** 169 adversarial rules designed to stress sentence reordering, synonym variation, quoted-string traps, undefined windows, and 4–5 level nesting without repeating Round 1 cases. Running Round 2 exposed **31 genuine failures** across five distinct structural clusters:

| Cluster | Failure Pattern | Generalizable Compiler Fix | Verified Example from Corpus 2 |
|---|---|---|---|
| **1. Alternative condition openers** | `Should`, `Whenever`, `In case`, `For any` failed when condition extraction assumed `If`/`When` or failed on subjunctive verbs (`Should ... be`, `have been`) | `extractCondition` matches `^(if\|when\|whenever\|in case\|should\|for any\|for every)`, normalizes subjunctives, and expands `for any <kind> whose` into `<kind> and the ...` | `"Should the customer's latest SIM swap have been 30 minutes ago or less, hold it..."` -> `f.mins_since_sim_swap <= 30` |
| **2. Alternative outcome & stop placement** | Outcome-first and stop-first rules (`Don't check any further rules if...; in that case hold it`) broke naive `indexOf` slicing | Replaced positional slicing with clause stripping (`STOP_CLAUSE`, `OUTCOME_CLAUSE`, `FREEZE_CLAUSE`) so whatever remains is the condition | `"Don't check any further rules if the amount is at least 2000000 Taka and the transfer is sent by RTGS; in that case hold it..."` |
| **3. Feature synonym mappings** | Missing synonyms (`most recent`, `separate`, `with an amount of`) and overly eager `includeCurrent` relaxation mapped an undefined `60m` inclusive sum to `f.out_sum_60m` | Added temporal/distinct/filter synonyms in `phrases.ts`; guarded `byKey`/`base` fallback so explicit `includeCurrent` wording never binds to an excluding row | `"most recent password reset"`, `"separate devices"`, `"total value ... in the 60 minutes ..., this one included"` -> `unknown.*` |
| **4. Counted groups with nested lists** | `"when three things come together: A; B; and any one of these: C; D; E"` split the outer counted list at inner semicolons | Added `count` tracking to `allgroup<N>` and an `absorb` counter on the `(count - 1)`-th item so its nested list retains remaining semicolons | `"when three things come together: the event is a login; the login worked; and any one of these: ...; ...; ..."` |
| **5. Implied amounts** | Phrases like `"an MFS cash-out of at least 15000 Taka"` combined event type and numeric threshold inside one clause | `extractCondition` splits `EVENT_NAMES` + `of <comparison>` into `event.type` conjunction plus `the amount is <comparison>` | `"If it's an MFS cash-out of at least 15000 Taka..."` -> `all(event.type == MFS_CASHOUT, event.amount >= 15000)` |

All **31/31** Round-2 failures were resolved in commit `6459483` ([src/compiler/index.ts](src/compiler/index.ts), [src/compiler/phrases.ts](src/compiler/phrases.ts)) without any rule-specific hardcoding. Full-suite regression tests (`772/772`) and the independent synthetic grader (`813/813`) passed after the fixes.

---

## Performance engineering

### Infrastructure optimization: Cloudflare Proxy vs. Direct VPS

Our initial deployment ran on Cloudflare Workers + Durable Objects, where Dhaka ingress routed Durable Object calls to Singapore (`SIN`), incurring `482–484 ms` cold session creation and `81–82 ms` warm sequential p50. Moving the identical `NightSession` and rule engine onto a Node.js 22 VPS in Mumbai initially ran behind Cloudflare's orange-cloud proxy, which added proxy transit overhead (`88 ms` warm p50) and blocked `Python-urllib` clients with HTTP `403` (Cloudflare error `1010`).

Switching DNS to **DNS only** (direct HTTPS to `nginx` -> Node.js 22 at `https://preli-triplets.cseju.cloud`) yielded the following benchmark results from Dhaka using [scripts/bench.mjs](scripts/bench.mjs) (`729` `/decide` requests per run across 2 runs):

| Metric (measured from Dhaka) | Before (VPS via Cloudflare Proxy) | After (VPS Direct, DNS Only) | Observed Change |
|---|---:|---:|---|
| Warm request `p50` (sequential `/decide`) | **88 ms** (88 / 88) | **54–55 ms** (54 / 55) | **−37.5% to −38.6%** (−33 to −34 ms faster) |
| Warm request `p95` (sequential `/decide`) | **104–108 ms** (104 / 108) | **57–63 ms** (57 / 63) | **−41.7% to −45.2%** (−41 to −51 ms faster) |
| First-session request `p50` (`SESSION_START`) | **108–114 ms** (114 / 108) | **66–74 ms** (66 / 74) | **−31.5% to −42.1%** (−34 to −48 ms faster; ~85% faster than Worker `482–484 ms`) |
| Concurrent burst `p50` (30-request waves) | **261–305 ms** (261 / 305) | **133–142 ms** (133 / 142) | **−45.6% to −56.4%** faster |
| Concurrent burst `p95` (30-request waves) | **341–378 ms** (341 / 378) | **202–209 ms** (202 / 209) | **−38.7% to −46.6%** faster |
| Fresh HTTPS connection `p50` (`/health`, no keep-alive) | **112–116 ms** (116 / 112) | **169–220 ms** (220 / 169) | **+45.7% to +96.4% slower** (+53 to +108 ms) |

**Transparency on fresh connections:** Removing Cloudflare's Dhaka edge termination made fresh TCP+TLS handshakes **slower** (`169–220 ms` vs. `112–116 ms`) because the TLS handshake now travels directly between Dhaka and Mumbai. We accepted this trade-off because:
1. Direct hosting eliminates Cloudflare's `403` block on `Python-urllib` user agents (`PERFORMANCE_REPORT.md`).
2. Warm connection `p50` (`54–55 ms`), `p95` (`57–63 ms`), and session creation (`66–74 ms`) improved significantly.
3. Even cold-connection latency (`169–220 ms`) remains more than **35× faster** than the `8,000 ms` competition timeout.

```text
Dhaka Client Latency Comparison (ms, lower is better) — Competition Timeout: 8,000 ms

Warm /decide p50        | Proxy:  88 ms  █████████
                        | Direct: 55 ms  █████▍          (-38%)
First-Session p50       | Proxy: 111 ms  ███████████     (midpoint of 108-114)
                        | Direct: 70 ms  ███████         (-37%)
Concurrent Burst p95    | Proxy: 360 ms  ████████████████████████████████████ (midpoint of 341-378)
                        | Direct:206 ms  ████████████████████▌                (-43%)
Fresh HTTPS /health p50 | Proxy: 114 ms  ███████████▍    (midpoint of 112-116)
                        | Direct:195 ms  ███████████████████▌                 (+71%, direct TLS to Mumbai)
```

### Historical vs. Current Load Tests (273 Requests)

Using [scripts/load.mjs](scripts/load.mjs) (3 concurrent nights × 3 bursts of 30 shuffled requests = `273` requests):

| Deployment Target | Run Context | p50 | p95 | p99 | Max |
|---|---|---:|---:|---:|---:|
| **Historical Cloudflare Worker** | Initial verification run ([TEST_REPORT.md](TEST_REPORT.md)) | 203 ms | **318 ms** | 561 ms | **584 ms** |
| **Historical Cloudflare Worker** | Benchmark repeats 1 & 2 ([PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md)) | 121–186 ms | 196–266 ms | 502–598 ms | 635–668 ms |
| **Current Direct VPS (DNS only)** | Latest VPS load test ([PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md)) | 180 ms | **226 ms** | — | **235 ms** |

*(Note: Burst latency includes waiting for all lower `seq` events in a shuffled 30-request wave to arrive, which the ordering specification requires.)*

---

## Engineering decisions and trade-offs

| Decision | Alternative Considered | Rationale for Night Watch |
|---|---|---|
| **Deterministic compiler** | External LLM API / hybrid LLM fallback | Sub-millisecond compile time, zero external outage risk over 48 hours, 100% deterministic replayability, and immunity to prompt injection inside `memo` strings. |
| **Embedded per-session SQLite (`node:sqlite`, WAL)** | Shared central RDBMS or Redis + memory cache | Zero network hop on reads/writes; per-session `.db` files eliminate cross-session lock contention; reconstructing history from SQLite rather than caching in RAM avoids memory/storage divergence ([PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md)). |
| **Per-session single-owner actor (`NightSession`)** | Stateless request handlers with distributed locks | Serializing `drain()` per `session_id` eliminates race conditions on balances, holds, and `next_seq` without distributed locking overhead. |
| **Strict `seq` ordering with `MIN(arrived)` timer** | Immediate processing or per-slot timers | Measuring `gap_timeout_ms` from the oldest buffered arrival ensures consecutive missing events are skipped cleanly within `~1.5 s`, safely under the `8 s` HTTP limit. |
| **Atomic `transactionSync` commits** | Separate ledger commit and response cache write | Committing `session`, `responses`, and `pending` cleanup in one synchronous transaction prevents double-spending and guarantees a crashed request never leaves partial state. |
| **Minimal runtime dependencies** | Heavy ORM / NLP / validation frameworks | Only `hono` is bundled alongside Node 22 built-ins (`node:sqlite`, `node:http`, `node:crypto`), reducing startup time and dependency surface. |
| **Direct VPS hosting behind `nginx`** | Cloudflare-proxied Worker / Durable Objects | Avoided `450+ ms` Singapore Durable Object cold-starts and Cloudflare's `403` block on `Python-urllib` clients, cutting warm `p50` to `54–55 ms` and burst `p95` to `202–209 ms`. |
| **Predictable failure handling** | Strict `422` rejection on unknown phrases; upstream retries | Best-effort rule compilation keeps valid rules active instead of discarding an entire `RULES_UPDATE`; `proxy_next_upstream off` in [server/nginx.conf](server/nginx.conf) prevents duplicate upstream replays if a request nears timeout. |

---

## Known limitations

1. **Unseen English phrasing:** While all 36 event fields, 8 built-ins, and 49 features pass across our 379-rule internal corpora, a deterministic parser cannot guarantee accuracy on unforeseen hidden-test phrasings outside `Rule Language §1.7`. An unrecognized phrase compiles to `unknown.*`, which evaluates as missing (`false` for positive comparisons).
2. **Fact-to-fact comparisons:** Rules comparing two dynamic facts against each other (e.g., `"the new device is something other than the device used"`) are outside the §1.1/§1.7 rule schema and do not compile.
3. **Mid-list nested groups in counted lists:** A nested list that is *not* the final item of a counted list has no explicit closing delimiter in the specification and may group differently than intended.
4. **Numeric precision ceiling:** Inputs are validated as exact JavaScript safe integers (`Number.isSafeInteger`, up to $2^{53} - 1$). Intermediate feature sums and percentage calculations use `BigInt` ([src/features/index.ts](src/features/index.ts)), but final outputs exceeding safe integer bounds are constrained by `Number` conversion because no numeric upper bound is specified in the PDFs.
5. **Single-VPS availability:** The primary endpoint runs on a single shared Mumbai VPS without swap or Cloudflare DDoS shielding. Availability over the 48-hour evaluation window depends on that host; the secondary Cloudflare Worker deployment maintains separate state and is not an automatic failover.

---

## Technical conclusion

Night Watch prioritizes **specification fidelity, financial atomicity, and deterministic tail latency** over speculative complexity. Every incoming event is validated statelessly, ordered per session via SQLite-backed buffering and bounded gap recovery, evaluated against deterministically compiled English rules, and committed atomically alongside its idempotent response. Across **772/772** unit and runtime integration tests, **813/813** independent synthetic grader checks, **7/7** Night 0 deliveries, **8/8** live smoke scenarios, and **31/31** resolved Round-2 adversarial compiler failures—with warm median latency of **54–55 ms** and burst p95 latency of **202–209 ms** against an **8,000 ms** timeout—the implementation provides a thoroughly verified, competition-ready architecture.

---

### Supporting Documentation

- [TEST_REPORT.md](TEST_REPORT.md) — Local test suite, synthetic grader breakdown, and production verification runs.
- [FINAL_AUDIT.md](FINAL_AUDIT.md) — Line-by-line specification audit, ambiguity assumptions, and residual risks.
- [PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md) — Placement experiments, Dhaka latency benchmarks, and load-test measurements.
- [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md) — Detailed requirements checklist and audit evidence.

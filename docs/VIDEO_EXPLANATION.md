# Night Watch: technical explanation (video script, about 3 minutes)

## 1. What it is

Night Watch is a real-time rule engine for a bank. It runs on a Node server at preli-triplets.cseju.cloud with two endpoints, `GET /health` and `POST /decide`. Each simulated night (one `session_id`) gets its own session object with its own SQLite database. Nights are therefore isolated, and every request for a night is handled by one single-threaded owner of that night's state.

## 2. Messy delivery

Each event first goes through validation. Invalid events get a 400 and leave no trace, so their seq stays free. Valid events go into a pending table. A drain loop processes them strictly in `seq` order.

- **Missing seq:** we wait `gap_timeout_ms` (1.5 s), measured from the oldest buffered arrival, then give the slot up. A late copy of that event gets 409 `STALE_SEQ`.
- **Duplicates:** every answer is stored next to its seq, so a duplicate gets exactly its first answer, even after the rules have changed. A different payload gets 409 `PAYLOAD_MISMATCH`.
- **Atomic commit:** each decision, its balance changes and its stored response commit in one synchronous SQL transaction. A 30-request rush on one account can therefore never approve one withdrawal too many, and everything survives object eviction.

## 3. Spoken rules

Rules arrive as English. We compile them with a deterministic parser that calls no AI API, so the result is fast and reproducible.

1. Quoted values are masked, so words inside a memo like "hold it" cannot confuse the parser.
2. The outcome is read: decision, reason, freeze, and stop or continue.
3. The condition is tokenized into a grammar of "both…and", "either…or", "all of these", "any one of these", "three things:", "it is not the case that", and spoken comma lists.
4. Each leaf phrase is mapped to a keyword of the table. A feature is identified by its semantic signature: window, event kinds, operation (count, sum, max, distinct), key and filter. That picks exactly one row of the keyword table, so a reworded rule still finds its feature.
5. Anything the table doesn't define becomes an unknown fact that never matches, as the spec requires.

If a phrase can't be read, only that condition becomes never-true. We avoid a 422, which would throw away the whole ruleset.

## 4. Evaluation and the bank

Rules run by priority, then by id in code-point order. Disabled rules are skipped and the stop flag is respected. The facts in a response include every feature an enabled rule reads, even when a stop flag skipped that rule.

The pipeline follows the spec in order: money in, frozen account, funds, rules, hold capacity per Dhaka hour, freeze, apply. A HOLD reserves the money. An analyst verdict then captures it (LEGIT) or releases it (FRAUD). A FRAUD verdict also marks the payee as a confirmed fraudster for the rest of the night.

## 5. How we tested

- More than 750 unit and Workers-runtime integration tests.
- Two hand-written corpora of English rules with expected ASTs written from the spec, not from our own output.
- An independent synthetic grader that plays nine nights across all nine scoring dimensions: 813/813 checks, locally and in production.
- A replay of Night 0: 7/7.
- A production load test with three concurrent nights of 30-request bursts: p95 about 325 ms, against an 8 s limit.

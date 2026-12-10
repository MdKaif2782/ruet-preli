# Night Watch: performance report

Measured 2026-12-10, 18:50 to 19:01 Asia/Dhaka, from one machine in Bangladesh (Cloudflare ingress DAC).

**Result: no production change.** Every alternative we measured was the same or worse than the existing default configuration. The deployment is still version `e49313b7-1a82-4329-a401-3d6d8d0bb255` (code commit `6459483`), so there is no latency reduction to claim.

## Configuration

- One Worker on a custom domain, default placement (no `placement` setting, Smart Placement off).
- One SQLite Durable Object per `session_id`, `idFromName`, no location hint.
- Exactly one Worker-to-object call per `/decide`. No D1, R2 or other network call on that path.
- HTTP/2 and TLS 1.3, HTTP/3 advertised (`alt-svc: h3`), no redirect, `Cache-Control: no-store`.

## Where the time goes

| Component | Measured |
| --- | --- |
| Fresh connection, `/health` (cumulative, p50) | DNS 2–4 ms, TCP 7–9 ms, TLS 16–21 ms, first byte 27–37 ms |
| Reused connection, `/health` | p50 10–12 ms |
| Worker wall time on `/decide` (`wrangler tail`, 18 samples) | p50 118 ms, p95 192 ms; CPU max 1 ms |
| Durable Object wall time (42 samples) | p50 4 ms, p95 38 ms, max 77 ms; CPU p95 9 ms, max 15 ms |
| First request of a session (creates the object) | p50 about 460–500 ms |
| Warm sequential `/decide` | p50 85–87 ms |

The main cost is the path from the Dhaka edge to the object in Singapore. SQLite and rule compilation are inside the object's time and were not measured separately. An empty probe object also took about 450 ms to create, so the cold cost is the platform, not our code.

## Placement candidates

Measured with a temporary Worker (`ruet-preli-latency-probe`, deleted afterwards) whose object does one SQLite write per call. Dhaka does not host Durable Objects: objects created from DAC went to Singapore.

Location hint, default Worker placement, 8 new objects each, Worker-to-object time:

| Hint | Object location | New object p50 | Warm p50 / p95 |
| --- | --- | ---: | ---: |
| none | SIN 8/8 | 451 ms | 66 / 72 ms |
| `apac` | SIN 8/8 | 433 ms | 62 / 73 ms |
| `apac-se` | SIN 8/8 | 455 ms | 64 / 78 ms |
| `apac-ne` | KIX, NRT, ICN | 587 ms | 153 / 198 ms |

Worker placement, measured at the client (40 warm requests on one connection):

| Worker placement | Executed in | Warm p50 | p90 | p95 | Max |
| --- | --- | ---: | ---: | ---: | ---: |
| default | DAC | 75 ms | 90 ms | 100 ms | 107 ms |
| default, repeated | DAC | 90 ms | 101 ms | 124 ms | 147 ms |
| `aws:ap-southeast-1` | SIN | 127 ms | 463 ms | 497 ms | 511 ms |
| `aws:ap-southeast-1`, repeated after 90 s | SIN | 109 ms | 438 ms | 466 ms | 531 ms |
| `aws:ap-south-1` | BOM | 170 ms | 543 ms | 552 ms | 558 ms |

Singapore placement cut the Worker-to-object call to 8 ms, but the client saw slower and much more variable responses. We did not find out why.

Smart Placement was not measured: it needs sustained traffic before it moves a Worker, and with one object call per request its best case is placement next to the object, which measured worse above.

No location hint is set on purpose. A new object is created near whoever first calls it, and each graded night uses new sessions. The grader's location is unknown, so an Asia hint would not help us from Dhaka and could hurt a grader elsewhere. Existing objects do not move when a hint is added.

## Load test (before and after)

273 requests: 3 concurrent nights, bursts of 30 (`scripts/load.mjs`). All runs use the same deployment.

| Run | p50 | p90 | p95 | p99 | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Earlier verification run | 203 | n/a | 318 | 561 | 584 |
| Repeat 1 | 186 | 263 | 266 | 598 | 668 |
| Repeat 2 | 121 | 183 | 196 | 502 | 635 |

All values in ms. The spread between runs of identical code is large, so differences of this size are noise.

## Mixed benchmark (`scripts/bench.mjs`, 729 `/decide` requests)

| Set | p50 | p90 | p95 | p99 | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| All, run 1 | 188 | 331 | 411 | 448 | 502 |
| All, run 2 | 165 | 312 | 325 | 453 | 544 |
| Sequential, run 2 (180) | 85 | 102 | 107 | 119 | 123 |
| Concurrent bursts, run 2 (540) | 208 | 315 | 325 | 334 | 346 |
| New session, run 2 (9) | 499 | 544 | 544 | 544 | 544 |

Burst latency includes waiting for all lower `seq` numbers to arrive, which the ordering rule requires. Sequence-gap waits are excluded here; the smoke suite measured them at 1.6–1.7 s for a 1500 ms gap.

## Targets

The aspirational targets (warm p50 under 60 ms, p95 under 120 ms) are only partly met: sequential p95 is about 107 ms, p50 about 85 ms. Reaching 60 ms would need the object closer than Singapore, which Cloudflare does not offer from Dhaka. All requests are far inside the 8 s limit.

## Code changes considered and rejected

The object re-reads and parses the night's history on every event. Caching it in memory could save a few milliseconds of CPU at most (p50 CPU is 1 ms) and would add a way for memory and storage to disagree, so we left it.

## Correctness after the experiments

Typecheck passes, 772/772 tests, synthetic grader 813/813 in production, Night 0 7/7, smoke 8/8.

## Client-side note

Reusing a connection saves about 25 ms per request. This is up to the caller, and we do not assume the grader does it.

## Reproduce

```sh
node scripts/bench.mjs https://ruet-preli-triplets.cseju.cloud 3
node scripts/load.mjs https://ruet-preli-triplets.cseju.cloud
npm run replay -- https://ruet-preli-triplets.cseju.cloud
npm run smoke -- https://ruet-preli-triplets.cseju.cloud
npm run grade -- https://ruet-preli-triplets.cseju.cloud
```

Each run creates isolated `bench-` or `load-` sessions and does not touch other sessions' state.

## Self-hosted deployment (VPS), updated 19:30

A second deployment runs at <https://preli-triplets.cseju.cloud> on a shared VPS in Mumbai (Node 22, one SQLite file per session, systemd, nginx). It runs the same `NightSession` and rule code, bundled with a small storage adapter (`server/`). The Cloudflare Worker deployment is unchanged and still live.

Two runs of `scripts/bench.mjs` per route, 729 `/decide` requests each, from Dhaka. Values in ms, shown as run 1 / run 2.

| Route | Warm sequential p50 | p95 | New session p50 | Bursts p50 | Bursts p95 | Fresh-connection `/health` p50 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cloudflare Worker | 82 / 81 | 100 / 100 | 484 / 482 | 264 / 208 | 415 / 303 | 34 / 29 |
| VPS through Cloudflare proxy | 88 / 88 | 104 / 108 | 114 / 108 | 261 / 305 | 341 / 378 | 116 / 112 |
| VPS direct (proxy bypassed, before the DNS change) | 55 / 58 | 61 / 68 | 66 / 94 | 134 / 189 | 221 / 347 | 165 / 171 |
| **VPS, DNS only (current)** | 54 / 55 | 57 / 63 | 66 / 74 | 133 / 142 | 202 / 209 | 220 / 169 |

- The VPS creates a session far faster than a Durable Object.
- Going direct is fastest on a reused connection and slowest on a fresh one, because the TLS handshake travels to Mumbai.
- The DNS record was switched to "DNS only" at 19:20, so the public URL now connects straight to the VPS.

Load test (273 requests): VPS DNS only p50 180, p95 226, max 235; VPS proxied p50 156, p95 375, max 408; Worker p50 127, p95 329, max 574.

Verification on the VPS: grader 813/813, Night 0 7/7, smoke 8/8; stored replies, rules, balances and an open hold survived `systemctl restart` and `kill -9`.

**Client blocking:** Cloudflare's proxy answers `403` (error 1010) to the user agent `Python-urllib`, on both proxied domains. Other common clients tested get 200. Direct connections to the VPS accept it, so the primary URL no longer has this block. The Worker URL still does.

Deploy with `VPS_HOST=user@host server/deploy-vps.sh`. The nginx file is `server/nginx.conf`.

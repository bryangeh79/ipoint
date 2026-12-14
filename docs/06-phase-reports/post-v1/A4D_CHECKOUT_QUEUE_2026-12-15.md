# A4d checkout queues and bounded capacity

December 15, 2026. D-092 on shared `codex/sellable-delivery`, starting at [A4c](A4C_SETTLEMENT_CHECKOUT_2026-12-15.md) (`216b4b02`). Synthetic local data only. The synchronized 10,050-store case still fails the responsiveness check. No contractual response-time target was specified.

## The narrowly scoped change

In TransactionService.confirm, two confirmations with different idempotency keys can both begin on one open preview. After waiting for the preview lock, the second can find the winner's committed receipt. That path used the root database handle for the dispatch insert while holding its transaction and connection. Use its own transaction, as on the normal write path. The two dispatch identities retain their existing conflict handling. Dispatch recovery and recording the alternate key now commit or roll back together. The winner's committed order is independent. A later unrelated key can still conflict. No general reduction of fresh-sale queries follows from this change.

Independent read-only financial review covered the change. No new response fields, migration, pool setting, timeout, permission, rate or ledger policy. Merchant web transactions-page and the shared API client keep the same key and receipt contract. Member wallet and reward reads and admin transaction, commission and audit reads consume the same committed rows. No client changes. The integration regression checks both dispatch writes use a transaction and exactly the two expected events survive.

On matched clean fixtures, 100 stores each confirmed a single RM100 preview under two keys. The ten connections were warmed. Instrumented confirm calls only, using the service directly. p99 includes all outcomes. Each arm had 200 attempts.

| Pairs per wave × waves | Revision | Success / 409 | Pool acquisitions | Extra acquisition p99 ms | Call p99 ms |
|---|---|---:|---:|---:|---:|
| 5 × 20 | baseline | 200 / 0 | 300 | 0.06 | 73.08 |
| 5 × 20 | corrected | 200 / 0 | 200 | none | 75.46 |
| 20 × 5 | baseline | 145 / 55 | 245 | 369.52 | 429.53 |
| 20 × 5 | corrected | 200 / 0 | 200 | none | 168.94 |

The reproducible gain is removal of the nested borrow. The 409 mix depends on timing, so these runs do not establish a general speedup. Replaying every accepted key returned its original number. Each arm produced exactly 100 transactions, MCP debits, plans and pending journal rows, 200 completed dispatches, 142 commissions (RM20.59), 1,272.50 MCP deducted and 3.9375 points pending. No financial discrepancies.

## Measurement boundaries

- One machine. PostgreSQL 17 in Docker, six CPU limit, 12 GiB memory limit, 9 GiB temporary data volume. Redis 7 isolated locally. One application pool of ten. Same host budget throughout. Two matching database copies with 1,000,000 member records and 10,050 branches. No physical phones, real customers, external traffic or external services.
- Direct service control uses the A4c harness with an added common due time. The HTTP path uses a separate driver process and one loopback Nest instance. Synthetic authenticated owner sessions established before timing. Real guards, validation, preview, immediate confirm, response parsing. No QR scan, login time, member lookup screen, user think time, rendering, TLS or WAN. Confirm lock and statement timeouts unchanged. No added driver deadline. A three-second observation bucket describes total waiting, separate from a DB lock timeout.
- Scheduled latency starts when the sale is due even if all driver slots are busy. Driver lag ends at preview dispatch. Wire interval ends on receipt of confirmation. API time sums both requests from middleware to response finish. Acquisition time sums the wait for all pool checkouts on the sale. Hold time includes SQL, round trips and application work on a borrowed client. Residual API time excludes both. Percentiles are nearest-rank, independently computed and cannot be added.
- PostgreSQL planning and execution times are top-level pg_stat_statements deltas for this database during each HTTP sample, including worker activity when enabled. They are cumulative across backends, may include waits and can exceed elapsed time. They do not measure CPU alone. API concurrency is simultaneous requests at middleware. Pool waiters can include workers. The driver records completed sales per elapsed second including the final tail. The HTTP fixture records receipts in bulk after timing. The direct control logs each receipt to QA through the pool, adding some competition.
- No automatic checkout resubmission during timing. Paired synchronized tests defer commission processing until after checkout. For the stepped run and overlap run five outbox loops share the application pool. Each step starts drained. Pending is sampled after QA collection, not a peak. Time to empty starts at the last response finish and includes collection, polling and any outstanding settlement. Resource guards and error stops remained enabled.

## Same-instant control

1,005 warm-up sales then one due sale per branch, 10,050 total in the measured burst. All 10,050 succeeded on first submission on both paths. Zero checkout exceptions or observed timeouts. Seconds except throughput and counts.

| Path | Peak active / peak waiting for pool | Sales/s | Due p50 / p95 / p99 | Driver lag p99 | Dispatch to receipt p99 | Pool wait p99 | Elapsed |
|---|---:|---:|---:|---:|---:|---:|---:|
| Direct service | 10,050 / 10,040 | 182.23 | 36.957 / 52.759 / 54.180 | 0.128 | 54.053 | 53.963 | 55.150 |
| HTTP, 128 slots | 128 / 118 | 150.86 | 33.452 / 63.310 / 66.037 | 65.120 | 0.952 | 0.874 | 66.619 |

The direct control has 10,050 active logical flows. Direct p99 outside acquisition was 186.1 ms. Preview and confirmation p99 were 19.279 and 34.776 s. A4c measured 53.70 s for its receipt tail. This result remains in the same range. Through HTTP the driver held most of the queue. 9,656 of 10,050 exceeded three seconds from due time. HTTP preview and confirmation p99 were 749 and 472 ms. Combined API p99 was 949 ms. Client hold p99 was 81.44 ms and residual p99 was 2.35 ms. At most ten checkout clients were held. 391,951 top-level SQL calls accumulated 61.20 s planning and 49.40 s execution. Node API CPU time was 70.73 s, sampled RSS high 563 MiB and event loop delay p99 11.82 ms.

On each copy, ten worker loops subsequently completed 22,110 dispatches on attempt one in 68.09 s direct and 67.78 s HTTP. Comparing both copies found zero unmatched purchases or original earnings across 11,055 sales, RM1,934,638.80 gross, 249,876.22 MCP, 765.814810 pending points and 9,828 earnings worth RM2,123.51. A driver cap moves waiting upstream. It does not supply throughput. Even an illustrative 99% within three seconds would require 9,950 receipts by then, over 3,316 per second. No evidence supports a small change of this magnitude. [A4b](A4B_CHECKOUT_POOL_2026-12-15.md) also found little benefit from sixteen connections.

## HTTP step tests, commissions active

Each steady offer lasts 30 s. The final 500 arrive together. At most 128 slots. All 14,000 first attempts succeeded, no observed checkout timeouts or errors. Times in milliseconds except where indicated.

| Offered/s | Sales | Actual/s | Due p50 / p95 / p99 | Preview / confirm p99 | Issued / received by 30 s | Last receipt after offer window | Dispatches pending / seconds to empty |
|---|---:|---:|---:|---:|---:|---:|---:|
| 30 | 900 | 29.99 | 43.71 / 50.96 / 63.54 | 20 / 37 | 900 / 899 | 12 | 2 / 0.14 |
| 60 | 1,800 | 59.93 | 50.08 / 63.23 / 74.76 | 25 / 47 | 1,800 / 1,797 | 35 | 3 / 0.14 |
| 90 | 2,700 | 89.81 | 82.25 / 99.60 / 107.28 | 52 / 56 | 2,700 / 2,691 | 64 | 1,715 / 8.07 |
| 120 | 3,600 | 119.16 | 325.33 / 438.81 / 489.88 | 347 / 146 | 3,600 / 3,568 | 212 | 5,631 / 25.43 |
| 150 | 4,500 | 140.70 | 1,263 / 2,070 / 2,110 | 751 / 271 | 4,319 / 4,191 | 1,982 | 8,223 / 36.74 |
| 500 burst | 500 | 147.33 | 1,773 / 3,311 / 3,380 | 638 / 553 | — | 3,394 | 948 / 4.39 |

| Offer | Peak API / checkout clients / pool waiters | Driver lag p99 | Dispatch to receipt p99 | API p99 | Acquire / held / residual p99 | Top-level SQL calls | SQL plan / execute seconds |
|---|---:|---:|---:|---:|---:|---:|---:|
| 30 | 4 / 4 / 0 | 11.87 | 55.43 | 53.77 | 0.14 / 51.29 / 2.35 | 90,148 | 9.91 / 6.57 |
| 60 | 6 / 6 / 0 | 13.32 | 68.83 | 67.43 | 0.13 / 65.31 / 2.10 | 162,255 | 19.62 / 18.79 |
| 90 | 11 / 8 / 5 | 9.61 | 103.68 | 101.39 | 33.87 / 72.14 / 2.60 | 188,664 | 25.68 / 39.64 |
| 120 | 61 / 10 / 55 | 9.28 | 487.88 | 484.83 | 410.43 / 83.34 / 2.50 | 175,927 | 27.42 / 22.36 |
| 150 | 128 / 10 / 123 | 1,249.28 | 992.98 | 990.54 | 920.93 / 78.78 / 2.31 | 193,129 | 29.66 / 23.62 |
| 500 burst | 128 / 10 / 123 | 2,598.52 | 911.22 | 893.57 | 829.80 / 91.81 / 2.07 | 20,892 | 3.40 / 2.91 |

Each new HTTP sale used nine pool acquisitions. Under load, waiting to borrow grew far more than time holding a client. At 150/s the scheduled backlog reached about 310 sales, 181 had yet to start by 30 s and 309 had yet to finish. 3,017 exceeded one second. In the short burst 114 exceeded three seconds. Fast checkout alone does not establish capacity for the whole financial workflow. Even at 90/s the outbox finished well after the last receipt. Different fractions of the worker work are included in each SQL window.

The combined HTTP-only copy had 25,055 matched purchases, RM4,384,428.80 gross, 566,345.48 MCP, 1,735.544470 pending points and 28,150 distinct original earnings worth RM6,827.90. Zero discrepancies, all 50,110 dispatches completed on the first attempt.

## Reproduction and checks

Use two disposable loopback databases named `ipoint_sixmonth_qa_a4_ten_load` and `ipoint_sixmonth_qa_a4_six_load` on a dedicated test instance with pg_stat_statements tracking planning. The database labels identify fixtures only. Both use ten connections. Use isolated Redis on loopback, test environment variables only, a built API and fresh migrations through 0049. Reproduce the December 15 MY initial business date. In the input stream of `tests/simulation/six-month-fixture.sql`, replace `md5(prefix || ':' || n::text)::uuid` with `overlay(overlay(md5(prefix || ':' || n::text) placing '4' from 13 for 1) placing 'a' from 17 for 1)::uuid` before seeding for HTTP-compatible synthetic UUIDs. No validation bypass. Apply `checkout-peak-scale.sql` then clone the pristine fixture locally.

1. Run simulation files from apps/api with `pnpm exec tsx ../../tests/simulation/<file> <args>`. On ten_load use `checkout-peak.mjs surge 1005 64 0 10` then `checkout-peak.mjs surge 10050 10050 0 10`. On six_load use `checkout-http-window.mjs peak`. Keep test containers isolated and run loads sequentially.
2. In each local test module call TransactionCommissionOutboxWorker.processBatchOnce from ten parallel loops until no claims. Require claimed = completed, zero remaining, one attempt each. Compare sales by sequence, member, branch and amount and commissions by sale, beneficiary, type and amount. Do not compare generated public references across runs.
3. Run `checkout-http-window.mjs levels` on six_load. Separately run `checkout-http-window.mjs overlap` on ten_load. The latter invokes the A4c market-day job after a 60 s delay. A dedicated read-only observer samples every 250 ms. Short lock waits can escape sampling.
4. On each final drained database run `checkout-peak-check.sql` and `checkout-window-check.sql` with ON_ERROR_STOP before refund. The latter rebuilds demand from sequence independently of responses, compares buyer, shop, amount, confirmation key, debit, wallet and commission multiset in both directions including basis, factor, beneficiary, amount, key and reference uniqueness. The oracle applies only to these synthetic tiers and referral fixtures. The peak check also covers preview snapshots, plan linkage, successful audit, timeline and per-store net MCP. Inspect all exception counts.
5. On ten_load also run `checkout-overlap-check.sql`, replay the 180 returning orders with their original owner, preview and confirm key, then request and execute a full correction of the first previous-day sale with both an earning and a returning buyer. Repeat with the same execution key. Recheck balances, original and reversal links, counts, overlap and peak checks. These service-level probes and the two-key comparison used local test adapters. Raw session material and logs are excluded.

## Five-minute HTTP overlap and recovery

Second simulated MY business date on ten_load. After the direct control and commission drain, offer 18,000 sales over 300 seconds at 60/s across 10,050 branches with 1,665 distinct active buyers, 180 deliberately returning purchases and 96 available caller slots. Start daily settlement one minute into the test. The five commission loops remain active.

- 18,000/18,000 first submissions succeeded, no HTTP or lock timeout, failure or retry. Elapsed 300.024 s, 59.995 sales/s, 17,998 receipts by 300 s. Maximum eight concurrent API requests and eight simultaneous checkout leases. Three peak pool waiters. Scheduled p50/p95/p99/max 48.18/60.59/70.02/146.34 ms. Preview and confirm p99 23.67/43.09 ms. Returning buyer dispatch-to-receipt p95/p99 57.92/69.67 ms.
- Driver lag, dispatch-to-receipt, API, pool wait, hold, and residual p99 were 12.48, 65.28, 63.55, 0.13, 61.32 and 1.93 ms respectively. The largest observed pool wait per sale was 22.93 ms. 1,784,437 top-level calls accumulated 196.80 s planning and 189.13 s execution across the mixed window. Application CPU 249.81 s, sampled RSS high 547 MiB, event loop delay p99 10.74 ms. Zero dispatches outstanding at the post-run sample, confirmed clear 185 ms after last response.
- 11,055/11,055 scheduled plans processed over 144.76 s. No sampled direct wallet blocker, no per-order lock-free claim. Re-running the day reused its job ID, processed zero and added no accruals or journal entries. Replaying all 180 original keys returned the same receipts, preserving 29,055 orders and plans, 58,110 preview and confirm keys, 51,165 wallet entries, 29,055 MCP lines, 58,110 dispatches completed on attempt one, and 33,342 original earnings. Zero DB deadlocks.
- All 29,055 scheduled purchases matched. RM5,084,518.80 gross, 656,754.97 MCP deducted, 765.814810 points released, 1,246.837500 pending, RM8,157.70 original commissions. Zero mismatched keys, audit, snapshot, plan, dispatch, wallet or earning rows.
- One settled full refund with repeated execution produced one correction, one 20.83 MCP credit linked to the original debit, one 0.104160 point compensation, and one linked RM−0.21 reversal preserving beneficiary, rate and version. The original and reversal netted RM0.00. The later 0.102660 pending points on this buyer remained intact. After refund, net MCP deducted 656,734.14, available 765.710650, pending 1,246.837500, reversed 0.104160 and net commission RM8,157.49. 33,343 distinct commission references and canonical keys. No duplication, omission or reconciliation difference.

## Assessment

The measured range supports a small, isolated rehearsal with staggered synthetic purchases. Use 30/s as a conservative starting point and 60/s for a monitored five-minute exercise, keeping the same local workload mix. Check both receipt latency and dispatch drain. The 90 and 120/s observations were short and accumulated outbox work. At 150/s checkout itself fell behind. Neither burst qualifies as responsive in this test. These are sample points, not a sustained capacity ceiling or a commercial SLA. Real device behavior, real store networks, a whole trading day, host-to-host scaling and simultaneous 10,050 network connections were not tested. No broader architecture change or follow-on item.

## Scoped regression

API build and typecheck, scoped ESLint and Prettier passed. 44/44 transaction preview integration cases passed with the test listener bound to loopback, including the simultaneous-key regression, denied access, replay, rollback and queue warning coverage. Merchant transactions-page 19/19 and shared api-client 101/101 passed. These two client suites are component and client tests. No live three-app UI, physical hardware test or full monorepo run in this scope.

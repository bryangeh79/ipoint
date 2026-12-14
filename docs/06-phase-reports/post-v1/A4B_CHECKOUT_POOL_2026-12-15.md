# A4b — isolated pool and workload comparison

December 15, 2026. Shared checkout `codex/sellable-delivery` at `b42ce4b0` after [A4](A4_CHECKOUT_PEAK_2026-12-15.md). No product, default, migration, commercial or authority change. No live data, external load, paid resource or deployment.

## Experiment boundary

- One disposable local PostgreSQL 17 instance, cap six CPUs and 12 GiB RAM including a 9 GiB memory filesystem. Local Redis 7 limited to 192 MiB. Each arm starts from the same freshly migrated, scaled database copied inside this instance. 1,000,000 synthetic members, 10,050 branches, synthetic packages A–F. A4's committed scale script had a broken quoted guard and repeated SQL. Fixed that test asset and built the entire fixture from scratch. The original A4 measurements had used the working local SQL in separate steps.
- One Node application per stage, no HTTP or network latency outside localhost database calls. Pool size overridden only on the test module's instance. Sequential order 10 (unchanged control), 6, 16. For each, 1,005 sales from 64 closed-loop callers and then one synchronized sale per 10,050 distinct stores with one distinct customer per store. The first 1,005 also use the store-matched buyers for an identical next-day cohort. This differs from the earlier A4 warm-up mix. Compare the three arms here, not absolute milliseconds across runs. No worker draining during these paired stages.
- Stage checks required at least 2 GiB free disk, 8 GiB available host memory and 1 GiB free test tmpfs. The load driver checks host headroom and its own sampled 2 GiB RSS ceiling each second, stops scheduling on pressure or excessive failures and lets already admitted transactions finish. A synchronized wave may already have entered the pool by then. PostgreSQL remains resource-capped. No restart or cleanup of pre-existing services.
- Reproduce on localhost only. Build the API, migrate a disposable database matching the script guard, load six-month-fixture.sql then checkout-peak-scale.sql with ON_ERROR_STOP. Copy the empty scaled fixture for each arm. Run `pnpm --dir apps/api exec tsx ../../tests/simulation/checkout-peak.mjs surge 1005 64 0 LIMIT`, then `surge 10050 10050 0 LIMIT` with the same limit. Pool 10 remains the product default.

## Paired service results

Each triple is p50 / p95 / p99. All 33,165 sales succeeded on first submission, zero unexpected errors. Each per-sale acquisition total covers pool.connect wait, including initial connection creation, across preview and confirmation. Rest of receipt time is that sale's elapsed time less those acquisitions. It includes SQL, Node, round trips and lock waits. Excludes the QA insert from receipt timing. Throughput includes that insert. Separate percentile columns cannot be added. One run per combination, no statistical significance claim.

| Sample | Seconds | Completed/s | Preview ms | Confirm ms | Receipt ms | Total acquisition ms | Rest of receipt ms |
| --- | ---: | ---: | --- | --- | --- | --- | --- |
| ten-c64 | 5.77 | 174.04 | 183.6 / 283 / 316 | 100.4 / 219 / 272.3 | 305 / 371.3 / 479.9 | 248.7 / 317.5 / 410.3 | 54.9 / 69.4 / 92.6 |
| six-c64 | 6.77 | 148.56 | 199.9 / 358.2 / 376.5 | 115.8 / 229.7 / 279.1 | 349.3 / 421 / 469.6 | 309.9 / 380.1 / 427.1 | 39.6 / 45 / 51.4 |
| sixteen-c64 | 5.74 | 175.07 | 168 / 279.3 / 318.9 | 119.8 / 226.7 / 262.1 | 300.9 / 400.9 / 473.2 | 212.1 / 301 / 377.2 | 87.6 / 107.3 / 151.5 |
| ten-peak | 55.21 | 182.04 | 13495.2 / 18744.8 / 19283.2 | 23614.8 / 33990.8 / 34824.8 | 37103.6 / 52740.1 / 54108.4 | 36975.3 / 52654 / 54023.2 | 129.8 / 179 / 186.9 |
| six-peak | 66.28 | 151.63 | 15736.4 / 21358.3 / 21846.8 | 27973.2 / 41658.1 / 42928.8 | 43709.6 / 63019.1 / 64775.6 | 43583.9 / 62937.3 / 64702.9 | 123.9 / 174 / 180.6 |
| sixteen-peak | 54.28 | 185.16 | 13585.7 / 18918.6 / 19469.9 | 23246.4 / 32977.4 / 33877.2 | 36837 / 51892 / 53352.7 | 36679.9 / 51754.1 / 53231.4 | 157.7 / 215.5 / 233.6 |

| Sample | Pool limit | Peak queued | Node RSS MiB | Node CPU s | PG CPU s | PG container GiB end | Summed SQL s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ten-c64 | 10 | 54 | 436 | 10.00 | 17.29 | 4.88 | 5.07 |
| six-c64 | 6 | 58 | 437 | 9.69 | 15.69 | 5.04 | 4.81 |
| sixteen-c64 | 16 | 48 | 435 | 10.12 | 18.98 | 5.21 | 5.50 |
| ten-peak | 10 | 10040 | 793 | 64.56 | 167.60 | 5.03 | 45.80 |
| six-peak | 6 | 10044 | 781 | 64.94 | 153.70 | 5.19 | 42.77 |
| sixteen-peak | 16 | 10034 | 803 | 65.98 | 181.61 | 5.35 | 48.70 |

The CPU columns are cumulative processor seconds including initialization, not wall time. PG memory includes shared data, tmpfs and all three resident fixtures. The SQL column sums pg_stat_statements execution time for statements called at least 100 times, 38,190 calls per small stage and 381,900 per burst. Concurrent execution overlaps. No DB deadlocks were observed.

**Decision: keep ten.** At 16, synchronized p99 improved by only 0.76 seconds (1.4%) with 1.7% more throughput and 8.4% more PG CPU time than ten. The p99 portion outside the queue increased from 186.9 to 233.6 ms. The gain is smaller than the variation across prior A4 runs. Six reduced throughput materially. The single Node process used about 65 CPU seconds across each burst. These data do not establish CPU as the only limit or justify a default change. All three still queued more than ten thousand acquisitions at peak. None resolves the multi-second synchronized tail.

## Backlog, controls and overlap design

In each arm the existing internal probe flagged 22,110 pending dispatches at threshold 100, then returned OK with zero pending. Ten local worker loops drained each arm separately after the paired samples. Elapsed seconds were 65.58 (10), 65.68 (6) and 66.84 (16). The pool override ends with the checkout process. Drain times use the ordinary worker harness and do not compare worker pool sizes. Each arm completed all events once on the first attempt. COM budget used 9,828 of 99,999,999 and remained OK. No notifications left the machine.

Each arm matched the independent fixture calculation for 11,055 distinct orders, MYR 1,934,638.80 sales, 249,876.22 MCP debits, 765.814810 points reserved and 9,828 original commissions totaling MYR 2,123.51, with distinct public references and economic keys. Snapshot, audit, dispatch and account checks passed. These three copies reuse the same workload. Do not sum them as distinct customers.

For the five-minute run, keep the ten-connection arm after its first drain. Use `overlap 18000 96 60 10` with the same runner. Advance the application clock in real time from synthetic MY noon on December 16. Start the real December 16 daily job 60 seconds into the run. Five commission loops share the checkout pool. A separate single read-only connection samples direct PostgreSQL blockers every 250 ms. Match the active confirmation's connection and its prior-day buyer while collecting the wait, then intersect with timed-out orders. The observer counts sampled queries separately from orders. Missed samples cannot exclude other blocking.

One in every 100 arrivals intentionally buys again from a day-one wallet. The other orders use a rotating set of 1,500 buyers outside that cohort. The test is deterministic and the mix is a stress assumption. It gives no estimate of the live return rate. The daily job reads eligible plans and writes wallets inside a single transaction (`apps/api/src/daily-job/job.service.ts`, processDailyAccruals). Confirm uses a three-second lock timeout. The database retry set covers 40001 and 40P01, excluding 55P03. No change to locks, transaction boundaries, authorization, fees or retries.

Use `checkout-peak-check.sql` and `checkout-overlap-check.sql` after the second drain and again after the isolated refund. For each, require matching row counts, zero exceptions, and no unmatched idempotency keys. The original and compensating entries stay separate.

## Settlement contention found

**First submission failed for 39 of 18,000 sales (0.217%).** Every one of those 39 was a purchase by a buyer with a prior-day plan. There were 180 such purchases over the entire five minutes, so 21.67% of that intentionally exposed subset timed out. All 17,820 other purchases succeeded immediately. This subset percentage is specific to the chosen arrival times and job order. It cannot be used as a forecast.

| Real-time window | First receipts | First failures | Receipt p50 / p95 / p99 / max ms |
| --- | ---: | ---: | --- |
| Before job | 3,601 | 0 | 36.8 / 48.7 / 57.7 / 122.4 |
| During job | 7,936 | 39 | 39.2 / 49.3 / 60.0 / 2,932.3 |
| After job | 6,424 | 0 | 36.0 / 43.5 / 50.3 / 87.7 |

Success buckets use checkout start time. Failures are grouped by time of exception. The job took 132.915 s and completed 11,055 of 11,055 plans for 10,050 buyers. Sampling found 41 wallet statements directly waiting on that job, matched to 41 previous-buyer confirmations, up to two at once. All 39 SQLSTATE 55P03 failures matched those wallet waits. Timeout p50 / p95 / p99 were 3,029.5 / 3,034.9 / 3,035.9 ms. Two observed waits succeeded without replay. The successful returning cohort alone had p99 1,266.1 ms, max 2,932.3 ms. A fast aggregate p99 obscures this problem.

- All 18,000 arrivals were issued to 10,050 stores for 1,665 distinct buyers. There were 96 scheduling slots, at most nine active checkout flows and four sampled pool waiters. Over 300.024 seconds, first success was 17,961 (59.87/s). Preview p50 / p95 / p99 was 12.1 / 16.2 / 20.5 ms, successful confirmation 25.4 / 31.9 / 37.8 ms and successful receipt 37.7 / 47.4 / 56.7 ms. Successful checkout acquisition totals were 0.0 / 0.1 / 2.9 ms and other elapsed time 37.7 / 47.1 / 55.1 ms. Node peak RSS 504 MiB, CPU 236.83 s. PG CPU 661.60 s, ending container memory 5.92 GiB. No deadlock, other exception or resource stop.
- In the harness, wait until all arrivals finish. For each timed-out sale verify no committed confirm record, reuse the exact branch, preview and confirm key, then send again and require the same transaction number. All 39 recovered, 39 additional duplicate responses matched, zero new charges. The run reached that point at 301.207 s. Elapsed time to recovered receipt from the original start was 145.63 s median, 226.71 s max, including deliberate delay and serial replay. This is a test-driven recovery within preview validity. The product did not automatically recover 55P03. No evidence of recovery after preview expiry.
- Five shared-pool loops finished all 36,000 new dispatches. The sampled high was 13 unfinished, with two measured after replay and 0.058 s to observe completion. The one-second samples can miss a short peak. Repeating the job returned the same job ID with no work, unchanged 11,055 accruals and 51,165 wallet entries. All latency comparisons use a monotonic clock. The synthetic application wall clock advances in 50 ms steps, so simulated stored timestamp differences are unsuitable for latency.

## Accounting and refund

Across both days in the overlap database, 29,055 expected sales matched 29,055 distinct receipts, 29,055 confirm keys and 58,110 dispatches completed once. No unfinished previews, audit/timeline errors, key differences, snapshot errors, wallet sequence breaks or MCP balance discrepancies. MYR 5,084,518.80 gross, 656,754.97 MCP original debits and 33,342 original commissions for MYR 8,157.70. Original reward reservations totaled 2,012.652310 points. All 11,055 day-one releases and credits matched 765.814810 points. The next day's purchases still held 1,246.837500 points pending.

The owner requested one full refund for an already settled sale with a returning buyer. A local assertion initially expected CONFIRMED after the request, but the correct intermediate state is REFUND_REQUESTED. A local query quoting error also interrupted the test before execution. Checked the one pending request and zero executions, then resumed that same request without creating a replacement. The first execution and same-key replay returned identical results with one execution. No direct balance writes.

| Evidence | Before execution | After execution and replay |
| --- | ---: | ---: |
| Merchant available MCP | 99,937.96 | 99,958.79 |
| Member available points | 0.207570 | 0.103410 |
| Member reversed points | 0 | 0.104160 |
| Member next-day pending points | 0.102660 | 0.102660 |
| Total commission MYR | 8,157.70 | 8,157.49 |

The original accrual, available credit and new pending entry IDs stayed unchanged. Exactly one correction-linked wallet compensation and one 20.83 MCP credit linked to the original debit. One linked MYR −0.21 commission matched its original beneficiary, amount and rate snapshot/version. All 33,343 ledger references and economic keys distinct. Final available 765.710650, reversed 0.104160 and pending 1,246.837500 points. Both SQL audits still showed zero exceptions. No mismatch in points or MCP, MYR 0.00 difference.

## Matched five-minute control and receipt recovery

After the overlap run, use the separate, drained `ipoint_sixmonth_qa_a4_six_load` copy and run `control 18000 96 60 10`. The database name reflects only its earlier burst trial. Both five-minute runs explicitly used ten application connections. The control used the same next-day clock, buyers, shops, amounts, pacing and five worker loops with no settlement job. The observer does not poll when the job is absent. Paired comparison of all 29,055 rows by sequence, day, shop, buyer, cents, stored branch, member, purchase amount, cap, daily reward and debit found zero differences. Comparison of all 33,342 original commissions by sale, beneficiary, entry type, basis, rate and amount also found zero differences. Exclude the deliberate post-run reversal from this comparison.

| Control measurement | Result |
| --- | --- |
| First completion | 18,000 / 18,000 in 300.017 s, 60.00/s, zero errors, including all 180 returning purchases |
| Preview p50 / p95 / p99 | 11.7 / 14.6 / 18.2 ms |
| Confirmation p50 / p95 / p99 | 23.7 / 28.6 / 35.1 ms |
| Receipt p50 / p95 / p99 / max | 35.4 / 42.4 / 51.8 / 111.0 ms |
| Returning receipt p99 | 61.2 ms |
| Receipt acquisition p50 / p95 / p99 | 0 / 0.1 / 0.1 ms |
| Other elapsed p50 / p95 / p99 | 35.4 / 42.4 / 51.8 ms |
| Concurrency | Seven active sales at peak, zero sampled pool waiters |
| Usage | Node 484 MiB RSS peak, 211.72 CPU s. PG 570.20 CPU s, 6.24 GiB container end |
| Dispatch | 36,000 new, sampled peak 21 unfinished, five at completion, drained in 0.059 s |

All 58,110 dispatches completed once in this copy. All 2,012.652310 points remained pending for 11,535 wallets, zero available or reversed, zero balance exceptions. No incomplete previews, mismatched audit trails, MCP differences, deadlocks or safety stops. Separate copies and sequential runs limit timing inference.

On a third small synthetic fixture, Playwright Chromium used a 390 × 844 touch viewport, the merchant TransactionsPage in a local shell, authenticated test owner sessions and local Nest HTTP. The fixture applied RFC variant/version bits to generated UUIDs. For two MYR 100 purchases, cut the successful confirmation response after the server committed. In the first shop, a second click reused the original key and returned receipt 1. One sale, one plan, one 2.50 MCP debit. In the second, close the page offline, reconnect, open history and retrieve receipt 2 without resubmitting. One sale, one plan, one 5.00 MCP debit. Zero unexpected HTTP errors. These are post-commit connection losses, distinct from the pre-commit 55P03 failures. No physical handset, installed PWA or live wireless link was tested.

## Disposition

Keep the default pool and operating rules unchanged. Five minutes at 60 scheduled sales/s with commissions and no daily job is a demonstrated point on one host. It does not establish a safe ceiling, long-duration capacity, cross-host behavior, or a successful 10,050-store simultaneous launch. Under settlement the same rate was not error-free. There is no basis here for buying resources or raising connection limits. The wallet lock requires separate financial review of any proposed change to settlement transaction scope, restart and reversal invariants. More connections alone cannot release an existing row lock. Separate the peak queue problem from this contention in any follow-up.

API build, simulation syntax, formatting and scoped Git checks passed. Independent read-only financial review informed the lock matching, recovery and refund checks. Product code, three app contracts, permissions, schemas, settlement boundaries and historical data unchanged. No new claim about unrelated type checks, broader regression suites, mobile hardware or external capacity. Work stops at A4b.

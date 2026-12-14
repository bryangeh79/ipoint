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

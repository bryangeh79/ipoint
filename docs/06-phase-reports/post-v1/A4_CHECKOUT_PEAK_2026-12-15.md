# A4 — checkout peak latency and stability

December 15, 2026. Bryan authorized isolated performance diagnosis and reversible checkout optimization after D-088. Baseline `e71b4c69` on the shared branch. No commercial, authorization, accounting or operational policy change.

## Baseline

Repeated the [E3](E3_PILOT_CAPACITY_2026-12-15.md) same-host service workload. One local Node process per stage, ten pooled connections, PostgreSQL 17 with six CPUs, 12 GiB cap and 9 GiB tmpfs. A4 adds pg_stat_statements, pool acquisition timing and direct service receipt timing. Synthetic million-member database, 10,050 stores, six packages, 11,550 participating buyers across 12,060 purchases worth MYR 2,110,415.10. API service calls exclude HTTP, login, browser and WAN. No commission polling during the paired workload.

All 10,050 simultaneous checkouts succeeded. The pool queued 10,040, with p99 wait 36,406.2 ms across acquisitions including QA. The highest cumulative SQL execution class (MCP posting) averaged 0.429 ms per call. Pool fan-in, many sequential round trips and application processing dominate elapsed time. The service response p99 was 59,088.9 ms. Stored preview-to-confirm p99 was 59,055 ms vs E3 59,904 ms. The QA insert behind other work pushed total p99 to 60,052.1 ms. Do not use bookkeeping latency as receipt latency.

## Reproduction

Build API, apply migrations on a new disposable localhost database matching the harness guard, then use `tests/simulation/six-month-fixture.sql` and `tests/simulation/checkout-peak-scale.sql`. Use the same blank scaled data for each arm. Run `pnpm --dir apps/api exec tsx ../../tests/simulation/checkout-peak.mjs` once per argument set in sequence. Both arms use read 500 20, read 10050 250, read 10050 10050, write 335 20 16.75, write 670 40 33.5, write 1005 64 and surge 10050 10050. The original E3 100k-member lookup is outside the A4 checkout comparison. Percentile arrays report p50/p95/p99/max in ms. The fixture business date is December 15 MY. Use the matching test clock for settlement.

## Implementation and paired results

The two paired runs started with the same scaled fixture on the same PostgreSQL instance. Each includes two 20-second paced samples and one continuous 64-caller sample, then the one-shot synchronized burst. The after arm used the optimized checkout path before adding passive queue observation. The final repeat includes the observer and starts on the populated baseline database. Report these separately. Each sample below had zero unexpected failures (0%). Success/s includes QA bookkeeping. Peak active counts logical checkout flows, waiting counts queued pool acquisitions sampled every 100 ms, and each latency triple is p50 / p95 / p99. Percentiles of separate stages cannot be added.

| Sample | Sales | Seconds | Success/s | Peak active / waiting | Preview ms | Confirm ms | Receipt ms | QA total p99 ms |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- | ---: |
| before-pace1 | 335 | 19.993 | 16.76 | 2 / 0 | 14.6 / 17.2 / 25.7 | 24.5 / 28.6 / 38.8 | 39.1 / 44.6 / 59.7 | 60.6 |
| after-pace1 | 335 | 19.984 | 16.76 | 2 / 0 | 12.5 / 14.8 / 21.4 | 22.5 / 27.5 / 39.6 | 35.1 / 42.1 / 56.2 | 56.9 |
| before-pace2 | 670 | 20.007 | 33.49 | 4 / 0 | 13 / 15.2 / 18 | 24.2 / 28 / 32.1 | 37.3 / 42.7 / 48.5 | 49.1 |
| after-pace2 | 670 | 20.003 | 33.49 | 4 / 0 | 11 / 12.8 / 15.4 | 21.9 / 25.7 / 29.4 | 32.9 / 38.2 / 42 | 42.7 |
| before-c64 | 1005 | 6.346 | 158.38 | 64 / 54 | 208.7 / 331.2 / 374.1 | 103.3 / 218.8 / 275.3 | 335.9 / 417.9 / 484.7 | 530.2 |
| after-c64 | 1005 | 5.706 | 176.13 | 64 / 54 | 164.6 / 291.6 / 336.8 | 103.7 / 208.4 / 275.1 | 295.7 / 373.7 / 452.6 | 482.2 |
| before-peak | 10050 | 60.187 | 166.98 | 10050 / 10040 | 15177.4 / 20885 / 21371 | 25433.4 / 36746.8 / 37729 | 40610.8 / 57627.6 / 59088.9 | 60052.1 |
| after-peak | 10050 | 55.293 | 181.76 | 10050 / 10040 | 13491.8 / 18688.4 / 19135.8 | 23463.6 / 34152.5 / 35099.1 | 36957.1 / 52844 / 54237.2 | 55163.2 |

- Two fewer pool acquisitions per checkout. Combine the authorized branch replay read with market settings and the package read with the branch MCP estimate. Preserve null/error precedence and the locked confirmation balance recheck. Reuse only the last timezone formatter, never the date, account, fee or reward data.
- Group independent audit and timeline writes, preview completion, confirmation closure and idempotency updates via data-modifying CTEs. Insert both commission dispatches with one conflict-safe statement. The original financial transaction, audit fields, preview and MCP locks, wallet and posting owners, outbox, retries and receipt contract stay intact. No migration or change to pool size, timeout, rate, permission or ledger rules.
- High-frequency top-level statements measured by pg_stat_statements fell from 46 to 38 per sale including transaction control and QA bookkeeping. Acquisitions fell from 100,501 to 80,401 including the initial fixture query. Paired acquisition p50 / p95 / p99 changed from 1,311.3 / 30,451.8 / 36,406.2 to 1,605.2 / 29,590.4 / 34,177.9 ms. The median rose, and peak queue depth remained 10,040. Sampled peak Node RSS was 778 vs 767 MiB. Stored p99 fell from 59,055 to 54,207 ms, receipt p99 improved 8.2% and synchronized throughput rose 8.9%. These are observations, not confidence bounds. At the lower paced rate confirmation p99 increased slightly.
- No changes to the member, merchant or admin app data contracts. Merchant checkout, receipt, list and correction reuse the existing API. Member rewards and admin reconciliation consume the same records. No new client authority. The independent read-only Astra review, including the observer follow-up, found no blocking financial or authorization issue.

## Final build, staged burst and observation

Ran a single wave of 10, 50, 250, 500, 1,000 then 10,050 distinct stores and buyers per stage on the populated arm. The second 10,050 wave is a repeat on its own process and a different database state, not a throughput guarantee. All stages had zero unexpected failures.

| Sample | Sales | Seconds | Success/s | Peak active / waiting | Preview ms | Confirm ms | Receipt ms | QA total p99 ms |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- | ---: |
| final-ramp10 | 10 | 0.134 | 74.40 | 10 / 0 | 64.8 / 67.4 / 67.4 | 62.7 / 65.6 / 65.6 | 127.7 / 129.8 / 129.8 | 130.6 |
| final-ramp50 | 50 | 0.432 | 115.79 | 50 / 40 | 128.5 / 160.6 / 162.4 | 195.9 / 264.6 / 265.3 | 324.4 / 423.3 / 424.8 | 427.3 |
| final-ramp250 | 250 | 1.559 | 160.37 | 250 / 240 | 419.7 / 549.7 / 561.2 | 676.1 / 952.6 / 976 | 1095.9 / 1501.6 / 1535.7 | 1550.2 |
| final-ramp500 | 500 | 2.940 | 170.06 | 500 / 490 | 777.8 / 1070 / 1091.9 | 1263.4 / 1763.3 / 1808.6 | 2032.6 / 2833.3 / 2901.5 | 2928.1 |
| final-ramp1000 | 1000 | 5.598 | 178.62 | 1000 / 990 | 1426 / 1978.7 / 2024.2 | 2391.1 / 3364.7 / 3469.9 | 3808.7 / 5337.3 / 5487.2 | 5581.1 |
| final-peak | 10050 | 56.524 | 177.80 | 10050 / 10040 | 13393.2 / 18686.5 / 19147.5 | 23934.3 / 35314.8 / 36289.9 | 37327.4 / 54001 / 55435.5 | 56387.9 |

The final 10,050 repeat had stored p99 55,404 ms, acquisition p99 35,297.7 ms, sampled Node RSS 776 MiB, ten connections, and 23,720 queued dispatches across all six stages. Long synchronized waits remain unresolved.

## Monitoring and regression evidence

- During the paired optimized wave the existing probe saw ten sessions out of 100 possible DB connections and no server saturation warning while the app pool was fully occupied. The existing outbox threshold of 100 fired at 4,020 and 24,120 pending and cleared at zero. The reference probe on a separate empty QA database reported COM ok at 79,999,999, warning at 80,000,000, critical at 95,000,000 and exhausted at 99,999,999. Test counter values only. No external notification.
- Added process-local CHECKOUT_POOL_BACKLOG using shared pool counters only. Recheck the queue after one second if waiting callers reach the pool size, with a 60-second per-service cooldown. The first synchronous prototype missed same-turn submissions. The final version samples after the event loop turn. A held ten-connection test with 21 repeated previews gave one warning and one preview. It cannot attribute shared pressure to a particular caller. No production settings changed.
- API build, typecheck, scoped lint and 81 tests passed (44 HTTP/service preview and confirmation cases, 29 reads and 8 hardening cases). Coverage includes denied access, market isolation, missing settings and account vs zero MCP, 20-way replay, lock serialization and rollback at ten boundaries including timeline and outbox. A separate 20-sample local HTTP check gave preview p99 101.87 ms and confirmation p99 481.73 ms. This is not a 10,050-user HTTP test.
- Paired drain with ten polling loops and no new arrivals, 24,120 jobs each, first attempt only, 78.40 and 82.56 seconds. Some local compilation and test activity overlapped the second drain, so no drain speedup is claimed. Independent oracle matched 11,561 distinct earnings and keys worth MYR 2,596.90, 272,602.61 MCP and 12,060 sales per arm. Zero before/after accounting difference.
- On the optimized arm, December 16 MY daily accrual credited 12,060 plans with 835.3696125 points in 122.42 seconds. Rerun processed zero. One full refund executed twice with the same key added one execution, returned 21.21 MCP, removed 0.070685 points and reversed three earnings for MYR 0.84. Closing net 272,581.40 MCP, 835.2989275 points, MYR 2,596.06 commission. No missing or duplicate offsets, wrong wallets or merchant balances. The read-only checkout-peak-check.sql also reported zero snapshot, audit, dispatch, MCP and wallet movement errors.
- Final Chromium mobile viewport (390 × 844), real merchant component and HTTP, local pre-authenticated synthetic sessions. A dropped response followed by a same-key retry returned the same receipt with one 2.50 MCP debit. A second dropped response, offline tab close, reconnect and history lookup found the original receipt with one 5 MCP debit. One plan per sale. Separate synthetic MY midnight test previewed at 23:59:57 and confirmed at 00:00:03. Preview start December 16, confirmed plan December 17, retry unchanged. Initial QA setup required ephemeral test keys and RFC UUID variant bits in the mobile fixture. No product validation was relaxed.

## Sustained mixed load and final reconciliation

Implementation `76848a6a337ef779fe90667e94c2ea62b7d95835`, baseline harness `67de09dc`, D-089. After the final staged burst ten polling loops drained 23,720 events in 72.10 seconds. The probe went from ALERT to OK. The populated arm then ran `mixed 10050 128 67` for 150.020 seconds with five concurrent worker loops sharing the ten-connection application pool in the same process. One sale per store per 150 seconds is a synthetic frequency assumption. Up to 128 driver loops could issue calls, but the paced workload reached nine concurrent checkouts. This is separate from the synchronized burst of 10,050 logical callers.

| Sales | Success/s | Errors | Preview ms | Confirm ms | Receipt ms | With QA ms |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 10,050 | 66.99 | 0 (0%) | 12.1 / 15.1 / 18.5 | 24.7 / 30.3 / 36.0 | 36.9 / 44.7 / 52.3 | 37.5 / 45.4 / 53.1 |

The one-second unfinished-work sample peaked at 13, seven remained after checkout, and all 20,100 events completed by the next drain check about 61 ms later. The 100 ms pool samples observed zero queued callers, acquisition p99 rounded to 0.0 ms and maximum was 14.4 ms. Peak sampled Node RSS 469 MiB. One PostgreSQL container observation was 216% CPU and 4.59 GiB including tmpfs. The probe read four pending during the run and zero after. A further poll claimed nothing.

The populated arm consists of 12,060 baseline sales, 11,860 final staged sales and 10,050 mixed sales. The separate optimized pair and negative fixtures are excluded. All 33,970 transaction numbers, reward plans, fee and MCP debit rows matched. Gross MYR 5,944,626.95, fees 767,874.25 MCP and pending wallet 2,353.1649275 points. No missing, duplicate or unmatched commission against buyer and store attribution, calculation basis and amount. All 35,257 originals had distinct reference and economic keys for MYR 8,250.19. All 67,940 dispatches completed on the first attempt. Zero incomplete idempotency rows, audit/timeline mismatches, wallet or MCP differences, or database deadlocks. This arm did not also settle the pending rewards. Daily settlement and the repeated refund above used the separate optimized 12,060-sale arm.

Additional final-build checks:

- On a separate disposable database, reran `tests/simulation/commission-dispatch-control.mjs` with two independent same-host worker processes and two replacements. Confirmed pause/drain, dual release, restart, manual plus automatic recovery, UTC rollover, corrections, 13 denial audits and blocked inconsistent evidence. The interrupted last claim remained 6/6, with no seventh automatic attempt. The nine-sale corrected sample ended with 17 originals (MYR 0.51), 17 linked offsets (MYR −0.51), 34 distinct references and keys, zero MCP and wallet deltas. Activation remained separate.
- On the mobile fixture, three waves of 21 confirm calls with one idempotency key and ten held pool connections produced one receipt, one 15 MCP debit and one plan. Logged one queue warning, none on immediate repetition, then one after advancing only the isolated monotonic test clock by 61 seconds. This verifies logger calls, not any outbound alert delivery.
- No cross-host, physical device, installed PWA, WAN, 10,050 simultaneous HTTP clients or multi-hour endurance result. The mobile history test used one receipt per branch and does not establish persistent offline key recovery among identical sales. No joint daily settlement under peak traffic. The synchronized tail remains around 55 seconds. No acceptable latency or sustainable ceiling is inferred. Scope stops at A4.

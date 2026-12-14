# A4 — checkout peak latency and stability

December 15, 2026. Bryan authorized isolated performance diagnosis and reversible checkout optimization after D-088. Baseline `e71b4c69` on the shared branch. No commercial, authorization, accounting or operational policy change.

## Baseline

Repeated the [E3](E3_PILOT_CAPACITY_2026-12-15.md) same-host service workload. One local Node process per stage, ten pooled connections, PostgreSQL 17 with six CPUs, 12 GiB cap and 9 GiB tmpfs. A4 adds pg_stat_statements, pool acquisition timing and direct service receipt timing. Synthetic million-member database, 10,050 stores, six packages, 11,550 participating buyers across 12,060 purchases worth MYR 2,110,415.10. API service calls exclude HTTP, login, browser and WAN. No commission polling during the paired workload.

All 10,050 simultaneous checkouts succeeded. The pool queued 10,040, with p99 wait 36,406.2 ms across acquisitions including QA. The highest cumulative SQL execution class (MCP posting) averaged 0.429 ms per call. Pool fan-in, many sequential round trips and application processing dominate elapsed time. The service response p99 was 59,088.9 ms. Stored preview-to-confirm p99 was 59,055 ms vs E3 59,904 ms. The QA insert behind other work pushed total p99 to 60,052.1 ms. Do not use bookkeeping latency as receipt latency.

## Reproduction

Build API, apply migrations on a new disposable localhost database matching the harness guard, then use `tests/simulation/six-month-fixture.sql` and `tests/simulation/checkout-peak-scale.sql`. Use the same blank scaled data for each arm. Run `pnpm --dir apps/api exec tsx ../../tests/simulation/checkout-peak.mjs` once per argument set in sequence. Both arms use read 500 20, read 10050 250, read 10050 10050, write 335 20 16.75, write 670 40 33.5, write 1005 64 and surge 10050 10050. The original E3 100k-member lookup is outside the A4 checkout comparison. Percentile arrays report p50/p95/p99/max in ms. The fixture business date is December 15 MY. Use the matching test clock for settlement.

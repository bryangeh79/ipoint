# E3 isolated pilot and capacity checks, December 15, 2026

**Launch blocked.** Bryan requested sequential checks on the one shared candidate `7777f81c` (product `c583d570`, post-D-085). Only synthetic fixtures, localhost, disposable PostgreSQL 17 and Redis 7, no external payment, real account, deployment, schema, UI or product change. All stages use the same checkout. Documentation commits do not change the candidate.

## Gate 0 — exhaustion and recovery

Reviewed the [previous two-process evidence](SIX_MONTH_FINANCIAL_SIMULATION_2026-12-13.md#capacity-and-recovery-evidence) against the unchanged allocator, worker, reprocess and refund owners. The 31 induced exhaustion errors and two stale FAILED dispatches are earlier evidence, not new measurements. With COM at 99998 a two-line job rolls back and a one-line job can still take 99999. All markets share this limit including reversals. Five exhausted attempts leave a terminal dispatch. UTC rollover (08:00 MY) does not reset FAILED or bypass database backoff. Successful source reprocessing leaves FAILED and the worker error string lacks the precise database cause.

Before real use, size references from peak entries including multi-line postings and reversals. Evaluate widening with compatibility checks. Record structured exhaustion cause, source, prefix and day. Defer confirmed capacity failures to the next eligible UTC window independently of the ordinary retry budget. Lock and reconcile the business source, beneficiary, posting keys and correction status before marking recovery, retaining original failure and recovery audit history. Pending corrections must wait. Completed refunds require zero original earnings or exact offsets. A failed refund execution requires its own original request and execution key. Do not replay it as an earning.

## Gate 1 — safety and recovery

- Selected integration cases on separate fresh databases in sequence. Merchant registration fixture and two authorization cases passed 3/3. Another account and incorrect market were denied branch access, an unprivileged admin was denied, and immutable email stayed unchanged. MCP owner checks passed 8/8 and negative HTTP checks passed 4/4. Coverage included wrong maker, unauthorized market, evidence requirements, cap checks, absent request, missing policy, self-approval despite elevated authorization (403), and injected execution failure. Both adjustment ledgers stayed empty. Request creation/submission audits existed, and the injected failure wrote EXECUTE_FAILED. No dedicated self-approval-denial action was observed among adjustment entity logs. Not every denied request was proven to have a standalone security audit. Tests used ephemeral test keys and isolated Redis. These are selected cases only.
- Chromium 390 × 844 touch emulation used the actual mobile TransactionsPage, typed client and Nest HTTP service in a temporary shell with an isolated synthetic session. The first fixture's hash UUIDs failed HTTP validation. RFC-compatible synthetic IDs resolved the fixture issue without relaxing validation. A MYR 100 sale completed server-side, then the first confirm response was delayed 450 ms and dropped. In-page retry reused the key and returned the same number 1. Reopening history in a fresh page retrieved that receipt. One sale, one plan and one debit of 2.50 MCP, closing 99,997.50. No physical handset, service worker, login, camera or full offline restart of an unresolved attempt was tested.
- A native logical backup at a quiet point was restored to a new disposable database. Row counts and ordered row digests matched across 141 public/QA tables and the sequence value matched. Two restored pending jobs were held by an isolated transaction lock. Calling stop while both were PROCESSING did not cancel either. Both finished on attempt one after release, with two earnings and no change on another poll. The existing stop is local, cannot drain all instances, and does not block manual polling or automatic start on restart. Require a coordinated pause, in-flight accounting and verified resume procedure before operations. This restore does not prove off-host disaster recovery or point-in-time restore.
- No shared release label paired with verifiable build IDs was identified in the three app source searches. Track a shared release plus actual per-app build provenance as a backlog item only.

## Gate 2 — six-store synthetic pilot

One mobile checkout at each of six stores using packages A through F including the lost-response sale above. All six receipt numbers reopened from history. No real store device or live account participated. The CLI was unavailable offline, so the local Playwright browser library ran a temporary component harness. The browser exercised checkout and history. Refund execution and settlement used the service layer.

| Synthetic event | Independent result |
| --- | --- |
| Six sales of MYR 100 on December 15 | MCP fees 2.50, 5, 10, 15, 20 and 25 posted once each, total 77.50. Eight earnings MYR 1.31 under the fixture successor rates. |
| December 16 | Six credits 0.2375 points. Repeating the job added zero. |
| Refund of sale 1 and repeat with the same execution key | One execution returned 2.50 MCP and removed 0.0125 points. Two opposite entries netted that sale to zero. Net commission MYR 1.25 and net fees 75 MCP. |
| December 17 | Five credits 0.225 points. No credit to the refunded plan. Closing available 0.45 points and pending zero. Repeating the job added zero. |

The transaction, fee, reward and commission oracle used the fixture tier, amount and referral identities. Ten public references and ten business keys were distinct, with zero posting differences. The isolated probes were allowed to proceed for diagnosis only. Gate 0 and the operational pause gap remain open.

## Gate 3 — staged capacity, same-host diagnostics

One local Node process per stage, normal 10-connection application pool, one disposable PostgreSQL 17 instance capped at six CPUs and 12 GiB RAM, 9 GiB tmpfs storage. The hardware, cache, loopback and memory disk are unlike production. All stages ran sequentially. Direct backend calls exclude browser, HTTP, authentication and WAN costs. There were 1,000,000 member, profile and QR rows, 10,050 distinct merchant owners, stores, package assignments and MCP accounts. Most members were inactive in this run. The original 1,500 had the deep referral fixture. Added buyers had no upstream links. Most added stores shared one synthetic recruiter, with every ninth unassigned. The six test packages and synthetic successor commission rates came from the existing simulation. No paid business activity was involved.

| Stage | Calls | Peak in flight | Completed/s | p95 / p99 ms | Unexpected errors |
| --- | ---: | ---: | ---: | ---: | ---: |
| Member lookup, 100k members | 500 | 20 | 3,017 | 7.4 / 22.4 | 0 |
| Member lookup, 1m members | 500 | 20 | 2,927 | 7.8 / 22.4 | 0 |
| Member lookup, 1m members | 10,050 | 250 | 3,552 | 76.4 / 79.4 | 0 |
| One simultaneous lookup per store | 10,050 | 10,050 | 3,536 | 2,735.8 / 2,780.5 | 0 |
| One sale per store per ten minutes, 20 s sample | 335 | 2 | 16.76 | 45.5 / 56.7 | 0 |
| One sale per store per five minutes, 20 s sample | 670 | 4 | 33.49 | 41.0 / 65.5 | 0 |
| Continuous checkout, 64 callers | 1,005 | 64 | 161.79 | 516.1 / 523.3 | 0 |
| Synchronized checkout, one distinct buyer per store | 10,050 | 10,050 | 164.65 | 60,883 / 60,903.2 | 0 |

The sale timers include preview, confirmation and a QA bookkeeping insert. In the synchronized burst the last step queued behind application calls. It is not a customer wait measurement. In the same burst the preview step measured 21,569.6 / 22,138.1 ms and the confirmation step 36,865.1 / 37,811.2 ms at p95 / p99. The stored interval from preview timestamp to confirmation timestamp was 58,392 / 59,904 ms, excluding final response delivery. Preview timestamps spanned 129 ms. The 10,050 logical calls were multiplexed through ten connections, with 10,040 queued. This does not represent 10,050 simultaneous database connections or physical phones. The burst took 61.04 seconds including bookkeeping. Peak sampled Node RSS was 765 MiB. PostgreSQL container samples during the burst reached 311% CPU (about 3.1 cores) and 2.58 GiB including memory-backed storage. These observations are not sustained capacity limits.

Before refunds the 12,060 confirmed sales across 10,050 stores and 11,550 buyers grossed MYR 2,110,415.10. There were 12,060 distinct numbers, MCP ledger debits and reward plans. Net debits were 272,602.61 MCP with zero branch balance mismatches. Dispatch polling was intentionally held throughout write tests to measure backlog recovery separately. The short samples do not test sustained joint checkout, worker and settlement load.

### Dispatch interruption and capacity implications

Ten concurrent polling loops drained the 24,120-event backlog. An isolated test connection held a lock. Only the blocked statement in the disposable load database was cancelled after checking its exact blocking connection. Nine of the first ten events completed. One recorded an error and waited through normal backoff. At 59.04 s all other events were complete. At 60.27 s the retry succeeded, with zero pending, terminal or missing events. Batch p95 / p99 were 359 / 443 ms for the bulk drain, up to ten items per batch. This is an isolated queue drain with no new arrivals.

The oracle independently joined beneficiaries, source IDs, economic types, bases and rounded amounts. All 11,561 expected earnings had unique public numbers and unique economic keys. G1 MYR 184.50, G2 MYR 96.89 and recruitment MYR 2,315.51 totalled MYR 2,596.90, difference MYR 0.00.

For sizing only, the synthetic mix used 11,561 / 12,060 COM numbers per sale before refunds. If every store averaged one sale per ten minutes for ten hours, that mix would imply 603,000 sales and 578,050 original earnings, filling a fresh 99,999 counter in about 104 minutes. At one per five minutes this becomes 1,156,100 earnings and about 52 minutes. These projections exclude reversals, adjustments, other markets and changing referral mix. The 20-second paced samples cannot establish actual sustained capacity. The observed latency and shared number space both block a readiness claim.

### Settlement, refund and closing checks

Using the same blocked-statement technique, cancellation of a daily accrual scan returned 57014 with no committed job row or wallet change. The same business date ran again in 117.20 seconds and credited all 12,060 plans exactly once. A repeat added zero. The independent plan, member and wallet comparison matched 835.3696125 points with zero pending and zero errors. A failed attempt with no persisted job row requires external visibility. Interruption was tested at the scan, not by cutting power mid-commit.

The refund test held the commission ledger, then cancelled the waiting statement in execution. HTTP-equivalent service error 409 left the existing request, balances and ledger counts unchanged. With the original request and key, retry and repeat produced exactly one execution on a MYR 154.77 purchase. It returned 38.69 MCP, removed 0.077385 points and posted three matching opposite entries for MYR -1.55. The affected commission net was MYR 0.00. Final net commission was MYR 2,595.35, fees 272,563.92 MCP and available points 835.2922275. All 11,564 ledger numbers and economic keys were distinct. The 36,181 wallet movements had consistent before/after deltas. Zero wrong closing wallets, merchant balance errors, commission residual errors, reference collisions or load-database deadlocks.

On the restored copy a second MYR 100 sale lost its confirmation response. The mobile harness went offline, closed the page without resubmitting, reconnected and opened history in a new page. Its sole branch receipt was sale 2. The server saw one confirm and one 5 MCP debit with one reward plan. Both newly queued events completed and a further poll claimed none. The restored copy ended with four completed events and three distinct postings. This manual history recovery does not establish durable key preservation after a reload or a way to identify one among many identical sales.

### Limits and handover

- No physical device, installed PWA, cross-host network, failover, off-site restore, long-duration soak or mixed traffic was tested. Confirm acceptable customer latency, durable unknown-outcome recovery and pause controls before live trials. Merchant checkout and history called real HTTP endpoints. Member and admin presentation were not retested. No matching direct dispatch-counter client consumer was found in the three source trees. The underlying access, ledger and contract paths are unchanged.
- Test setup exposed three early worker polls on empty access-test databases before migration. The selected cases passed after schema initialization. Enforce migration readiness before worker start. Two diagnostic query mistakes were corrected and rerun. The three deliberate statement cancellations were confined to the disposable load database. The test harness, synthetic sessions and raw logs remain outside Git.
- The recorded E3 evidence does not authorize launch, commercial changes, automated redelivery, widened numbering or alerts. Prioritize the capacity and recovery contract, failure audit and coordinated pause. Repeat with measured cross-host mixed load and real device acceptance after approval.

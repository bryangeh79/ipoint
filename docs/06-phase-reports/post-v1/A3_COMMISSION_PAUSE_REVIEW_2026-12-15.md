# A3 transaction commission pause — authorization and baseline review

> Historical baseline. D-088 resolved the pending authority decision for isolated A3 testing. See the [implementation and evidence](A3_COMMISSION_CONTROL_2026-12-15.md).

2026-12-15. Shared branch `codex/sellable-delivery`, tested at `22586043`. **Open. No batch control or permission was activated.** This record is evidence for the next decision, not acceptance of A3.

## Authority boundary

- [E3, Gate 1](E3_PILOT_CAPACITY_2026-12-15.md) records that the worker's local stop flag cannot drain another instance or stop manual polling. [Operations §3.4](../p8-s7/P8_S7_OPS_RUNBOOKS_RELEASE_CHECKLIST.md) calls for pausing dependent jobs while retaining pending work. It names no batch authority or recovery approval workflow.
- [Baseline §8.8](../../00-master/BASELINE_ACKNOWLEDGMENT_V1.1.md) places emergency pause under daily iPoint distribution. [P5 §§3.2 and 25](../../05-phase-contracts/P5-S0-AGENT-COMMISSION-ENGINE-CONTRACT.md) describe commission actions and single-source reprocessing. Adjustment maker/checker applies to adjustments. Agent suspension changes earning eligibility and must never implement an operational pause.
- The canonical catalog grants commission.read, commission.rate.read and commission.rate.manage. Only SUPER_ADMIN has the last permission in the template, scoped to the selected market. The existing POST /api/v1/admin/commission/reprocess also uses it for one source with a market check. A grant to pause or release all transaction earnings in a scope cannot be inferred from that endpoint. No admin, merchant or member batch-control consumer, shared client method or existing A3 approval flow was found. Independent Astra review confirmed the gap.
- Bryan's instruction permits work on A3, explicitly forbids extending authority by assumption and requires reporting missing decisions. Confirm a dedicated, market-limited operator permission and whether a second authorized operator must approve release after reconciliation. Confirm the smallest scope (individual transaction commission family within a market, both families together, or finer). Do not treat any of these options as a signed rule. No implicit global control, manual exception or grant via the rate catalog.

## Evidence collected independently of that decision

A fresh isolated PostgreSQL 17 fixture used the six-month synthetic identities, successor rates, store 1 and buyer 51. Merchant requests used the Nest HTTP server in process, synthetic account sessions, preview and confirm routes. Each confirmation was repeated with the same key. No external network load. Two independent Node worker processes used separate pools and the same test database. A normal child shutdown followed by a new process replaced one worker. Only the test COM counter, simulated application clock and fixture due times were advanced for the A2 boundary.

| Observation | Evidence |
| --- | --- |
| Checkout | 12 unique MYR 100 receipts from 24 confirmation calls. 30.00 MCP debited once across the 12 sales. |
| Pre-recovery | First two worker cycles claimed 11 and 13 events per process in total. All 24 deferred once with no partial earnings. Replacing one process before the due time resulted in zero claims. |
| Existing manual route | Missing authentication 401, read-only operator 403, no selected market 409, other selected market 403. No earnings before authorized handling. Two concurrent authorized requests for one source returned 200. These checks apply only to reprocess. |
| Simulated next UTC day | The two workers and manual requests raced. 23 automatic and 1 admin recovery, 24 completed events, 24 distinct earning keys and references. Expected and actual MYR 0.72. |
| Corrections | Six refund and six reversal requests used merchant HTTP routes. The correction owner executed each key twice. 12 refund offsets and 12 reversal offsets totaled MYR -0.72. Every offset matched its execution and original by beneficiary, market, source, generation, version, snapshot, basis and amount. 48 distinct references and business keys, net MYR 0.00. MCP and wallet changes both zero. |
| Audit | 24 deferrals and 24 unique recoveries. All recorded market, event, timestamp and reason, with actor ID for the manual recovery. The four reprocess denials yielded no dedicated denial record in audit_logs or security_events in this fixture. No claim of batch denial audit coverage. |
| Regression | Fresh database, 31/31 B integration cases passed, including lock waits, stale leases, interrupted last claim and correction ordering. A2's known full database typecheck diagnostics in p5-s1-schema.test.ts:45 and untracked p6-s1-schema.test.ts:58 were not rechecked or modified. |

The new [read-only QA query](../../../tests/simulation/commission-dispatch-review.sql) uses a repeatable-read snapshot on disposable simulation databases only. Run with psql variable `market=MY`. A separate 12-sale deferred fixture returned 12 pending per family and zero earnings. The corrected fixture returned 12 completed per family, 12 earnings and 12 offsets per family with no exceptions. A synthetic market with no sales returned no rows. The report starts from dispatch events. Missing events, concurrent work after the snapshot and authorization must be checked separately. Zero exceptions is not an authorization to resume.

## Remaining acceptance

Once authority is resolved, check the real administrative entry point and denial audit. A durable request must close new admission before draining. Claimed work that has not started must return without spending an attempt. In-flight work must finish or roll back before a paused acknowledgement. Enforce the same scope during worker claims, actual posting, manual replay and A2 recovery, including after process replacement. Keep checkout enqueue, unrelated work, refunds, reversals, activation and adjustments independent. Reconcile actual processing results and ledger against the remaining dispatches before release. Exercise duplicate commands and approval races. Check selected-market isolation at both the service and UI. No coordinated pause, restart under pause, independent-scope throughput under pause, release approval or physical multi-host scenario was tested. No product, permission, configuration, formula or historical ledger changes were made.

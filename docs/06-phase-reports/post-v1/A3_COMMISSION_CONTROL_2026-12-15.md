# A3 — market-specific transaction commission holds and dual release

December 15, 2026 • D-088 • shared branch `codex/sellable-delivery` • baseline [authorization review](A3_COMMISSION_PAUSE_REVIEW_2026-12-15.md) at `b86cd112` • implementation `42a84e3e33587b7eae1aaca817023090a7924a05`. Isolated engineering evidence only. The approval resolves the earlier pending decision for this test scope.

## Authority and user path

- Admin desktop, online, `/admin/:marketId/config/commissions` → Commission issuance. Two independently controlled scopes per market, MEMBER_CONSUMPTION and MERCHANT_RECRUITMENT. Status, counts, updated time, reason and paused reconciliation are visible to authorized operators. The current authenticated client reads GET `/api/v1/admin/commission-ops/markets/:marketId/dispatch` and sends POST to the same path plus `/:family` with an Idempotency-Key, action, revision, reason and, for review or release, the evidence digest.
- In addition to page access, the API requires a live admin session with matching selected market and context version, active administrator, account, market and SUPER_ADMIN assignment and the dedicated individual market access bit. The command transaction rechecks and locks authority. Migration 0048 sets this bit false by default for both existing and new rows. No real grants, implicit rate-manager authority, grant UI or emergency override. Only synthetic accounts were granted access in QA.
- PAUSE records requester and scope. Only that requester can REVIEW the paused scope. RESUME requires a different qualified administrator and a current reviewed digest. Reused command keys replay their bound successful response only for matching inputs. Audit logs retain command identity, scope, timestamp, actor, reason, result, revisions and review evidence where applicable. Guard and command denials use trusted identity when available and a reason code. No raw authentication data is copied.
- Member and merchant apps receive no new authority, fields or control client. Merchant preview, confirmation and correction requests use the existing endpoints. The agent sees normal posted earnings and offsets. No changes to economics, eligibility, checkout, correction rules, activation rewards or stored financial history.

## Safety boundary

The worker advances one committed phase per poll from REQUESTED to DRAINING to PAUSED. All participating worker and manual issuance paths use PostgreSQL scope checks and transaction-scoped shared locks at the issuance boundary. Work already admitted may commit. The drain tries an exclusive fence without waiting. It returns only proven unstarted leases to pending without charging an attempt, preserves their due dates and requires zero processing leases before declaring PAUSED. Previously existing leases default to unproven. Interrupted attempts follow A2 stale handling, including the last allowed claim. Without a polling worker, a request stays visible and cannot falsely complete.

Review reads one statement snapshot per scope covering transactions, dispatches, processing results, ledger earnings and correction links. New evidence can invalidate an earlier review. Approval recomputes and compares that snapshot without locking checkout. Unexplained missing jobs, wrong aggregate outcomes and unmatched offsets block release. Legitimate pending or exhausted work remains visible and keeps A2 rules. This process neither repairs history nor confers approval for single-source reprocessing.

## Isolated verification

Run the built API with a fresh migrated localhost PostgreSQL database named `ipoint_sixmonth_qa_a3_run<N>`, local-only test endpoints and synthetic configuration. Use `pnpm --dir apps/api exec tsx ../../tests/simulation/commission-dispatch-control.mjs`. The harness generates test secrets in memory and loads the synthetic six-month fixture. This is a focused A3 scenario, not a six-month load replay.

- Two independent concurrent Node worker processes with separate pools on one machine against one disposable PostgreSQL 17 instance. One orderly replacement and one replacement after forced interruption of a test child, four worker process IDs in all. UTC counter, worker clocks, due and stale timestamps accelerated only in QA. No physical cross-host or network partition test.
- With ZX already paused, MY continued. A MY member pause intercepted five claimed sales. One admitted owner finished, four unstarted leases returned with zero attempts, and the other worker could not mark PAUSED until safe. Restart, new checkout and both auto/manual processing produced zero additional held earnings. Merchant recruitment continued. At simulated COM exhaustion both families deferred. Across UTC midnight the member job posted while the held merchant job stayed pending until dual release.
- A killed sixth attempt remained DRAINING until lease recovery, then FAILED 6/6 without a seventh automatic attempt. Two concurrent authorized manual submissions after release produced one earning followed by one matching refund offset. Replayed confirmations, manual work against automatic work, approval replays and twice-executed correction requests all retained their original financial effect.
- HTTP checks included anonymous 401, ungranted super administrator 403, granted finance operator 403, mismatched market context 409, manual issuance on hold 409, self-approval denial, premature approval denial and stale review invalidation after another checkout. The final simulation database recorded 13 control denials (4 pause, 3 review, 5 resume, 1 reprocess) and two successful command replays.
- A separate local Chromium check used the real admin page, API and synthetic pre-authenticated sessions. Desktop requester saw requested, draining, paused and reviewed, with no self-approval button. A second browser context approved release. A grantless administrator received 403 with no actions. At 390 CSS pixels sensitive writes were disabled. This did not exercise credential entry, MFA or a physical phone.

| Normal MY sample | Observed | Difference |
| --- | --- | --- |
| 9 × RM100, 18 family jobs | 9 completed per family after recovery | 0 missing or duplicate |
| Member G2 and recruitment | 8 × RM0.03 + 9 × RM0.03 = RM0.51 | RM0.00 |
| 8 refunds and 1 reversal | 16 × −RM0.03 and 1 × −RM0.03 | RM0.00 |
| Final transaction commissions | 34 unique references and 34 unique business keys, 17 originals and 17 linked offsets | RM0.00 |
| MCP and member wallet | Each returned to its opening aggregate balance | RM0.00 each |

One sale was reversed before its member earning, correctly leaving no member original or offset for that sale. Separate activation replay during the hold produced only RM88 + RM38 once, excluded from transaction totals. After this baseline, two additional synthetic sales deliberately omitted a dispatch and supplied an inconsistent processing result. Exception counts rose from one to two and release stayed blocked. A read-only projection of an offset with the wrong source also produced one exception. These diagnostics are excluded from the nine-sale totals.

## Checks and limits

- 49 immutable migration checksums, no schema drift, 24 database integration and 17 schema tests passed. API build and typecheck, OpenAPI runtime validation, scoped lint, 185 commission/report tests, 31 recovery and 10 correction integration tests passed. Client build and 101 tests, admin typecheck and 30 focused tests passed.
- Database package typecheck retains existing TS2345 failures at `tests/p5-s1-schema.test.ts:45` and local untracked `tests/p6-s1-schema.test.ts:58` (enum passed to table helper). Neither file was changed. The independent read-only Astra review identified interrupted claim budget and reconciliation gaps. The final review found the corrections addressed.
- All participating processes must understand 0048 and the fence. Earlier worker binaries do not honor this control. A missing requester or second qualified operator prevents normal release. Legacy gaps fail closed. Full market snapshot cost and repeated review invalidation during sustained traffic remain unmeasured. No throughput, cross-host, deployment or production readiness claim. A4 was not started.

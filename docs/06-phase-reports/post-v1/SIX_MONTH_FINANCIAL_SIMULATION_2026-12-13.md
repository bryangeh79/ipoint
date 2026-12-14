# Six-month transaction and reward audit

Bryan requested a system scan and randomized six-month consumption simulation. Application baseline: `be7d684f`. All writes used disposable local PostgreSQL 17 and Redis. The fixture contains 1,500 members, 298 active agents, one 46-level tree and 150 merchant branches across six standard packages. A long initial referral chain guarantees deep coverage. Remaining parent links, active-agent selection, merchant recruiters and daily purchases are deterministic synthetic choices. Sixteen stores have no recruiter. The fixture represents pre-enrolled accounts and funded merchant MCP accounts.

The purchase generator uses seed 20261213 and runs from August 1, 2026 through January 31, 2027 inclusive in Asia/Kuala_Lumpur, with 24–40 purchases per day. All six package-specific daily rates use Bryan's confirmed schedule; each purchase locks a cap equal to its original amount. Three synthetic commission successors take effect November 1 and double the MY baseline multipliers. These are test records only. Checkout calls the normal preview and confirmation owners; the normal commission outbox worker processes confirmations. An independent PostgreSQL calculation reconstructs each expected beneficiary, rounded posting, daily credit and closing balance from the generated inputs.

## Two-process repeat and UTC limits, December 14, 2026

Bryan requested verification only against `c583d570`. Two Node processes on **one host** each loaded their own application services and PostgreSQL pool. Ten distinct PostgreSQL sessions per pool were verified before dispatch. The coordinator sent concurrent service calls over IPC. Both processes shared a disposable PostgreSQL 17 database. Separate copies isolated the two refund cases and the capacity probes. The synthetic 184-day snapshot supplied the existing purchases, reward plans and wallet movements. The commission ledger and dispatch queue were rebuilt in isolation. No product, migration, rate, production setting, historical ledger or deployment change.

| Test | Observed result |
| --- | --- |
| Two processes, ten dispatch loops each | 5,872 + 5,800 events in 36.25 seconds locally. All 11,672 completed on attempt one. Zero collisions, retries or deadlocks in the normal replay. |
| Independent comparison by sale, beneficiary and earning type | 7,347 unique public numbers and 7,347 distinct economic keys. No missing, extra, duplicate, amount or residual errors. G1 MYR 290.21, G2 MYR 151.53, recruitment MYR 612.80. Total MYR 1,054.54, difference MYR 0.00. |
| Existing snapshot checked with `tests/simulation/six-month-check.sql` | 5,836 sales, MYR 738,625.83. Deductions 95,201.65 MCP. Zero snapshot, journal, plan, balance or movement errors across 540,455 credits and 552,099 wallet movements. |
| Same-source calls and simulated lost acknowledgements | 40 calls returned the original two processing IDs. Both expired leases completed on attempt two. Ledger IDs, public numbers, processing IDs and amounts stayed unchanged. |
| One refund and next settlement | 20 concurrent executions with one key produced one refund, 22.87 MCP restored, 8.36859 points reversed and three matching opposite lines totalling MYR -0.45. Remaining commission MYR 1,054.09. Of 20 simultaneous February 1 jobs, one posted and all shared one job ID. An extra repeat added zero. All 5,835 expected credits matched wallet entries, beneficiaries, rates and versions for 291.78465375 points. Zero credits to the refunded plan and zero wallet mismatches. |
| Separate batch of 20 refunds and repeat of every key | Exactly 20 executions, 20 distinct MCP returns totalling 270.45 and 20 distinct wallet reversals totalling 160.41322125 points. All 60 opposite lines matched originals, netting the affected commissions to MYR 0.00. Reversed MYR 5.36, remaining MYR 1,049.18, 7,407 distinct public numbers. |

### Capacity and recovery evidence

The COM counter is shared across markets by schema. Tests used one synthetic market, mocked application UTC timestamps and real database transactions. The first test allocated 00001–00003 through earnings and checked 99,995 subsequent allocator calls in sequence through 99998. These calls exercised numbering only. They did not create 99,995 earnings. The clock moved from 23:59:59.999 UTC to 00:00:00 UTC, corresponding to 08:00 in Malaysia.

- At 99998 a two-line member dispatch rolled back both lines and its processing rows. The counter stayed at 99998. A single recruitment line then received 99999. The next direct call raised P0001 with `COMMISSION_REFERENCE_EXHAUSTED`. ADJ independently issued 00001. No wrapping or partial credit occurred.
- Crossing midnight did not bypass the pending job's database backoff. After one real minute its second attempt posted both entries. Another dispatch exhausted five attempts with accelerated fixture due times. Twenty concurrent admin controller reprocess calls returned one processing ID and produced just one earning. The missing-market call was denied. All seven original earnings matched the baseline, including amounts, beneficiaries, bases and versions.
- Refund execution at full capacity returned 409. The request survived with no execution, MCP, wallet, plan or commission changes. Two concurrent retries with the same request and execution key on the new day produced one execution, three linked reversals, 22.87 MCP restored and 8.36859 points reversed. The six new COM numbers ran from 00001 to 00006.
- In a separate fixture day seeded at 99998, each process claimed ten recruitment jobs. One obtained 99999 and 19 were deferred. One of those reached the five-attempt limit. An initial test-only scheduling update was rejected because its timestamp preceded creation. It changed no rows. The coordinator resumed on the same fixture with fresh processes and valid due times. On the next UTC day the workers recovered 10 + 8 jobs and left the due FAILED job untouched. Reprocessing that source twice concurrently produced one earning. All 20 lines matched the baseline, MYR 3.02 total, MYR 0.00 difference.

Across both capacity probes, 31 intentional exhaustion errors appeared in PostgreSQL, zero duplicate-key errors and zero deadlocks. The 30 ledger entries had 30 unique public references and 30 unique business keys. Two successfully reprocessed sources still had FAILED dispatches. Neither stored the explicit exhaustion code in `last_error`. Successful worker retries cleared the field. Operators need the source and ledger outcome to reconcile failed tasks. A public number alone does not prevent duplicate earnings.

The coordinator invoked real services and controller methods directly, without HTTP authentication or browser flows. This run did not test multiple physical hosts, failover, clock skew, full-day transaction throughput or multiple live markets. The single-host timings are local observations. Recommended follow-up is to monitor remaining COM capacity against expected demand including reversals, retain structured failure causes and make recovery status visible after reconciliation. No alerts, capacity increase or automatic requeue were implemented.

## Commission reference remediation on December 14, 2026

Bryan authorized the identifier fix and higher-concurrency verification after the 15 failed first attempts recorded below. Application baseline `696316a9`. All tests used local disposable PostgreSQL 17 databases, synthetic iPoint data and the actual backend services. No production access, historical rewrite, external payment, rule change or deployment.

### Number allocation and financial controls

Migration `0045_commission_reference_counters.sql` reads the largest existing matching number per prefix and UTC creation day across the ledger and adjustment requests. It leaves existing rows untouched. Each new INSERT allocates in the same transaction using a counter row shared by all markets for that prefix and day. Rollback also rolls back the allocation. P5-S0 EXT-017 uses `COM-YYYYMMDD-NNNNN` for consumption, recruitment, upgrade, compensation and approved adjustments. ADJ-021 uses `ADJ-YYYYMMDD-NNNNN` for adjustment requests. Approval and rejection now use Drizzle's supported row lock after the real adjustment probe reproduced a failure of the old mock-only method.

The public reference is distinct from the canonical economic key. Existing transaction locks, dispatch leases, processing keys, entry keys, original-entry linkage and uniqueness constraints continue to enforce single posting. Member Team and Wallet display the reference as a string. Neither the merchant client nor the admin client parses the old suffix. No API field, actor, ledger amount, currency, rate, reward formula or posting date rule changed.

Apply 0045 before enabling the new writers. The previous application can run with the additive migration present. Leave the counters intact on rollback. A later import of numbered history must coordinate high-water marks. Each prefix has 99,999 numbers per UTC day across all markets. The last number and the next rejected allocation were tested, including rollback, next-day reset and imported references. Exhaustion aborts the transaction. A dispatch that exhausts its bounded retries requires investigation and redelivery. The shared row serializes allocation until commit. The test does not measure full-day capacity or multi-host production throughput.

### Financial verification

| Run | Dispatches | First-pass reference conflicts | Retried events | Unique public refs / business keys | Gross commission | Difference |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Previous same-day replay | 11,672 | 15 | 15 | 7,347 / 7,347 | MYR 1,054.54 | MYR 0.00 after retries |
| New single worker | 11,672 | 0 | 0 | 7,347 / 7,347 | MYR 1,054.54 | MYR 0.00 |
| New 20 concurrent workers | 11,672 | 0 | 0 | 7,347 / 7,347 | MYR 1,054.54 | MYR 0.00 |

One Node process ran 20 independent worker instances with a shared 20-connection pool. All claimed work. The parallel dispatch loop took 39.11 seconds locally. Both fresh ledger runs reconciled 5,836 previously confirmed purchases over 184 dates, 1,500 members, 298 agents and 150 merchants. Each had zero missing or duplicate earnings, calculation mismatches, invalid reference formats or residual errors. The independent economic comparison used source, beneficiary and earning type. Gross purchases totalled MYR 738,625.83, merchant deductions 95,201.65 MCP. Reconciliation covered 540,455 prior credits, 552,099 wallet movements and 1,482 buyer balances. All 184 completed dates were replayed on the parallel copy and added zero new credits. This reused the synthetic closing snapshot, without regenerating six months of purchases or daily credits.

- **Same source and recovery.** Twenty concurrent callers each replayed both commission owners for the same sale. All 40 calls returned the same two processing identities. Two simulated stale dispatch leases recovered on attempt two. Original ledger IDs, reference strings, processing IDs and amounts stayed identical.
- **One refund and daily job.** Twenty concurrent calls with one execution key returned the same result. Three opposite lines reversed MYR 0.45, leaving MYR 1,054.09. The original three plus their compensation netted to zero. The correction restored 22.87 MCP and reversed 8.36859 points. Twenty simultaneous February 1 job calls shared one job ID. One posted 5,835 credits, the others and an extra repeat posted none. The refunded plan received zero and wallet differences were zero.
- **Different refunds.** A separate copy processed 20 different refunds concurrently and replayed all execution keys. Exactly 20 executions created 60 linked compensation lines, leaving 7,407 unique ledger references. The reversed MYR 5.36 matched the original amounts, beneficiaries, rates and snapshots. Net remaining commission was MYR 1,049.18. Wallet and MCP deltas matched. The refund calls used the application's normal connection pool.
- **Additional coverage.** A separate probe covered registration, upgrade, source-time eligibility and switched-rate refunds. Twenty simultaneous adjustment requests had unique ADJ numbers, same-maker approval was denied, a separate request was rejected and 20 approvals posted once. All 42 ledger lines in that probe had distinct COM numbers. This was a service-level test, not an HTTP login or browser run.

API and database builds, 46 migration checksums, drift verification, 17 schema unit tests, 23 database integration tests, 151 commission tests, 22 dispatch tests, 10 compensation integration tests, 24 member Team/Wallet tests and 101 API-client tests passed. The existing database package typecheck still fails on TS2345 in `p5-s1-schema.test.ts` and the untracked `p6-s1-schema.test.ts` (enum passed as a table). Neither file was edited.

### Reference replay procedure

Use only a new isolated loopback database. Restore the synthetic month-end archive as `ipoint_sixmonth_qa_fixed_refs` omitting TABLE DATA for commission_ledger, commission_processing, commission_processing_result, commission_status_event, transaction_commission_dispatch, member_referrals and referral_relationship. Apply migrations, seed the dated primary referral edges from six-month-fixture.sql and enqueue one PENDING event of each type per transaction. Clone to the same name plus `_parallel` before either run. Build the API. Run six-month-run.mjs in `sales` mode on the base (the complete qa.sales mapping skips checkout), and `reference-stress` on the parallel copy. Run six-month-check.sql with error-stop on both. Run `repeat-settlement` on the parallel copy. Make two independent copies of the completed parallel database, adding `_retry_refund` and `_batch` to its name. Use `reference-retry` and `reference-refunds` respectively. Use the ordinary empty fixture for `probe`. Keep all original archives and histories read-only.

## Commission remediation on December 14, 2026

Bryan authorized the four calculation fixes after the original audit. This applies to unprocessed source events on the corrected software. It introduces no new commercial version, backfill, migration, payout or deployment. The original findings below describe the pre-fix baseline. The isolated QA successor on November 1 is synthetic.

| Source | Recognition and calculation | Scope and replay |
| --- | --- | --- |
| Member purchase | Confirmed transaction service fee in MYR × the G1 or G2 version effective at confirmation. Seed multipliers are 0.01 and 0.005. | Resolve the registered parent and grandparent independently. Inactive G1 does not displace G2. The original referral table remains a fallback when no primary edge existed at that instant. Void suppresses fallback. Conflicting edges fail dispatch. |
| Merchant recruitment | Same recognized fee × the applicable G0 version, initially 0.005. | Check permanent branch or eligible registration attribution and recruiter activation at confirmation. No substitution for an inactive recruiter. |
| Agent upgrade | Fixed G1/G2 amounts at original activation, initially MYR 88/38. The activation fee is separately versioned at application. | Shared source-time referral and eligibility checks. Completed processing is returned on replay, including after suspension. Purchase refunds do not claw back independent upgrade entries. |

The backend resolves the latest effective start by market, type and generation before testing its exclusive end. An expired successor cannot revive its predecessor. System seed rows (nil creator) store multipliers. D-054 admin rows with a mandatory reason store percentage points, so an input of 2 means 2%. Non-system legacy rows without a reason remain visible with the original value and an unverified unit. Affected calculations fail for investigation rather than guessing a unit. No historical rows are edited. Check such versions and unresolved status histories before release. Application of an existing version still uses the original event time, even if the worker is delayed.

Each percentage line uses exact decimal arithmetic, HALF_UP at 10 calculation places, then HALF_UP at two posting places. The residual equals the 10-place amount less the posted amount. Zero amounts have a processing result only. The snapshot includes the raw rate, unit, applied factor, service fee, activation and lifecycle information. Refund compensation negates the original posting and retains its snapshot.

### Isolated replay evidence

The same seed, dates, market, packages and 5,836 preview/confirmation pairs used registration edges alone, dated before August 1. This removes the prior fixture's artificial duplicate relationship. All 11,672 dispatches completed. Gross purchases were MYR 738,625.83. Expected and actual merchant debits both equal 95,201.65 MCP. Checkout, preview, journal and closing MCP errors were all zero.

| Period | G1 lines / MYR | G2 lines / MYR | Recruitment lines / MYR | Expected / posted MYR | Missing / mismatched |
| --- | ---: | ---: | ---: | ---: | ---: |
| Aug–Oct, seed versions | 584 / 100.31 | 602 / 51.89 | 2,503 / 207.29 | 359.49 / 359.49 | 0 / 0 |
| Nov–Jan, QA double rates | 566 / 189.90 | 595 / 99.64 | 2,497 / 405.51 | 695.05 / 695.05 | 0 / 0 |
| All | 1,150 / 290.21 | 1,197 / 151.53 | 5,000 / 612.80 | 1,054.54 / 1,054.54 | 0 / 0 |

The original synthetic shortfall of MYR 347.47, 98 missing lines, 3,547 differences and 7,201 erroneous residuals all fell to zero. There were 7,347 earnings, 294 rounded-zero results, 645 missing-beneficiary skips and 9,222 ineligible results. For the new fixture, name the database with the prefix `ipoint_sixmonth_qa_fixed` to enable the strict SQL assertions. The commission-only run executes the check script through the commission assertion and rolls back the read transaction before the daily-job section.

| App | Entry, role and source | Observed checks |
| --- | --- | --- |
| Member | Team and Wallet read the authenticated beneficiary's commission summary and ledger. | Normal OTP registration and signed QR at a MYR 100 tier C checkout under QA rates produced G1/G2/recruiter MYR 0.20/0.10/0.10. A suspended G1 was skipped independently. After the admin G2 switch, the beneficiary saw MYR 0.20, another member received 403 and the response omitted the rate snapshot. |
| Merchant | Authorized checkout preview, confirmation and receipt use the transaction service. | The same purchase previewed and deducted 10.00 MCP. Commission details were absent. Switching A to F retained the old preview's 2.50 MCP and 0.0125 daily points. A fresh sale used 25 MCP and 0.05 daily. Both caps were 100. |
| Admin | Market-scoped commission config read and authorized audited create, selected-market ledger search. | The owner accepted 2% for G2, effective at MY midnight. The two adjacent transactions posted MYR 0.10 and 0.20 even though both dispatched after midnight. The admin and beneficiary amounts agreed. Wrong-market lookup failed. The additive rate_unit field distinguishes display percentage from stored value and flags unknown units. |

The probe also exercised rate expiry, edge timing below a millisecond, conflict, void, revocation at the cutoff, reactivation, fixed upgrade and replay, and an exact three-line refund of the new G2 sale after a version change. On a separate restored pre-fix month-end copy the new build replayed 184 completed jobs with zero new credits. Refund and retry reversed 8.36859 points, restored 22.87 MCP, and offset three historical commissions with their original snapshots. The following day credited 5,835 other plans, zero to the refunded plan, with zero wallet differences. The 540,455 historical credits were reused, not regenerated for this commission-only change.

API build and admin typecheck passed. Targeted API suites passed 198 rate/owner/activation, 22 dispatch, 10 compensation, 42 preview, 36 correction and 37 transaction read/hardening tests. Client tests passed 101. Member, merchant and admin web suites passed 340, 28 and 338 respectively. A parallel admin run initially missed a redemption queue item. The full suite passed with three workers. Verification used actual service calls, isolated database comparisons and web component tests. No new browser acceptance or production exercise is claimed.

### Separate same-day dispatch stress run

A fresh logical copy of the same 5,836 confirmed transactions excluded all commission postings, processing, results, status events and dispatch data. The final build drained 11,672 new dispatches against those unchanged source snapshots in a single simulated processing day. Both rate periods, beneficiary and version comparisons, 7,347 postings and the MYR 1,054.54 total matched the first run. Duplicate economic entries and residual errors were zero.

PostgreSQL rejected 15 first attempts on `uq_ledger_public_ref` (14 recruitment, one consumption). Each owner generates a five-hex-digit random suffix per processing date and category. Of the 11,672 jobs, 11,657 completed on the first attempt. All 15 remaining jobs completed on the second attempt after the normal retry delay, including a final worker invocation when the last ten became eligible. This is a separate identifier-space risk under concentrated dispatch. The existing uniqueness constraint and retry preserved the ledger. Review the reference format across earning, adjustment and compensation consumers before changing it. This run changes no reference format.

## Reproduced findings before remediation

1. **Registration and commission attribution diverge.** In a separate database the auth owner completed registration with a valid direct agent referral code and non-delivered test OTP. The new member obtained a display QR through the QR owner and purchased MYR 100 at a 10% store. The member had one matching `member_referrals` row and zero matching `referral_relationship` rows. Both the direct and indirect referrers were eligible active agents. Only the merchant recruitment earning posted. The large arithmetic fixture explicitly populated both relationship representations to exercise the downstream earnings engine as well. The registration probe is necessary to catch this integration defect.
2. **Commission eligibility changes while a sale awaits dispatch.** On a control chain with both relationship rows populated, a G1 agent suspended after confirmation lost the earning. A second sale confirmed during the suspension produced a positive G1 earning after reactivation. G2 still posted in both cases. Both transitions used the activation owner. The code reads current ACTIVE status along with event-time fields.
3. **Configured percentage and charged percentage can diverge.** Member consumption and merchant recruitment save a rate version but pass fixed multipliers into the financial calculation. The six-month fixture includes both baseline and changed versions.
4. **Audit residuals differ from posted arithmetic.** The string conversion in the two percentage commission owners can scale a fractional residual by ten. For example, a MYR 0.0125 gross earning rounded to MYR 0.01 should record a MYR 0.0025 residual. The owners return MYR 0.025. This is an audit difference, separate from any discrepancy in the posted earnings.
5. **Checkout and daily wallet settlement contend.** During overlapping wall-clock execution, confirmation of synthetic sale 619 hit SQLSTATE 55P03 in the member wallet account insertion after its 3-second lock timeout. The database had 619 previews, 618 confirmed sales and 618 mapped sales. The harness resumed the outstanding sale with a fresh preview. Later ledger reconciliation checks for duplicate effects. Wall-clock concurrency overlapped different simulated business dates. This observation measures contention, not a production failure rate.

## Reproduction

Use a new loopback database named `ipoint_sixmonth_qa*`, a dedicated local Redis and the repository CI toolchain. Build the API, migrate the fresh database, then execute `tests/simulation/six-month-fixture.sql` with psql error-stop enabled. Supply these local URLs via DATABASE_URL and REDIS_URL. From apps/api run `pnpm exec tsx ../../tests/simulation/six-month-run.mjs sales`, then the same command with `settle`. Run `six-month-check.sql` with psql after both owners complete. For the registration and delayed-eligibility probes use another fresh fixture ending in `_probe` and run the `probe` mode. The harness generates only ephemeral test keys. The SQL checks create session-local views and roll back.

Run `repeat-settlement` after all 184 business dates complete. It requires every repeated job to process zero plans. Run `refund` on a copy of the reconciled database whose name ends in `_refund`. Run `cap` on a separate newly seeded database ending in `_cap` with no purchases.

## Storage interruption and independent replay

The first database encountered an I/O error during settlement after exhausting host disk space. November 3 was the last date verified at the time. After the authorized restart, Docker's bootstrap could not identify a filesystem on its data device. Its automatic format attempt reported an error. Docker Desktop was stopped on December 13. For independent verification a second local PostgreSQL 17.12 cluster, with data checksums enabled, was initialized in the ignored project QA directory. It used all repository migrations, the same seed and the same backend transaction, commission and daily job services. Checkout completed all 5,836 sales again. Both commission periods reproduced their original monetary totals and mismatch counts. These are two executions of one dataset.

On a separate database, three RM100 purchases exercised the three standard daily rates without accelerating the rate or shortening the cap. Rates of 0.05%, 0.025% and 0.0125% reached exactly 100 iPoint on days 2,000, 4,000 and 8,000 respectively. For each rate the following date and repeated runs at the checkpoints produced no further credit for the capped purchase. A merchant package reassignment probe also confirmed that an A preview made before the F assignment retained its 2.50 MCP debit and 0.0125 daily reward. A new RM100 F checkout after the assignment debited 25 MCP with a 0.05 daily reward. Both caps were 100.

### Recovery checkpoint, December 14

Docker Desktop was running again on December 14. The original PostgreSQL QA container was stopped. Its volume was attached read-only, archived outside the Docker disk and unpacked to an isolated memory-backed volume. All 16,957 file hashes matched. PostgreSQL WAL recovery on the copy reached November 4. The original synthetic cluster had disabled fsync, synchronous commit and full-page writes. A full logical export failed on an unreadable MultiXact reference in reward_plans. PostgreSQL amcheck also reported B-tree inconsistencies on accruals and wallet entries. These findings apply to that QA cluster.

The recovery database was built from a logical export excluding the damaged plan data. The confirmed transaction snapshots, original plan IDs, reward sources and actual accruals determined the replacement plan rows, accumulated earnings and next settlement dates. The original plan rows could not be verified byte for byte. The new database passed PostgreSQL amcheck with heap/index coverage and parent checks. The source volume stayed read-only throughout this procedure.

At the recovered checkpoint, 96 days, 149,591 accruals, 158,499 wallet movements and 5,836 purchases reconciled. Available and pending balances were 7,312.36975 and 139.74822625 iPoint. Pending includes every preloaded purchase awaiting its first settlement. The recovered and independent databases matched on SHA-256 digests of normalized checkout, commission, accrual plus wallet credit, pending movement and daily job records. The comparison used fixture sale sequence, business dates and financial fields so generated database IDs could differ. Repeating all 96 completed dates posted nothing.

### Recovered month-end and refund verification, December 14

The backend processed the remaining 88 dates from November 5 through January 31. All five business-level digests matched the independent replay at month-end. PostgreSQL amcheck passed again. Every day's processed count matched the count of prior purchases, and every next settlement date was February 1. Repeating all 184 days produced zero additional postings. Full-row digests for the 5,836 plans, 540,455 accruals, 552,099 wallet movements and 1,482 wallet accounts were identical before and after that repeat.

On a separate month-end clone, the refund and same-key repeats passed for sale 10. The MCP refund credit linked to the original debit, the source was released, and the compensation reduced available points by exactly 8.36859. February 1 credited 291.78465375 iPoint across 5,835 other plans. Repeating February 1 processed zero plans. The resulting 557,963 wallet entries included the compensation. All 1,482 buyer balances matched independent purchase-level expectations, with 27,037.24789625 available, zero pending and 8.36859 reversed.

The recovered pre-refund logical export was restored to a separate empty PostgreSQL 17 database. Its amcheck, accrual count, accrual sum and wallet totals passed. The original 16,957 source files were hashed again and all matched the initial manifest. The original volume stays offline with its physical defects. Verification covers the iPoint QA database only. The local source archive and verified export were kept outside Git.

### Commission variance by earning type

The synthetic doubling effective November 1 produced the following differences. Missing rows include earnings that would have reached the posting threshold at the configured higher rate. Values are MYR, and the test measures synthetic ledger entries only.

| Earning | Expected | Posted | Shortfall | Missing rows | All differing rows |
|---|---:|---:|---:|---:|---:|
| Direct member referral | 189.90 | 94.93 | 94.97 | 9 | 559 |
| Second generation | 99.64 | 49.93 | 49.71 | 16 | 573 |
| Merchant recruitment | 405.51 | 202.72 | 202.79 | 73 | 2,415 |
| Total | 695.05 | 347.58 | 347.47 | 98 | 3,547 |

## Verification status

### Final six-month wallet and refund results

| Independent test, Malaysian business dates | Expected | Observed | Difference |
|---|---:|---:|---:|
| Completed August 1, 2026 through January 31, 2027 | 184 days | 184 days, 0 failed plan postings | 0 |
| Daily accruals and matching AVAILABLE wallet credits | 540,455 | 540,455 distinct plan/date pairs and 540,455 distinct wallet references | 0 |
| Available balance at January 31 | 26,753.8318325 iPoint | 26,753.8318325 iPoint | 0 |
| Pending balance from the final day's 28 purchases | 1.4585875 iPoint | 1.4585875 iPoint | 0 |
| Pending and pending-release wallet entries | 11,644 | 5,836 pending and 5,808 releases | 0 |
| Additional plans processed by repeating all 184 completed jobs | 0 | 0 | 0 |

All 552,099 wallet movements reconciled to their before/after balances. There were zero mismatched closing wallets among 1,482 buyers, zero mismatched plan balances/statuses among 5,836 purchases, and zero mismatched daily rule versions or applied rates. The cap exercise also matched all 14,000 daily entries across its three purchases to their respective wallet credits.

After reconciliation, a full copy of the independent database was used for a refund on February 1. Synthetic purchase 10 was MYR 91.46. Submitting the request left balances unchanged. Executing it restored 22.87 MCP (98,966.41 to 98,989.28) and removed 8.36859 already-released iPoint (33.165375 to 24.796785). The member's pending balance stayed at zero. G1, G2 and recruiter earnings of MYR 0.23, 0.11 and 0.11 received matching negative entries against the three distinct original postings, preserving their beneficiaries, currency, market, rate version, snapshot and basis. Six entries netted to MYR 0.00. Repeating both commands returned the original responses, posting IDs and balances. February 1 settlement then credited the 5,835 other plans and issued zero credits to the refunded plan. The 36-test correction acceptance suite passed separately, including its concurrent refund and execution cases.

All 5,836 sales (1,482 buyers and all 150 stores) and all 11,672 commission dispatches completed. Gross sales were MYR 738,625.83. Expected and actual fee debits were both 95,201.65 MCP. Checkout, preview snapshot, MCP journal and merchant closing balance comparisons each had zero mismatches. Under the original rates 3,689 eligible postings totalled MYR 359.49 as expected. After the synthetic November switch, 3,658 postings totalling MYR 695.05 were expected and 3,560 totalling MYR 347.58 posted. There were 3,547 beneficiary and earning-type differences, including 98 missing postings; the shortfall was MYR 347.47. Of 7,249 total earnings, 7,201 had an incorrect residual field.

The member, merchant and admin browser journeys covered all eight scenarios across runs. Seven passed in the combined run. The cross-market/denial/replay scenario reached the shared login rate limit (429) in that run and passed alone with normal limits in a fresh database. The registration browser test required an exact label match on the password input to distinguish it from the show-password control. Separate fresh-database admin reconciliation and risk-control suites passed 19/19 and 20/20.

Member, merchant and admin web suites passed 340, 28 and 337 tests. Node scope had 1,467 passes, 52 skips and two stale migration-inventory expectations (0040/41 files versus current 0044/45 files). Migration checksum verification passed for all 45. Workspace typecheck stopped on the tracked P5 and untracked P6 schema test files. The API build passed. Transaction preview and correction integration passed 42 and 36 tests. The commission integration suite passed 20/20 on a fresh database; when run after other transaction suites in one database it passed 19/20, with a missing expected first dispatch result. The worker claims a database-wide bounded batch. A separate marketplace browser run timed out waiting for a store card image. The additional multi-cashier browser run encountered a full host disk during build. Those two browser scenarios remained unverified in this financial follow-up.

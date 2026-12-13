# Six-month transaction and reward audit

Bryan requested a system scan and randomized six-month consumption simulation. Application baseline: `be7d684f`. All writes used disposable local PostgreSQL 17 and Redis. The fixture contains 1,500 members, 298 active agents, one 46-level tree and 150 merchant branches across six standard packages. A long initial referral chain guarantees deep coverage. Remaining parent links, active-agent selection, merchant recruiters and daily purchases are deterministic synthetic choices. Sixteen stores have no recruiter. The fixture represents pre-enrolled accounts and funded merchant MCP accounts.

The purchase generator uses seed 20261213 and runs from August 1, 2026 through January 31, 2027 inclusive in Asia/Kuala_Lumpur, with 24–40 purchases per day. All six package-specific daily rates use Bryan's confirmed schedule; each purchase locks a cap equal to its original amount. Three synthetic commission successors take effect November 1 and double the MY baseline multipliers. These are test records only. Checkout calls the normal preview and confirmation owners; the normal commission outbox worker processes confirmations. An independent PostgreSQL calculation reconstructs each expected beneficiary, rounded posting, daily credit and closing balance from the generated inputs.

## Reproduced findings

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

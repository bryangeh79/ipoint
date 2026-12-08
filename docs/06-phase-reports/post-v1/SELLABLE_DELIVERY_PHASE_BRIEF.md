# Post-V1 sellable delivery phase brief

**Status:** Scope approved by Bryan on 2026-12-07 for sequential delivery of UI-1, UI-2 and UI-3 on codex/sellable-delivery. Bryan accepted revision `1a6651c6` on 2026-12-08 under D-085. Post-V1 software delivery scores **20/20 (100%)**. V1 remains closed under D-083. This brief concerns the three UI gaps in the [V1 closure record](../p8-s10/IPOINT_V1_CLOSURE_RECORD.md). The [delivery report, section 3.1](../p8-s10/PHASE_8_FINAL_DELIVERY_REPORT.md) defines the score.

| Delivery order | V1 baseline points | Acceptance in the existing product | Cumulative sellable target after acceptance |
| --- | ---: | --- | ---: |
| UI-1. Admin reconciliation | 0.50/1 | With an authorized market selected, finance staff can create and execute a reconciliation run, inspect evidence and manage the resulting exception queue. Test permitted cancellation, acknowledgement, notes, resolution and closure against server rules. | 96.25% |
| UI-2. Admin risk review | 0.50/1 | A reviewer can inspect detection runs, events and their review tasks, assign a task, record a decision, add a note and resolve it. Verify the correct market, permission and current task version on each action. | 98.75% |
| UI-3. Merchant transaction corrections | 0.75/1 | From a confirmed receipt an owner or merchant admin can request a full reversal or refund with a reason and revisit its server-reported status. A cashier cannot submit. Exercise duplicate submission, ineligible transactions and cross-merchant access in tests. | 100.00% |

Targets assume all other domain scores and the existing zero deliverability discount hold. Opening a branch or delivering a read-only prototype earns no full-domain credit.

## Implementation contract

- Follow the admin route manifest, current-market selection, permission gates and shared UI components. Bind actions to the existing Nest controllers for admin reconciliation, admin risk controls and merchant transaction corrections. Separate permissions for viewing, running and managing remain server-enforced. Switching market must invalidate data and pending actions from the old market.
- Preserve monetary strings and the existing reason, idempotency, version and error contracts. Submitting a correction displays its returned status. Merchant requests are distinct from staff authorization and execution, and from merchant MCP balance refunds. All exercise of these flows is limited to disposable test data.
- Keep the phase to these surfaces and their client integration and regression tests. Other Phase 12 items, changes to accounting or role policy, external payments, production configuration, deployment and main integration require separate decisions.

## Evidence for acceptance

1. Deliver each slice through its ordinary application navigation, with loading, empty, permission-denied, validation and retry states. Check the relevant desktop and mobile layouts.
2. For each domain, run a browser journey against the real API and isolated PostgreSQL, plus targeted component/API checks. Record the commit, scenario and result. Verify cross-market restrictions and the absence of duplicate writes after a retry. For merchant requests verify the request-only financial invariant before a separate authorized execution.
3. Review all three slices, run the repository's CI-equivalent checks, rerun the existing first-sale smoke and record any baseline exclusions or failures. Recompute the 20-domain score on the reviewed candidate. Record acceptance using the existing governance process.

The shop-floor device test, real OTP delivery and production launch gate retain their own evidence and authorization.

## Backend baseline checked 2026-12-07

On checkout `4fb0687b`, isolated PostgreSQL 17 suites passed for reconciliation (25/25), risk (32/32) and transaction correction (35/35). These 92 checks cover existing backend behavior. Browser acceptance was outstanding at that baseline.

**Correction and pending commissions.** During the correction suite the worker rejected dispatches because the transaction had already left CONFIRMED. A read-only snapshot after the suite showed 36 dispatch events still PENDING with a recorded error against transactions in REVERSAL_REQUESTED, REFUND_REQUESTED, REVERSED or REFUNDED states. This is a test-database observation at suite exit; ultimate retry outcomes were not measured. Before accepting UI-3, reproduce the ordering with one transaction, trace pending and previously posted commissions through request, rejection and execution wherever supported, and check the outcome against the approved financial contract. Escalate any missing policy to the domain owner. This brief grants no change to commission eligibility or settlement behavior.

## Candidate evidence, 2026-12-08 (D-084)

| Scope | Commit | Isolated acceptance evidence |
| --- | --- | --- |
| Reconciliation | ac59b97a | Selected-market navigation, create, cancel, execute, evidence, acknowledge, note, resolve and close. |
| Risk review | 3ab393b6 | Inspect detection run and events, claim, note, record decision and resolve. Narrow viewport suppresses privileged writes. |
| Merchant corrections | e9810360 | Full refund and reversal requests on mobile, revisit each status, cashier denied the form. |
| Commission ordering | 3e92fc9c | 20/20 commission integration cases. Both request types, original posted or absent, duplicate execution, concurrent workers, and a request winning the lock after claim. |
| Browser integration | 2c4153cc | Playwright ran all three journeys against Nest and PostgreSQL 17. The first sale, both admin workspaces and merchant corrections passed. |

Migration 0040 adds a nullable dispatch completion reason. It selectively requeues legacy confirmation-guard failures. Four previously exhausted dispatches in the disposable upgrade database reached COMPLETED with SKIPPED_NO_ORIGINAL_COMMISSION. The worker and both earnings owners serialize with corrections on the source transaction. Genuine uncompensated originals remain visible as errors. No rejection command exists in the correction owner.

The candidate accounts for the remaining 1.25 of 20 points under the existing rubric. D-085 records the accepted post-V1 score of 20/20. Real-device first-sale and production authorization remain outstanding.

Local verification on the candidate also passed the correction owner suite (35), database integration (22), tracked database unit tests in CI scope (64), admin web (319 in CI scope), merchant web (24), member web (313), and the Node unit scope (1,460 passed, 52 skipped). Workspace build and runtime OpenAPI validation passed with disposable test settings. Lint reported one existing warning. An untracked legacy P6 schema suite points to a missing noncanonical migration and failed when included in a workspace-wide database run. It is outside the tracked candidate and was preserved.

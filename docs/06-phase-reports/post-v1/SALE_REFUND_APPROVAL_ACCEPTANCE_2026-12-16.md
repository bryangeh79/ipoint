# Merchant receipt refund approval

## Decision and scope

Bryan authorized a merchant Owner or Admin to request a full sale refund from the original iPoint receipt. One existing Finance Approver in the same market decides that request. The merchant requester and the approver must be different accounts. A Finance Operator can look up the result using the existing exact receipt search. There is no finance maker step.

The working base is `codex/sellable-delivery` at `79b459afc25ee958722b79e2b84fb3d86acd9501` with the pre-existing, uncommitted financial receipt search. The approval adds migration 0050, a selected-market pending queue (oldest 50), and a decision action bound to the request, decision, market and MFA session. Only the existing Finance Approver role receives the new permission. Customer Support and redemption-order refunds retain their existing access and flows.

Approval executes the existing full-refund compensation and writes the human decision in one database transaction. A matching retry returns the recorded result. Declining records the refund request as rejected and returns the sale to confirmed so that the purchase remains eligible for settlement. The original financial snapshots and entries are preserved.

## Isolated checks

The human workflows were simulated with local Chromium, the real merchant and Admin applications, Nest API, and fresh PostgreSQL. An authenticator was enrolled for each synthetic employee. Requests used the normal login, market selection and MFA screens. The test configuration retains its normal MFA rate limits. A first run exhausted the verification window during retry. The final run allowed for the full window after enrolling the test employees.

1. Merchant mobile UI — sign in as Owner, open Transactions, open the original receipt, select Transaction requests, choose refund, enter the reason and submit. Repeat for the second receipt. Check both requests against their original sales before approval.
2. Approver UI — sign in and select the merchant's market. Open Sale refund approvals, review the receipt, enter the reason, choose the decision and complete target-specific MFA. For the approval, drop the first browser reply after the server has responded, then submit the same decision with fresh MFA.
3. Finance Operator UI — sign in, select the same market and use Audit viewer → Original iPoint transaction number → Find exact transaction. Compare the displayed receipt and refund status with the independent accounting checks.

Targeted service regression covered Owner and Admin applications, rollback, MCP and wallet reversals, idempotent and concurrent execution, and exact compensation of original G1, G2 and merchant-recruitment commissions. Those three commission cases used the existing test scenarios in an isolated copy with their RBAC override removed and Redis pointed to the dedicated local service. The storage and role-catalog tests also verified the new grant.

## Observed results

These are new synthetic receipts in a fresh database. Neither receipt is the historical E case. Each purchase was MYR 100, with an original debit of 10 MCP. The two sales shared one synthetic merchant and one member. The balances below are their totals.

| Checkpoint                            | Receipt 1 | Receipt 2                  | Merchant MCP | Member pending iPoint | Member available iPoint |
| ------------------------------------- | --------- | -------------------------- | -----------: | --------------------: | ----------------------: |
| Before applying                       | Confirmed | Confirmed                  |          480 |                  0.10 |                       0 |
| After both applications               | Pending   | Pending                    |          480 |                  0.10 |                       0 |
| First approval, reply dropped         | Refunded  | Pending                    |          490 |                  0.05 |                       0 |
| Approval retried with fresh MFA       | Refunded  | Pending                    |          490 |                  0.05 |                       0 |
| After the second request was declined | Refunded  | Confirmed, refund declined |          490 |                  0.05 |                       0 |

Receipt 1 had one correction execution, one merchant MCP return, one member wallet compensation and one human approval both before and after the retry. Receipt 2 had one human rejection and zero executions, returns or wallet compensations. The Finance Operator had no approval link. Exact search in the Operator's Audit viewer displayed receipt 1 as “Refund completed” and receipt 2 as “Refund declined”. Both exact matches were independently read from the browser. The browser scenario had no original commission earnings; the three nonzero commission reversals were checked separately at service level.

An additional check initially requested the next business day's settlement before the market had reached midnight. It posted zero entries. A separate synthetic pair repeated the normal approval and rejection, then ran the actual settlement service against the isolated database at simulated 00:01 on 17 December in Asia/Kuala_Lumpur. Only that worker used a simulated clock. Authentication and browser actions used real time. The worker processed one plan with zero failures. The declined sale earned one 0.05 iPoint credit; the refunded sale earned none.

## Compatibility

An independent upgrade check applied the previous 50 migrations and seeded the six existing roles using the database package from `79b459af`. Applying migration 0050 added exactly one grant to the 238 existing role-permission pairs. Applying the migration runner again left all 239 pairs unchanged. All 51 migration checksums verified.

The targeted automated checks passed 23 database schema and permission-catalog tests, 8 Admin UI and route tests, and 12 real-database API and service tests. The Admin and merchant isolation builds used application version `1.0.0-beta.1`. At the time of these checks, no code had been committed, pushed or deployed.

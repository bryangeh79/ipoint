# D2 — Support sale summary from a confirmation audit entry

December 15, 2026. Bryan approved the iPoint transaction number as the receipt identifier and authorized a bounded read of credited points, recovered points and sales refund status from an existing confirmation audit entry. Implementation started on `5c898746` on the shared `codex/sellable-delivery` checkout. This decision resolves the earlier [authorization hold](D2_TRANSACTION_LOOKUP_AUTHORIZATION_2026-12-15.md).

## Entry point and evidence

- In Admin, select an authorized market, open Audit viewer and expand a successful `TRANSACTION_CONFIRMED` entry. Sale summary shows the iPoint transaction number, original MCP debit, credited iPoint, recovered previously credited iPoint and the sales refund state. The existing `audit.read` role and current-market gates remain in place.
- The Audit Viewer now uses the existing authenticated Admin client. A real browser sign-in exposed that the former independent client sent the list request without the Admin access token.
- `GET /admin/audit-ops/markets/:marketId/entries/:entryId/transaction` accepts the market and audit entry identifiers. The server derives the sale from the canonical confirmation reference and checks its market, entity and iPoint transaction number. The response carries five allowlisted values with `private, no-store` caching. Merchant receipt numbers, personal identifiers, wallet balances and ledger rows are outside the response.
- The original debit requires the matching MCP account and debit evidence. Actual points require the transaction reward plan, daily accruals and corresponding wallet postings. A zero-credit settlement requires a completed plan checkpoint. Refund state comes from the sale and its correction request or execution. A completed correction can cancel the pending reservation and separately recover credited points. The recovered amount includes only the latter, with the posting validated against the correction. Legacy or contradictory evidence can yield an unavailable field.
- Member and Merchant Web have no calls to the added Admin contract. Role, grant, ledger, fee, settlement and refund execution rules stay with their existing owners.

## Verification

The focused Nest HTTP run used synthetic data in a disposable PostgreSQL 17 database and the seeded Support role. Three cases passed. They covered checkout before settlement with no refund, actual daily posting and a refund request followed by execution, a refund that only canceled pending points, a confirmation audit entry without its canonical transaction reference, and zero-credit settlement. The role read the existing confirmation entry and received a private, non-cacheable summary. The suite does not exercise a changed authorization policy.

Admin API and Admin Web typechecks and builds passed, and runtime OpenAPI reported 321 paths. Shared client tests passed 102. The focused Admin audit and redemption component run passed 20 tests, including four mocked Admin scenarios. The final full Admin run passed 347 of 348; an unchanged redemption queue assertion checked for data before the asynchronous read completed, then passed in the focused rerun. The separate three-app integration simulation, external payment execution and production release remain pending.

Compiled Admin `1.0.0-beta.1` (build `admin-57d7f9e57f00`) passed four Chromium journeys against the local Nest API and the disposable database. A synthetic Support user signed in with password and MFA and selected an authorized market through the ordinary UI. Opening the confirmation record displayed pending with no refund, credited and recovered amounts of `0.0600000000` after a refund, unavailable values for missing confirmation evidence, and a posted zero. Each HTTP summary returned only the five expected keys. The raw-evidence control was absent. Screenshots are local under `output/playwright/admin-d2`. All assertions and captures completed before the local harness was stopped during teardown.

## Finance exact receipt lookup — December 16, 2026

The local change on baseline `79b459af` adds an explicit full-number lookup to the Finance Operator's Audit viewer. The server requires the active Finance Operator assignment to grant `audit.read`, verifies the current market and resolves exactly one successful confirmation through the canonical receipt reference. The existing per-entry reader produces the same five summary fields. The ordinary masked audit list and confirmation drill-down keep their existing policies. No schema or role catalog change is required. Only Admin consumes the new API client method.

A synthetic Finance Operator completed password login, MFA and market selection in Chromium against the compiled Admin build `admin-ceae97efb261`, Nest API and an isolated PostgreSQL 17 copy of the refund acceptance data (fixture migration 0044). The market contained two sales and the masked audit list returned nine entries. The operator used the new input for each search.

| Input               | Browser result                                                            |
| ------------------- | ------------------------------------------------------------------------- |
| 29                  | One summary for 29, Refund completed                                      |
| 30, then 30 again   | One summary for 30, No refund. The second submission made a fresh request |
| 3 and 290           | No unique matching confirmation in this market, refund status unconfirmed |
| 987654321           | Same not-found and unconfirmed result                                     |
| 9223372036854775808 | Invalid input. The previous summary cleared                               |

The two successful receipt numbers matched the values rendered in the browser. Each successful response contained exactly the five existing summary fields. The fixture's original transaction states, refund request, execution and MCP return agreed before and after the exercise. No refund was initiated. Focused checks passed for 16 API cases, 16 Admin cases and six shared-client audit cases, plus the API build, Admin typecheck and build, and runtime OpenAPI validation. Support visibility was checked with a component fixture. The real browser journey used Finance Operator. Production and the full multi-app suite were outside this run.

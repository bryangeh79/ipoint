# Merchant storefront and manual MCP bank top-up

Bryan authorized an integrated merchant, admin and member delivery. Merchant storefront content covers logos, cover images, display-only products and timed in-store promotions. This publication path does not buy placements or charge advertising MCP. Payment Gateway is a disabled wallet action for later integration.

## Review and publication

The merchant saves a draft, submits it for review and sees the outcome. An authorized content operator reviews it in the selected market. Approval replaces the published version atomically. Rejected or pending revisions leave the last published version visible. Publishing a logo updates merchant discovery and detail. Approved products and promotions appear on the merchant detail page. A visible member detail page refreshes at 15-second intervals and on focus. Member media reads require authentication and the current market. Expiration, unpublishing and non-public or inactive branches suppress the new media. Existing profile and gallery media can still be read, and the retired write paths require storefront review for changes.

## Finance and release configuration

Manual top-up is available only when a market has an active, approved receiving-account record in `mcp_bank_topup_destinations` with an approved currency and conversion ratio. No live bank details or defaults are seeded. Finance must validate receiving-account details and market rules outside the merchant interface. Create a new destination version and disable the old one when changing details or the rate. Instructions shown to merchants are read from the active version. Applications keep the destination, amount, currency and MCP conversion used on submission.

Merchant owners attach a private receipt. A finance operator checks bank records against the amount and reference. A different finance approver authorizes the credit using request-specific MFA. A database transaction writes the decision, one RECHARGE ledger entry and the audit event. Matching bank references and receipt fingerprints cannot be verified twice in a market. Funds awaiting review do not affect the balance. The first credited top-up requires at least 100 MCP. Smaller subsequent top-ups remain available after a recharge has been credited. The new permissions backfill approved system roles on upgrade while the retired recharge permission remains denied.

Finance can request corrected evidence or reject a request. Both outcomes leave the balance unchanged. The merchant can submit a new request with corrected evidence while the original decision stays in history.

The existing MCP report groups the new credit under RECHARGE and reconciliation includes its total and available deltas. No member wallet data or merchant transaction pricing is written by the top-up.

Both media paths use bounded PostgreSQL binary storage in this release. Private receipts are retrieved only through the audited Finance API and are downloaded as attachments. Unconfigured markets fail closed. Production bank enablement, retention and storage capacity still require operational acceptance. No real funds, bank details or gateway credentials are used in isolation.

## Isolated verification

Playwright covered merchant and member sessions at 390 × 844 and desktop admin review. The approved logo rendered in discovery and detail, and the cover, product and promotion rendered on the detail page. Anonymous and pre-publication media requests were denied. The legacy direct logo update was blocked.

The synthetic 125.00 MYR transfer at 1 MCP per MYR added exactly 125 MCP in one ledger entry after separate MFA approval. A mismatched amount and duplicate evidence were rejected. Same-key replay returned the original request without another credit. An earlier run confirmed the verifier could not self-approve, before the shared loopback hit the unchanged MFA rate limit. Run the new browser case with `E2E_ISOLATED_COMMERCE=1` and `pnpm test:e2e tests/e2e/p8-s8-uat.spec.ts --grep "merchant commerce" --workers=1` on a fresh E2E API using a local isolated database named `ipoint_p8s8_commerce_<suffix>`. The case consumes the full per-address MFA challenge allowance, so the default shared run leaves it to this dedicated job. The isolated fixture starts with a ledger-backed opening balance for reconciliation. Desktop and mobile checkout and the separate industry-onboarding browser test passed.

The final Playwright run passed all three targeted cases, including the wallet balance and equality of both MCP balance columns with their ledger sums. The industry-onboarding check passed in a separate run. Database migration checksums, schema drift, permission drift, database build and five application and client type checks passed. Merchant (28), member (329) and admin (336) web tests passed. The admin agent-list accessibility case failed during the three-app parallel run and passed both alone and in a complete admin rerun. Physical iPhone PWA, offline upload, real banking and production deployment are outside this verification. The existing persistent desktop preview uses a separate backend and was left available as-is.

The database package's full type check still reports TS2345 in the existing P5-S1 and local P6-S1 schema tests. Both enumerate all schema exports as tables and pass the pre-existing reconciliation enum to `getTableConfig`. The production database build passed.

## Desktop preview refresh

The existing desktop merchant entry was serving a fixed build from before this change. The merchant and member preview entries now serve builds from `1af11035` backed by the updated isolated API. The existing synthetic store and database were retained after migration and drift checks. Verified from a separate standalone merchant PWA window that the test store can sign in, the new wallet and storefront endpoints return success, the manual top-up and disabled gateway controls render, and the Store content screen offers Save draft. The standalone window was left open on Store content.

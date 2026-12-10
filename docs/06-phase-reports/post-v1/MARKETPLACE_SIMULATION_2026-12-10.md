# Member and merchant marketplace simulation

## Fix verification

Bryan approved a scoped fix to transaction reconciliation and member product presentation. The admin transaction-ledger check uses the stored service fee, compares it with the frozen preview, and reads the signed debit from the MCP journal. It verifies the entry's store, direction, amounts and unique transaction relationship. Missing or invalid evidence stays visible. Reward source comparison still uses the purchase total. Reconciliation does not edit transaction, fee, MCP or reward records.

Member merchant detail adds the current market's server-provided currency code. The member storefront formats the decimal reference price with that code and uses the existing image aspect-ratio container so the image, product text and following section can stack at phone widths. The previous response without the code keeps its numeric price. Merchant and admin do not consume the changed detail response.

The rerun recreated the same 30 member aliases, 12 store designs, three fee tiers and 60 purchase scenarios in a fresh isolated database. The normal transaction-ledger run matched all 120 items with zero exceptions and zero difference. The MCP and iPoint runs matched all 24 and 60 items respectively, with zero difference. Gross sales were MYR 2352.00, MCP debits were 235.28 and pending rewards were 1.176000 iPoint.

After that baseline, the test posted one deliberate 0.05 MCP duplicate debit against QA-01-1 in the disposable database. The second transaction-ledger run matched 119 items and produced exactly one exception. Expected debit was 1.00 MCP, recorded debit was 1.05 MCP and the difference was +0.05 MCP. The separate PostgreSQL integration checks also detected a debit of 0.95 against 1.00 MCP and a missing debit of 1.25 MCP. Its frozen-table snapshot includes the posted service fees.

The browser assertion confirmed that the product price is below the rendered image and above Merchant packages at 390 × 844. The screenshot shows “Reference price MYR 19.95”. The marketplace browser case, 34 reconciliation/discovery tests, 53 targeted member detail/security tests, five package type checks, the API build and runtime OpenAPI validation passed. Astra reviewed the financial query and the cross-market preview handling. No production or shared previews were altered.

Updated screenshots and the sanitized evidence are in `output/playwright/marketplace-2026-12-10-fixed`. The focused images are `member-product-phone.png`, `admin-transaction-reconciliation.png` and `admin-real-mcp-difference.png`.

## Original findings

1. **Transaction ledger reconciliation falsely flags 60 of 60 MCP debits.** The admin transaction-ledger run completed with 60 matches, 60 mismatches and 60 exceptions. The reward source entries matched. Every mismatch was a `transaction_mcp_debit` with a combined difference of `-2116.7200000000`. In `AdminReconciliationOpsService.detectTransactionLedger`, the MCP comparison uses the full purchase amount as its expected debit. A MYR 19.95 purchase at 5% correctly debits 1.00 MCP and is reported as a difference of −18.95. The 12 actual merchant balances and the 60 member wallet entries reconciled. Follow-up should compare with the original posted service fee and keep missing, wrong-amount and duplicate debits detectable.
2. **The member storefront product image disrupts the section layout on a 390 × 844 viewport.** In Kopi Bunga, the title and description overlap with the next Merchant packages card and the reference price spills below it. The product image uses the gallery image's 100% height styling directly within the product article, without the aspect-ratio wrapper used by the gallery. The saved member detail screenshot shows the overlap. Verify the product image's own layout box and scroll the complete card at phone width when fixing it.
3. **Member storefront prices omit the currency.** The same detail page reads “Reference price 19.95”. In the MY fixture the price is MYR 19.95. Display the current market currency from the price's context and preserve decimal precision.

## Scope and evidence

Product candidate `0d11c05c` used a fresh local test PostgreSQL database and its own Redis slot, Chromium at 390 × 844 for merchant and member and a desktop viewport for admin. It used 30 distinct synthetic accounts and 12 synthetic stores, four stores for each merchant service fee. Store category selections were supplied as public-discovery fixtures. The merchant storefront uploads and submissions used the real API. An authorized operator published 12 individually drawn avatars and 12 product images in the actual admin interface. The member list showed all 12 logos, the Coffee and tea filter narrowed to Kopi Bunga and the detail showed Pandan latte. All 24 published images matched the uploaded bytes. A pre-publication image read and cross-store private storefront read were denied.

Every member bought twice. Twelve returned to the same store and eighteen bought from different stores. Each store had five confirmed purchases using MYR 19.95, 10.10, 37.46, 5.04 and 123.45. Twelve checkouts used the merchant phone UI with a QR decoded from the member phone UI, manual token entry, keypad, quote and receipt. The remaining 48 used the same real transaction APIs. All 12 merchant UI histories showed the five matching receipts. The suite exercised a double click, duplicate concurrent API confirmation for each merchant and an unrelated merchant's denied confirmation. Counts remained one confirmed transaction, one MCP debit and one pending reward entry per original sale.

The expectation rounds each MYR fee half-up to cents before summing. The fixture's 0.05% daily iPoint rule is independent of merchant fees. All 60 initial rewards were pending and their plans were scheduled. The test compared amount, fee, MCP and points per sale and all 30 projected wallet balances against independently calculated integer values. Three member wallets were also checked in the phone UI.

| Merchant fee | Stores | Sales | Purchase MYR | Service fee MYR and MCP debited | Pending iPoint |
| --- | ---: | ---: | ---: | ---: | ---: |
| 5% | 4 | 20 | 784.00 | 39.20 | 0.392000 |
| 10% | 4 | 20 | 784.00 | 78.44 | 0.392000 |
| 15% | 4 | 20 | 784.00 | 117.64 | 0.392000 |
| Total | 12 | 60 | 2352.00 | 235.28 | 1.176000 |

Admin MCP reconcile matched all 24 total/available balance comparisons. Admin iPoint reconcile matched all 60 entries. Both had zero differences. The separate transaction-ledger control failed exactly as described above. Member and merchant web suites passed 329 and 28 tests. A separate fresh browser run passed desktop checkout, phone checkout, industry registration and review, and the existing cross-market, role-denial and replay scenario. Astra independently checked the financial rules and identified the erroneous reconciliation comparison before the browser confirmation.

## Reproduction and boundaries

Set `E2E_DATABASE_URL` to a fresh loopback database named `ipoint_p8s8_marketplace_<suffix>` and use a dedicated `E2E_REDIS_URL`. Run `pnpm test:e2e --config playwright.marketplace.config.ts --workers=1`. The dedicated E2E config increases the local runner's registration and login rate limits, since all synthetic clients share one address. It does not change production rate limits. The test reconciles all normal sales before posting one deliberate extra debit in the disposable test database and creating a second reconciliation run.

Local artifacts live in `output/playwright/marketplace-2026-12-10`. The member list and detail, merchant quotations and receipt, member wallet and admin reconciliation are saved as PNGs. `marketplace-evidence.json` contains 60 sanitized sale rows and the three admin totals. The shared desktop preview and production were separate. No physical iPhone camera or scanner, cross-day settlement, real transfer, or sustained load run was performed. Product behavior was inspected only.

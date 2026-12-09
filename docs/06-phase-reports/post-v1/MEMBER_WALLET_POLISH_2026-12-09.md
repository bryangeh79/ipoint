# Member wallet design alignment

Bryan approved refining the Member Wallet against the V1.0 design board. This follows the [reference recheck](MEMBER_UIUX_REFERENCE_RECHECK_2026-12-09.md) on `codex/sellable-delivery`.

## Delivered

- The green iPoint card shows the selected market's point balance, pending balance and reversed balance from `GET /wallets`, matched by `marketId` to `GET /members/me/market`. Its record action opens the point ledger and its redemption action opens the existing market catalog. Viewing another enabled market keeps its records visible and directs redemption to the existing market switcher before checkout.
- The gold commission card uses market and currency groups from `GET /commission/summary`. It labels these figures as posted commission instead of spendable balance. The current member contract has no pending or spendable commission amount, so the UI shows that pending is unavailable. An empty summary is distinct from a failed read. The existing points-only redemption route is separate from the commission card.
- The history panel uses `GET /wallets/:id/entries` for iPoint and `GET /commission/ledger?market=...` for commission, with offset paging and independent retries. Switching the active ledger or market discards stale responses. It displays exact point strings and server-formatted commission strings without combining markets or currencies. The shared client type now includes the existing redemption debit and refund ledger enums.
- The existing controller and server-side financial behavior were reused. No backend, database, commission processing, or redemption authorization changed. The Member Team screen continues to use its existing commission queries. No Merchant or Admin web consumers use the changed member-only wallet enum.

## Verification

- Member Web passed 323 tests, including separate ledger actions, market scoping, stale-response protection and partial API failure. Shared API Client passed 101 tests. Member typecheck, build, targeted source lint and formatting checks passed. The existing JavaScript chunk-size and KYC test warning remain.
- Real Chromium on the isolated preview verified the market and point wallet reads, the exact available and pending amounts, one iPoint ledger row, and a successful market-filtered commission ledger request returning zero rows for the test member. Nonempty, separately denominated commission display was checked with fixtures in the wallet tests. The browser verified the existing redemption catalog through its entry point. Verification stopped at catalog browsing.
- The point wallet and both commission read endpoints returned HTTP 401 without an authenticated session.
- Chromium checked the records and redemption actions and layout at 320, 390 and 1280 px. The headed browser was left on the 390 px wallet overview. Physical phone review and the full commerce acceptance journey are separate checks.

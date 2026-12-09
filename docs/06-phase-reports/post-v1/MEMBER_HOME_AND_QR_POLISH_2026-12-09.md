# Member Home and QR design alignment

Bryan approved reconnecting the member stylesheet and refining Home and Show My QR against the Member UI/UX V1.0 board. The work follows the [reference recheck](MEMBER_UIUX_REFERENCE_RECHECK_2026-12-09.md) on `codex/sellable-delivery`.

## Implementation

- The member entry imports `member-web.css`, restoring page-specific layout. Home renders the balance and the primary Show My QR action ahead of promotions. The promotion area is omitted when there are no promotions or articles. Existing country, market, discovery and identity verification entries remain accessible.
- Home matches the authenticated member's `GET /wallets` records to `currentMarket.id` from `GET /members/me/market`. It displays available and pending exact-decimal amounts for that wallet, distinguishes an absent wallet from a request failure, and keeps the QR action available while balance data loads or fails. The wallet amount is not converted to floating point or assigned a currency absent from the contract.
- Show My QR uses a dark scan area and a white QR frame. It displays a countdown derived from `expires_at`, removes the expired code, and preserves the existing offline and recovery behavior. QR generation and refresh reuse the established `GET/POST /members/me/qr` surface and retry idempotency key. The UI does not display an internal member ID or offer to save a short-lived code.
- The contract cross-check covered the wallet, market and QR backend response shapes and the existing API client and consumers. The wallet summary is a Member Web consumer. Merchant and Admin keep their own existing routes and do not consume the new Home UI. No shared contract, persistence or transaction policy changed.

## Verification

- Member Web suite: 317 tests passed. Focused Home and QR tests: 31 passed after the final test cleanup. Coverage includes cross-market non-fallback, empty promotions, wallet failure and retry, explicit zero, QR countdown and expiry, offline state, and idempotency on retry.
- Member Web typecheck and build passed. ESLint passed for the changed app source and updated browser selector. Repository defaults ignore the Member Web test files for ESLint. The pre-existing Vite chunk-size and KYC test `act` warnings still appeared.
- Real Chromium with an isolated member and test API: the market and wallet GETs returned HTTP 200, and the displayed balance matched the current market's returned balance. The QR POST returned HTTP 200, displayed the QR SVG and showed a decreasing countdown. The stylesheet's quick-card grid computed correctly. At 320, 390 and 1280 px, the primary surfaces fit without horizontal document overflow. The mobile bottom navigation retained five links and the drawer retained Rewards and Redemption.
- The headed browser was left on the 390 px Home preview. Physical-device scanning and the full merchant-to-admin release journey were not part of this UI review.

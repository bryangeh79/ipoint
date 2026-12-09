# Member Team and Profile design alignment

Bryan requested the next Member UI pass for My Team and Profile, following the [V1.0 design reference recheck](MEMBER_UIUX_REFERENCE_RECHECK_2026-12-09.md) on `codex/sellable-delivery`.

## Delivered

- My Team now leads with a green overview, agent status and four referral counts. The referral card uses the member's actual code and masked referrer from `GET /referral/tree?depth=2`. Members can copy the code on HTTPS or on a compatible LAN HTTP browser, or select it for manual copy. The agent, referral, commission summary and ledger reads have independent status and retry controls.
- The commission summary presents the API's posted amounts by market and currency. The server's cross-market grand total sums numeric amounts before currency grouping, so the UI uses the denominated groups. The existing paginated ledger remains available with reference, market, timestamp, status and amount.
- Profile shows the member's display name and a letter avatar, followed by collapsible personal information, identity verification, current market and settings. The existing edit screen remains one tap away. The Official Agent badge requires an ACTIVE result for the current market from `GET /agent/status?market=...`; a secondary read failure leaves the account navigation available. Current-member details use the existing self, profile and market contracts.
- Browser coverage uses the isolated test account. The change adds no dependencies, data model or API changes. Member names in referral downlines, a standalone invite/share screen, a public member ID and uploaded-portrait display were outside this pass. The current referral response provides counts and a masked referrer, and the current profile response has no public member ID or displayable avatar URL.

## Verification

- Member Web passed 327 tests in 24 files, including separate agent/referral failure, manual clipboard selection, per-currency amount display, disclosure, navigation and market-specific badge regression coverage. The existing Home market test was updated to wait for the actual two asynchronous reads and check the country and market in their respective rows. Member typecheck, production build, targeted source lint, formatting and diff checks passed.
- Chromium on the LAN preview matched all four referral counts and the visible referral code to the API, confirmed the test member's empty agent and commission states, then copied and pasted the exact code over HTTP without the modern Clipboard API. The authenticated Team and Profile read requests returned HTTP 200. The test member showed approved KYC in the MY market. The browser expanded the correct personal details and opened the existing edit, identity verification, market switch and settings routes without submitting changes.
- Both routes were checked at 320, 390 and 1280 px with no horizontal page overflow. The Chinese labels, copy confirmation and identity badge were verified through the existing language switch. The headed preview was left at 390 px on the Chinese Profile page.
- The physical phone review remains with Bryan. Existing KYC test `act` and bundle-size warnings remain. On a fresh direct load, the LAN HTTP preview requested session refresh before manual sign-in and received HTTP 400, then confirmed sign-in and in-app navigation worked.

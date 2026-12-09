# Member merchant discovery design alignment

Bryan approved refining the member merchant list and detail against the Member UI/UX V1.0 board. The work follows the [visual recheck](MEMBER_UIUX_REFERENCE_RECHECK_2026-12-09.md) on `codex/sellable-delivery`.

## Implementation

- Merchant list cards display a public thumbnail, category and current daily iPoint rate when each field is available. Media uses the merchant banner, first gallery image or logo in that order. Missing or broken media uses a storefront icon. Search, category, channel, pagination and keyboard activation are available. Superseded searches and detail requests are cancelled so late responses cannot replace the current results.
- Detail places the merchant photo, category and configured effective daily rate above the location card. The primary Google Maps action uses valid coordinates when present and a formatted public street address otherwise. Waze requires valid coordinates. A missing location omits the directions action.
- `GET /members/merchants`, its nearby variant and the merchant detail endpoint add nullable `thumbnailUrl` and `dailyRewardRate`. These are projections of data already used by merchant discovery and transaction preview. The rate selection uses the authenticated member's current market and the effective, non-archived rate ordering used by transaction preview. The percentage remains a string through display. Stored service fees remain distinct from the member reward rate. No reward formula, rule, permission, database schema or ledger behavior changed. Merchant and Admin web use their own endpoints and consume neither field.

## Verification

- 320 Member Web tests and 15 Discovery service tests passed. The new cases cover rate and fee separation, market scope, media fallback, encoded address-only directions and no directions for an incomplete address. Member typecheck, API and Member builds, targeted source lint, and Node 22 runtime OpenAPI validation passed. OpenAPI still reports 301 paths.
- The full API typecheck reported three pre-existing type errors in the unchanged admin reconciliation integration fixture at lines 388, 1225 and 1239. API production source compilation passed. The files involved are unchanged from the prior member preview commit.
- Real Chromium with the isolated member and updated Discovery controller received 200 for list and detail and displayed the same 0.05% configured test market rate. An unauthenticated list request returned 401. Search, clear, missing media and missing address were checked with the actual test database.
- The test database's visible merchant had no photo, category or street address. A temporary browser-only response fixture validated loaded thumbnail and hero media, visible category, and the encoded navigation destination. The fixture was removed after verification, and no merchant records were seeded or modified. List and detail layouts were checked at 320, 390 and 1280 px. The headed browser was left on the real 390 px merchant list. Provider routing from a physical phone and the full release journey were outside this scoped check.

## Member catalog follow-up

Bryan requested another review while the member preview was on the bottom-navigation Merchants page. The 390 px baseline showed repeated Category and Status dropdown labels. The catalog now uses a search surface with one-tap categories from the existing market API and a compact shopping-channel filter. Each card gives the configured daily iPoint rate a distinct treatment and shows the category, shopping channel and opening status independently where the API supplies them. Merchant detail uses a native link and returns to the active catalog filters. A pagination error preserves the loaded cards and retries the failed page.

The change is scoped to the member catalog, its styles, translations and tests. Member Web passed 328 tests across 24 files. Typecheck, production build, targeted source lint, formatting and diff checks passed. The existing KYC test and bundle-size warnings remain.

Authenticated Chromium on the LAN preview read one merchant and no categories from the real test market. The merchant displayed its configured 0.05% daily iPoint rate with the missing-photo fallback. The live requests verified search, empty results, channel query, clearing filters, keyboard opening of detail and restoration of the search after returning. A temporary browser-only fixture exercised thumbnails, a populated category strip, selected state and the distinction between the online/in-store channel and opening status at 320, 390 and 1280 px. The fixture was removed. The headed browser remains on the real Chinese catalog at 390 px. Bryan's physical phone review remains pending.

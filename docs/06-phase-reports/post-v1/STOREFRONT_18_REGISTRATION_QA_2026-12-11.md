# Storefront registration and photo QA

Product candidate `89b98305` was tested against a dedicated local PostgreSQL database and Redis slot. A single end-to-end browser scenario passed. The 18 synthetic merchants registered using the merchant web interface at 390 × 844, using the in-process development OTP flow. Each selected a distinct primary industry and a valid subcategory and submitted an application. The approved applications and defaults were checked directly against persisted state. No real merchant identities, OTPs, transactions or payments were used.

The MY test market used six merchants on each standard package B (5%), C (10%) and D (15%). The baseline catalogs have no 18% standard package. The first run reproduced a 409 when assigning a market-neutral seed version. The assignment command requires an active version owned by the selected market. The successful run created and activated MY-scoped versions for the same three rates through the normal admin package API, then assigned them through its regular merchant command. No pricing or application code changed.

Activation used synthetic KYC submissions and a synthetic opening MCP ledger credit. The approved application and KYC status transitions used the real admin APIs. Public visibility and the public directory category were configured in the fixture because they are separate from the declared application industry.

Each merchant uploaded and submitted one avatar and one cover in the actual merchant Ads UI. All 36 media reads returned 404 to the member before approval. All 36 were published through the authorized content API and then fetched by that member with bytes matching the upload. The member browser displayed 18 avatar thumbnails in discovery and verified both avatar and cover decoded for each of the 18 merchant detail pages. The merchant UI also showed a sample cover as Published. The final database had zero transactions.

## Evidence

Local files are under `output/playwright/storefront-18-2026-12-11`. Open `gallery.html` to see all 18 covers, click one for its actual mobile member screenshot, or use `gallery.png` for the single-image overview. The local browser verified all 18 gallery images decode. The linked evidence includes the member list, each merchant detail and a merchant-side published cover. Local rerun config is `.local/storefront-18/playwright.config.ts` and requires a fresh `ipoint_p8s8_storefront18_*` loopback database.

Photo source: built-in ImageGen. Three 3-column by 2-row, text-free, photorealistic contact sheets depict synthetic Malaysian storefronts with no people, signage or brands. They cover café, fresh grocery, apparel, beauty retail, salon and sports, then electronics, furniture, home repair, auto care, guesthouse and pets, then bookstore, flower supply, photography, education, jewellery and courier. Each tile supplied the shop's photo, with separate crops for avatar and cover. The original generated sheets are preserved locally at `.local/storefront-18/photography-{1,2,3}.png`.

## Member directory search follow-up

A Chromium desktop window with a 390 × 844 viewport signed in through the normal member login against the dedicated storefront fixture. Searching by each of the 18 full store names returned exactly one matching card and a decoded published avatar. The coffee-shop category returned Pandan Nook Café, and its detail displayed the decoded avatar and cover. The existing member preview uses separate test data. Search results and the example detail are in `member-search-cafe-result.png` and `member-search-cafe-detail.png` under the evidence directory.

## Member directions follow-up

The synthetic Pandan Nook Café owner saved KLCC Park as a public landmark test address through Merchant Profile. In the isolated member preview at 390 × 844, store search opened the detail with the persisted address. The address text is static. The Google Maps directions button opened a new browser tab with KLCC Park populated as the destination and displayed route options. The member screenshot is `member-address-directions.png`. Native phone handoff and turn-by-turn navigation were outside this browser check.

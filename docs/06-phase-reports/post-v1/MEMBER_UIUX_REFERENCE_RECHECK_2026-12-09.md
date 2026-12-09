# Member UI/UX reference recheck

The 2026-12-09 review compared Bryan's Member UI/UX Design V1.0 board with `codex/sellable-delivery` at `140d7fbe`. The five-destination mobile navigation and shared brand foundation align with the board. Page hierarchy and presentation still differ materially, especially on Home, QR, Wallet, and Profile.

## Findings

| Surface | V1.0 reference | Current member experience |
| --- | --- | --- |
| Brand and navigation | Green and white with gold accents, rounded components, and five main destinations | The shared tokens and five destinations align. The header and page interiors use a simpler visual treatment. Rewards and Redemption remain in the mobile drawer. |
| Registration | Illustrated welcome, policy, email, OTP, password and completion screens | A single registration form collects email, password, optional referral, country, and policy consent. There is a separate OTP route. The current screen sequence differs from the board. |
| Home | Member summary and balance, prominent Show My QR, campaign, nearby merchants, recent points activity | An empty market highlights card occupies most of the first viewport. Account country and market follow. My QR is a quick action. The wallet placeholder says the feature is coming soon even though the Wallet route rendered ledger data. |
| QR | Dark, scan-focused screen with member ID and visible countdown | The current white card displays generation and refresh instructions. This review observed the initial unavailable state with a generate button. Successful generation was recorded in the Phase 1 delivery record. The current component handles expiry and has no visible countdown or member ID beneath the code. |
| Merchant list | Image-led cards, category shortcuts, reward rates and status | The page shows search and category/status dropdowns with a text-first card. The list template does not render thumbnails or headline reward rates. |
| Merchant detail | Large hero, reward callout, gallery, store information and directions | The test merchant displayed its title, address placeholder and promotion. The component supports optional banner, gallery and directions. No merchant media or map links appeared for this test merchant, so the populated layout remains unverified. |
| Wallet | Distinct green iPoint and gold commission summaries with visible actions | The page shows market balances, pending and reversed amounts, ledger history and a Rewards link. There is no dual-wallet composition. The unknown currency prefix appears as a dash next to the balance. Commission summary and ledger were visible on Team. |
| Team and referral | Green team summary, named member list and a separate referral/share screen | Team shows referral code copying, referral counts, agent status and commission sections. The reviewed route set has no standalone referral center or matching share layout. |
| Redemption | Points summary, category tabs, reward images and visible redeem actions | The test catalog displayed a list item and reference value. The board's summary and category layout is absent. The page marks order history unavailable. |
| Notification center | Bell entry and a list of categorized member notifications | No corresponding bell or member notification center route was found in the current member shell and route table. |
| Profile | Avatar and member identity above a grouped account and settings menu | The page displays personal data, KYC, country and market in cards. The grouped menu in the reference is absent. |

## Confirmed styling issue

The browser showed labels touching their values and icons separated from text on Home and Profile. `apps/member-web/src/member-web.css` defines the quick-card and profile field layouts. The member app entry and route graph do not reference this stylesheet, and the existing build CSS does not contain its quick-card selector. Loading and checking the existing styles is the first corrective step. The missing homepage balance, wallet composition and profile navigation remain separate design work.

## Evidence and scope

- Chromium at 390 × 844, using the isolated preview API and test member. Login, registration form, Home, QR initial state, merchant list and detail, Wallet, Team, Profile, drawer and Redemption were reviewed. No horizontal document overflow was observed in the measured signed-in views.
- Source cross-check covered routes, navigation, the HTML and TypeScript entry points, design tokens, page-specific CSS, and conditional merchant and QR views. The review did not submit registration, request OTP, issue a new QR token, or place an order.
- This is a design comparison. It leaves physical-device acceptance and full release QA pending. The next scoped work is to load and verify the existing stylesheet, then compare Home and QR again before adjusting their layouts and account for data availability. Sample balances, statuses, brand names and percentages on the board are illustrative.

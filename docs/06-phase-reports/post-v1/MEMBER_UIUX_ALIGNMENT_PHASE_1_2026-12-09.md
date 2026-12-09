# Member UI/UX Alignment — Phase 1 Delivery Record

**Date:** 2026-12-09  
**Branch:** `codex/sellable-delivery`  
**Authority:** Bryan approved starting the first member UI/UX alignment phase after reviewing the 2026-12-08 reference board.  
**Scope:** Navigation reliability, mobile information architecture, member-facing copy rendering, canonical member API routes, and real-browser usability checks.

## Delivered

- Replaced reload-based member navigation with in-app navigation for ordinary clicks while preserving native modified-click behaviour.
- Reduced the persistent mobile bottom navigation to five primary destinations: Home, Merchants, Wallet, My Team, and Profile.
- Preserved Rewards and Redemption in the mobile drawer and desktop navigation.
- Corrected i18next interpolation tokens so member names, counts, market names, and pagination values render instead of exposing placeholders.
- Added a secure UUID v4 fallback for non-secure LAN preview contexts where `crypto.randomUUID()` is unavailable. The fallback uses `crypto.getRandomValues()` and does not weaken idempotency with pseudo-random values.
- Aligned Home, Market, Wallet, Profile, Profile Edit, Settings, and Country Change lookups with the current member contracts:
  - `GET /members/me`
  - `GET/PATCH /members/me/profile`
  - `GET/PATCH /members/me/market`
- Added targeted regressions for navigation click semantics, five-item mobile navigation, translation placeholders, insecure-context UUID generation, and the corrected member routes.

## Product Evidence

The reference board remains the visual direction rather than a claim of pixel parity. This phase establishes the reliable interaction foundation required before the next visual hierarchy pass.

Real Chromium verification at a 390 × 844 mobile viewport through the LAN preview confirmed:

- Test-member login succeeded and the authenticated session remained active during in-app navigation.
- Home rendered the member name and current market without unresolved placeholders.
- The bottom navigation contained exactly five primary destinations.
- The mobile drawer retained all seven destinations, including Rewards and Redemption.
- Merchants, Wallet, Profile, and Market pages rendered authenticated data using the current API routes.
- “Generate a new code” returned and displayed an actual member QR image.

No production data, real OTP delivery, payment action, firewall change, or external publication was used.

## Verification

- Member web tests: 315/315 passed.
- Shared UI tests: 9/9 passed.
- API client tests: 101/101 passed.
- Member web typecheck: passed.
- Shared UI and API client typechecks: passed.
- Member web production build: passed.
- Targeted real-browser mobile flow: passed for login, Home, Merchants, Wallet, Profile, Market, drawer navigation, and QR generation.

## Known Limitations and Deferred Work

- The market contract does not currently provide a currency code. Wallet balances therefore retain the existing unknown-currency fallback instead of inventing or hard-coding a mapping.
- The development console still records the existing unauthenticated refresh request returning HTTP 400 before login; authenticated member flows remain usable.
- The production build reports the existing approximately 500 kB JavaScript chunk warning. Code splitting is deferred because it is outside this phase’s smallest safe UI/UX deliverable.
- Visual parity with the reference board is not complete. The next pass should focus on the Home information hierarchy, wallet presentation, merchant cards, and profile polish using real contract-backed data only.
- Physical-phone acceptance remains dependent on Bryan’s own device feedback. This record covers the controlled LAN mobile-browser verification only.


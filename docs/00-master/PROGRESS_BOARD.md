# iPoint Progress Board (工程进度看板)

> Live status for everyone on the project. Working branch: `codex/sellable-delivery`.
> History and evidence stay in [Project Status & Handover](PROJECT_STATUS_AND_HANDOVER.md) and the phase reports.
> Status words: 规划中 planning · 进行中 in progress · 待决定 needs Bryan · 待测试 needs testing · 完成 done

**Last updated:** 2026-12-22

## Workstreams (分工)

| Workstream        | Scope                                                                   | Status | Now                                                                                       |
| ----------------- | ----------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------- |
| 总控 Control room | Assignment, shared packages, combined plan                              | 进行中 | Batch 2 rules approved (D-094) and assigned; end-to-end sale check follows                |
| ① 会员端 Member   | `apps/member-web` and its member APIs                                   | 待测试 | Batch 1 done; no Batch 2 work, next is the end-to-end check                               |
| ② 商家端 Merchant | `apps/merchant-web`, onboarding and merchant APIs                       | 待测试 | Batch 2 merchant work done; next is the end-to-end check                                  |
| ③ 后台 Admin      | `apps/admin-web`, roles, approvals, admin APIs                          | 进行中 | Batch 2: reward cap, sale limits, refund approval page                                    |
| ④ 计算 Finance    | Transactions, rewards, commissions, ledgers and all database migrations | 进行中 | Batch 2: refund rules and the package rate check are pushed; next is the end-to-end check |

## Open items before launch (上线前待办)

Findings come from the December 22, 2026 code reviews. Batch 1 needs no business decision. ✔ marks findings the control room rechecked in code.

### Batch 1: repair (先修好)

| Item                                                                                                               | Owner | Status |
| ------------------------------------------------------------------------------------------------------------------ | ----- | ------ |
| Twelve admin addresses fail after sign-in because their API clients carry no session ✔                             | ③     | 完成   |
| Sale refund approval: add automated backend tests for the approval decision ✔                                      | ④     | 完成   |
| Reconciliation flags normal two-generation commissions as mismatched ✔                                             | ④     | 完成   |
| Member app icons and offline page are configured but missing                                                       | ①     | 完成   |
| Member country-change page calls an address the API does not serve ✔                                               | ①     | 完成   |
| Desktop checkout cannot choose between several merchant packages                                                   | ②     | 完成   |
| Admin market settings save sends no identity re-check, so the server is expected to refuse it (from code, not run) | ③     | 完成   |
| Admin unit suite fails at random in about one run of three; the same happened on the old code                      | ③     | 完成   |

### Batch 2: rules (Bryan 已批准，D-094)

| Item                                                                                                                                                     | Owner | Status |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ |
| Total reward cap: Admin always saves "no cap", which checkout rejects ✔                                                                                  | ③ ④   | 完成   |
| Packages without their own rate, and special-fee merchants, use the market-wide rate                                                                     | ③ ④   | 待测试 |
| Minimum and maximum sale amounts have no way to be set in the product ✔                                                                                  | ③ ④   | 完成   |
| Reversal requests have no approval path and stay pending ✔                                                                                               | ② ③ ④ | 进行中 |
| A declined refund cannot be requested again ✔                                                                                                            | ② ④   | 待测试 |
| Refund fails when the member has already spent the awarded iPoint ✔                                                                                      | ④     | 进行中 |
| Admin loses the selected market when its sign-in token renews (every 15 minutes, or after one wrong authenticator code), so the next save is refused ✔   | ③ ④   | 规划中 |
| Admin authenticator checks fail now and then: the API and database clocks both set the 10-minute limit, and a few milliseconds of difference breaks it ✔ | ③ ④   | 规划中 |
| Confirming a sale quoted before the limits changed shows a general error instead of the reason; no sale is made ✔                                        | ④     | 规划中 |

### Batch 3: open for real users (让真人能用)

| Item                                                                          | Owner    | Status |
| ----------------------------------------------------------------------------- | -------- | ------ |
| Registration and password-reset codes are not delivered (no email provider) ✔ | ①        | 待决定 |
| Sign-in is lost on reload in the member and merchant apps ✔                   | 总控 ① ② | 待决定 |
| Merchant sign-in asks for internal store and market identifiers               | ②        | 规划中 |
| New stores stay hidden from members and nothing can list them                 | ② ③      | 规划中 |
| First Super Admin and market setup, plus working staff and role pages         | ③ ④      | 规划中 |
| Recovery when a staff member loses the MFA device                             | ③        | 规划中 |
| Merchant KYC upload uses a development adapter ✔                              | ②        | 待决定 |
| Member KYC originals never leave the pending scan state ✔                     | ① ③      | 规划中 |
| Terms, privacy and disclaimer text                                            | ① ②      | 待决定 |

### Batch 4: trial and launch (试跑与上线)

| Item                                                                                | Owner | Status |
| ----------------------------------------------------------------------------------- | ----- | ------ |
| Three-app simulation, physical phone, scanner and first store sale                  | 总控  | 规划中 |
| Deployment, backup, monitoring and security re-review                               | 总控  | 规划中 |
| Redemption, shipping payment and agent activation, if included in the first release | 总控  | 待决定 |

## Recent changes (最近更改)

| Date       | Workstream | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-22 | ③ 后台     | Admin sets the minimum and maximum sale amount of each market, with RM1 and RM10,000 suggested for the first save. Market settings now ask for an authenticator code, so saving works. Checked in Chromium with the real API and a temporary database: checkout quotes followed the saved cap and limits at once. The market currency is fixed once limits exist. Admin 388, market API 54 and API client 102 tests passed.                                                                                                                                                                                                                  |
| 2026-12-22 | ④ 计算     | Checkout now needs an iPoint rate set for the store or its package (D-094). Without one the quote is refused with TRANSACTION_PACKAGE_REWARD_RATE_MISSING; market-wide and global rates are no longer used in their place. Special-fee merchants carry no package letter, so they are refused until their store has its own rate. Accepted quotes and the daily payout of past sales are unchanged. 14 new PostgreSQL tests plus the transaction, refund, commission, reconciliation and daily payout suites passed. Two merchant attribution tests (C-09, C-10) fail the same way on the previous code. Full API suite and browser not run. |
| 2026-12-22 | ② 商家端   | Merchants see why a refund was declined and can request it again with a new explanation; every earlier request stays listed. Refund reasons are a readable list. Checkout explains a sale amount outside the limits and a package without an iPoint rate in plain words. Merchant suite 48 tests, typecheck and build passed. Request, decline, new request and approval ran in Chromium against the real API and a temporary PostgreSQL, with Finance decisions sent to the API directly: MCP was returned once, also after a lost reply. The Admin approval page, a physical phone and the multi-cash browser test were not run.           |
| 2026-12-22 | ③ 后台     | Admin sets the most iPoint one purchase can earn as a percent of its amount: 100% by default, above zero, and a second confirmation above 100%. The list shows every cap and marks rates without one as not usable at checkout. New sales only; the change keeps its version, start date, reason and audit entry. Admin 385, API client 102 and reward API 85 tests passed.                                                                                                                                                                                                                                                                  |
| 2026-12-22 | ③ 后台     | Found why the admin unit suite failed at random: about 40 tests read page data while the page was still loading. Mocked responses now take 10 ms, so such a test fails every time, and the affected tests wait for the data. Thirteen full runs in a row passed (383 tests each), including four with no delay or a longer one. No product code changed.                                                                                                                                                                                                                                                                                     |
| 2026-12-22 | ④ 计算     | Refund rules (D-094): a declined refund can be requested again with all earlier requests kept, new reversal requests are refused, and a refund blocked by too few available iPoint or a closed merchant MCP account changes nothing and tells Finance why. New correction-request history for merchants and a paged pending list for Finance. Migration 0051 tested from empty and from 0050. The admin and merchant pages still have to adopt the new responses.                                                                                                                                                                            |
| 2026-12-22 | ② 商家端   | Merchants can request only a full refund; earlier reversal requests still show their status (D-094). Merchant suite 39 tests, typecheck and build passed. Refund request and an earlier reversal checked in Chromium at phone and desktop widths against the real API and a temporary PostgreSQL. The API still accepts reversal requests until Finance closes it.                                                                                                                                                                                                                                                                           |
| 2026-12-22 | 总控       | Bryan approved the six Batch 2 rules. They are recorded as D-094 in the decision log and assigned to the workstreams.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-22 | 总控       | Checked the five assigned Batch 1 repairs together at `268b69ea`. The full admin, merchant and member unit suites, the 45 new refund and reconciliation tests on a temporary PostgreSQL, and typecheck of all four apps passed. Full API suite, end-to-end browser suite and physical devices were not run.                                                                                                                                                                                                                                                                                                                                  |
| 2026-12-22 | ④ 计算     | Commission reconciliation now compares each posting with what its sale, agent upgrade or refund should have produced. Normal two-generation commissions match; missing, extra, wrong-amount and wrong-person postings are reported, including a missing generation the old check passed. 20 new PostgreSQL tests plus the existing reconciliation and commission suites pass. Full API suite and browser not run.                                                                                                                                                                                                                            |
| 2026-12-22 | ④ 计算     | Sale refund approval now has 25 backend tests on real PostgreSQL covering ledger effects, repeat and simultaneous decisions, rollback, and access checks. They found no defect and no product code changed. Existing transaction and commission suites pass.                                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-22 | ③ 后台     | All admin API clients now share the signed-in session, so the twelve addresses load after sign-in. A new test fails if a client is left out. Checked in Chromium with the real API and a temporary database: Super Admin loads every page, KYC Reviewer and Support are still refused where they lack permission. Admin suite 383 tests, typecheck and build passed, with random timeouts in some repeat runs. Not checked: saving changes from these pages.                                                                                                                                                                                 |
| 2026-12-22 | ② 商家端   | Desktop checkout now asks for a service fee profile when a store has several, shows each rate, and drops the old quote when the profile changes. After an uncertain confirm it offers a retry of the same sale instead of a profile change. Merchant suite 36 tests, typecheck and build passed. Desktop and phone sales with one and two profiles checked in Chromium against the real API and a temporary PostgreSQL. The no-profile screen used a mocked reply. Physical phone and scanner were not tested.                                                                                                                               |
| 2026-12-22 | ① 会员端   | Country-change page now uses the address, fields, statuses and errors the API serves, and a failed load is no longer shown as no request. Member suite 363 tests, typecheck and build passed; checked in Chromium with a mocked API, not a live backend. Still missing: a menu entry, an admin approval path, and approved or rejected results in the member API.                                                                                                                                                                                                                                                                            |
| 2026-12-22 | ① 会员端   | Member app now ships its install icons (official iP mark) and a Chinese/English offline page. Member suite 355 tests, typecheck and build passed; offline start, recovery and version update checked in Chromium with a mocked API. Installation on a physical phone was not tested.                                                                                                                                                                                                                                                                                                                                                         |
| 2026-12-22 | 总控       | Four read-only workstream reviews finished and combined into four batches. No product code changed and no test suites were rerun by the control room.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-22 | 总控       | Work moved from Codex to Claude Code. The previously uncommitted sale refund approval and Finance receipt lookup are committed. Backend approval tests, full API suite and browser regression are still outstanding.                                                                                                                                                                                                                                                                                                                                                                                                                         |

## Update rules (更新规则)

1. Every change is committed and pushed to `codex/sellable-delivery`, then checked against GitHub. A failed push is reported, not hidden.
2. Each workstream edits only its own row, its own open items and a new line in recent changes. Update the board in the same commit as the change.
3. Commit only named files that belong to the change. All workstreams share one checkout, so never bulk-add, stash, reset, clean, switch branch, rebase or force-push.
4. Mark 完成 only after the relevant checks have run. State what was not run.
5. No passwords, keys, personal data or raw logs. No merge to `main` and no deployment without Bryan's approval.

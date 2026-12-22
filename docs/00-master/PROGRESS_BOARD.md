# iPoint Progress Board (工程进度看板)

> Live status for everyone on the project. Working branch: `codex/sellable-delivery`.
> History and evidence stay in [Project Status & Handover](PROJECT_STATUS_AND_HANDOVER.md) and the phase reports.
> Status words: 规划中 planning · 进行中 in progress · 待决定 needs Bryan · 待测试 needs testing · 完成 done

**Last updated:** 2026-12-22

## Workstreams (分工)

| Workstream        | Scope                                                                   | Status | Now                                                   |
| ----------------- | ----------------------------------------------------------------------- | ------ | ----------------------------------------------------- |
| 总控 Control room | Assignment, shared packages, combined plan                              | 进行中 | Waiting for the four reviews, then one combined plan  |
| ① 会员端 Member   | `apps/member-web` and its member APIs                                   | 规划中 | Read-only review of gaps, email OTP options           |
| ② 商家端 Merchant | `apps/merchant-web`, onboarding and merchant APIs                       | 规划中 | Read-only review of gaps, first-store trial checklist |
| ③ 后台 Admin      | `apps/admin-web`, roles, approvals, admin APIs                          | 规划中 | Read-only review of pages, roles and refund approval  |
| ④ 计算 Finance    | Transactions, rewards, commissions, ledgers and all database migrations | 规划中 | Read-only review of formulas and refund rules         |

## Open items before launch (上线前待办)

| Item                                                                        | Owner | Status |
| --------------------------------------------------------------------------- | ----- | ------ |
| Sale refund approval: add automated backend tests for the approval decision | ④     | 待测试 |
| Reversal requests have no approval path and stay pending                    | ② ③ ④ | 待决定 |
| A declined refund cannot be requested again                                 | ② ④   | 待决定 |
| Refund fails when the member has already spent the awarded iPoint           | ④     | 待决定 |
| Registration and password-reset codes are not delivered (no email provider) | ①     | 待决定 |
| Merchant KYC upload and shipping payment use development adapters           | ① ②   | 待决定 |
| Member KYC originals never leave the pending scan state                     | ① ③   | 规划中 |
| Three-app simulation, physical phone, scanner and first store sale          | 总控  | 规划中 |
| Deployment, backup, monitoring and security re-review                       | 总控  | 规划中 |

## Recent changes (最近更改)

| Date       | Workstream | Change                                                                                                                                                                                                               |
| ---------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-22 | 总控       | Work moved from Codex to Claude Code. The previously uncommitted sale refund approval and Finance receipt lookup are committed. Backend approval tests, full API suite and browser regression are still outstanding. |

## Update rules (更新规则)

1. Every change is committed and pushed to `codex/sellable-delivery`, then checked against GitHub. A failed push is reported, not hidden.
2. Each workstream edits only its own row, its own open items and a new line in recent changes. Update the board in the same commit as the change.
3. Commit only named files that belong to the change. All workstreams share one checkout, so never bulk-add, stash, reset, clean, switch branch, rebase or force-push.
4. Mark 完成 only after the relevant checks have run. State what was not run.
5. No passwords, keys, personal data or raw logs. No merge to `main` and no deployment without Bryan's approval.

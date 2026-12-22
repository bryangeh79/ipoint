# iPoint V1 - Project Status & Handover (进度总览与交接档案)

> **Purpose:** A single entry point for any new agent taking over this repository. Read this file FIRST (after AGENTS.md) to know exactly where the project stands, what is done, what is missing, and what is allowed next.
> **Status:** `IPOINT_V1_ENGINEERING_COMPLETE` (D-083, 2026-08-12) - iPoint V1 engineering is COMPLETE and FROZEN.
> **Last updated:** 2026-12-22 | **Maintained by:** Claude Code control room (previously OpenClaw). Update this file at every major state change; always reference decision IDs (D-xxx).

---

**Claude Code handover, December 22, 2026.** Bryan moved the work from Codex to Claude Code and split it into a control room and four workstreams. Live status is on the [progress board](PROGRESS_BOARD.md). The sale refund approval and Finance receipt lookup left uncommitted by Codex are now committed. Typecheck, 353 Admin tests, 23 database tests and 241 selected API tests passed on this code. The approval decision has no automated backend test yet, and the full API suite and browser regression were not run. See [refund approval scope and evidence](../06-phase-reports/post-v1/SALE_REFUND_APPROVAL_ACCEPTANCE_2026-12-16.md).

**D2 sale summary, December 15, 2026.** Bryan approved selected-market Support access from an existing successful transaction confirmation audit entry, with the iPoint transaction number as the receipt identifier. The new read shows original MCP debit, posted and recovered iPoint and sales refund status. Role grants and owner workflows are unchanged. Three focused Nest/PostgreSQL cases and four compiled Admin Chromium journeys passed. See [D2 scope, status evidence and verification](../06-phase-reports/post-v1/D2_TRANSACTION_LOOKUP_ACCEPTANCE_2026-12-15.md). Three-app simulation remains pending.

**D Admin operator acceptance, December 15, 2026.** On the shared `22476963` baseline, Admin got permission-aware work queues, an original redemption order link, refund progress in plain language, verification guidance and an exception-first reconciliation entry. Four role scenarios exercised these paths in Chromium with synthetic HTTP responses. The existing Admin sales projections do not tie the original receipt, merchant MCP, awarded member iPoint and sales refund together. See [D browser steps, exclusions and baseline findings](../06-phase-reports/post-v1/D_ADMIN_OPERATOR_ACCEPTANCE_2026-12-15.md). The isolated simulation remains pending.

**E4 member wallet, December 15, 2026.** Available iPoint leads on mobile, followed by a next-credit estimate only when the existing response supports it. Longer-term estimates stay on purchase rows. The commission wallet is shown only for a verified active agent in the selected market. Compiled member Settings retained 1.0.0-beta.1. All 349 member tests passed, with four Chromium scenarios using synthetic HTTP responses. See [E4 verification and screenshot locations](../06-phase-reports/post-v1/E4_MEMBER_WALLET_2026-12-15.md). The admin and simulation work items are pending.

**B release identity, December 15, 2026 (D-093).** `0707e6cb` supplies 1.0.0-beta.1 from one release file. Member Settings, merchant More or Access and admin navigation show the loaded bundle's own ID. API health identifies its paired artifacts after a full workspace build. Five browser cases retained old labels through a build switch and displayed the new IDs after refresh and normal reopen. The unsubmitted checkout amount survived the switch. All 83 targeted cases passed. Physical devices and cold offline startup remain unverified. The existing member Settings account heading also showed the untranslated settings.account key, outside B. See [build IDs, checks and limitations](../06-phase-reports/post-v1/B_RELEASE_IDENTITY_2026-12-15.md). A4d remains a gate before broad access. No later work started.

**A4d checkout queue diagnosis, December 15, 2026 (D-092).** `8c28590c` removed a nested pool acquisition on concurrent different-key confirmation of one preview. Same-host authenticated HTTP with settlement and commission processing completed 18,000/18,000 first attempts in 300.024 s at a 60/s offer, scheduled p99 70.02 ms. All 180 original receipts replayed and a repeated full refund reconciled. In short tests commission work accumulated at 90/s and above. The 10,050 simultaneous logical arrivals remain outside the demonstrated range. Direct p99 was 54.18 s including scheduling and bounded HTTP p99 was 66.04 s including driver wait. Evidence supports only an isolated staggered rehearsal. No new capacity commitment or later scope. See [A4d measurements, checks and limitations](../06-phase-reports/post-v1/A4D_CHECKOUT_QUEUE_2026-12-15.md).

**A4c concurrent daily settlement, December 15, 2026 (D-091).** Implementation `28c0cfdf` and recovery tests `88b9a30b`. Migration 0049 adds two nullable job checkpoint fields. Same-market jobs serialize, batches of up to 32 plans commit together, and a committed wallet can be read while the run is still active. Two five-minute overlap runs had zero first-submit timeouts across 36,000 sales including 360 repeated-buyer purchases. Each job credited 11,055 plans. Same-host worker loss, next-day ordering, receipt replay and competing refunds reconciled. The synchronized store burst remains slow. See [A4c measurements, contract and limits](../06-phase-reports/post-v1/A4C_SETTLEMENT_CHECKOUT_2026-12-15.md). No next item started.

**A4b contention verification, December 15, 2026 (D-090).** Test-only changes `3580034f` and `0320d2de` on the A4 baseline. Keep the ten-connection default. Peak receipt p99 remained 54.11 seconds at ten and 53.35 at sixteen. During a five-minute run with daily accrual, 39 of 18,000 confirmations timed out waiting for a prior buyer's wallet. The test driver recovered all 39 with the original previews and keys. Replays, the daily job and a settled refund reconciled without a financial discrepancy. The synchronized burst and initial confirmation failures remain unresolved. See [A4b measurements and limits](../06-phase-reports/post-v1/A4B_CHECKOUT_POOL_2026-12-15.md). No product change or subsequent item started.

**A4 isolated measurements, December 15, 2026 (D-089).** Shared implementation `76848a6a` reduces checkout round trips and emits a rate-limited internal pool backlog warning. Paired synchronized 10,050-store receipt p99 improved from 59.09 to 54.24 seconds. Final populated repeat 55.44 seconds, still slow. A separate 150-second mixed sample at 66.99 successful sales/s measured 52.3 ms p99 with nine concurrent checkouts at peak. No observed financial differences in the tested workload. Mobile retry, settlement, refund and A3 regression passed in isolation. See [A4 results, denominators and limits](../06-phase-reports/post-v1/A4_CHECKOUT_PEAK_2026-12-15.md). No next item started.

**A3 implemented and verified in isolation, December 15, 2026 (D-088).** Bryan resolved the authority question at `b86cd112`. Implementation `42a84e3e` adds default-off per-market SUPER_ADMIN control for each transaction commission family, shared draining and reconciled two-person release. Two same-host workers, admin browser checks and A2 regression passed. Nine corrected sales reconciled to zero commission, MCP and wallet difference. No real grants or financial history changes. See [A3 evidence and limitations](../06-phase-reports/post-v1/A3_COMMISSION_CONTROL_2026-12-15.md) for exception fixtures, two existing database typecheck errors and unverified cross-host behavior. A4 remains untouched.

**A2 verified in isolation, December 15, 2026 (D-087).** Commit `23694e8f` adds migration 0047, one bounded UTC recovery window and evidence-based dispatch reconciliation on automatic and authorized manual recovery. A1 failures were reproduced and reconciled individually without rewriting earnings. A 100-sale race recovered all 200 dispatches once. Refunds matched 200 originals with zero commission, MCP and wallet differences. Older FAILED events still require explicit review. See [A2 tests, audit semantics and limits](../06-phase-reports/post-v1/A2_COMMISSION_RECOVERY_2026-12-15.md). No A3 work started.

**A1 implemented and verified in isolation, December 15, 2026 (D-086).** Bryan authorized the compatible EXT-017 revision. Commit `63036860` adds migration 0046 and local capacity alerts. COM retains 00001–99999 then 00100000–99999999 per UTC day. ADJ stays five digits. Existing identifiers are unchanged. Direct tests allocated 100,500 consecutive numbers, and both 7,347-entry replays reconciled to MYR 1,054.54 with zero difference. Old-to-new refunds matched all 60 offsets. See [A1 verification, probe, compatibility and rollback limits](../06-phase-reports/post-v1/A1_COMMISSION_CAPACITY_2026-12-15.md). No deployment or scheduled notification. Other launch gates remain open.

**Superseded by D-086 — A1 capacity review, December 15, 2026 (post-D-085).** Stopped at analysis under Bryan's explicit conflict condition on shared revision `99385522`. [P5-S0](../05-phase-contracts/P5-S0-AGENT-COMMISSION-ENGINE-CONTRACT.md) is frozen. EXT-017 requires `COM-YYYYMMDD-NNNNN`, LDG-007 requires uniqueness and ADJ-021 separately specifies five digits for adjustment requests. No subsequent approval to relax EXT-017 was found. Migration 0045 uses 1–99,999 per prefix per UTC day across all markets. An offline enumeration using the ceiling from 0045 and the expression from `tests/simulation/six-month-probes.mjs` accepted 99,999 distinct COM values. Both `COM-20261215-100000` and `COM-20261215-00100000` failed that format. This checked strings only. The E3 upper scenario estimates 1,156,100 earnings in ten hours before reversals.

The 30-character column can hold a 21-character reference. The member Team and Wallet views consume strings, compensation links to original ledger IDs, and the reviewed admin report aggregates by type. No direct merchant or admin browser parser or per-reference export was found. This static review does not prove compatibility for external consumers. **Proposal pending Bryan's explicit EXT-017 decision** — preserve existing identifiers and daily numbers 00001–99999, then allow eight-digit COM suffixes 00100000–99999999. Keep ADJ unchanged. Validate readers, exports, sorting, historic high-water marks, UTC rollover, mixed deployments and rollback before enabling wider writes. Local monitoring could report prefix, UTC day, last allocated number, remaining numbers and next reset including empty days. Warn before multi-entry earnings or refunds exceed the remaining budget. No migration, monitor, production change or new financial replay. A1 remains open.

**E3 pilot and capacity checks, December 15, 2026 (post-D-085).** Launch remains blocked. Shared candidate `7777f81c`, product `c583d570`, verification only. See [E3 evidence and open gates](../06-phase-reports/post-v1/E3_PILOT_CAPACITY_2026-12-15.md) from `d2040073`, `012a482a`, `bddf8bd4` and the closing checks. One host, one million synthetic member rows, 10,050 stores and 12,060 confirmed sales. The 24,120 dispatches, 12,060 daily credits and refund reconciled after controlled interruptions. The synchronized burst reached about 60 seconds p99 between stored preview and confirmation timestamps. Global COM capacity, terminal retry recovery, audit visibility and coordinated pause remain unresolved. No live operation, deployment or UI change.

**Two-process commission verification, December 14, 2026 (post-D-085).** Verification only on `c583d570`. Two independent pools on one host completed all 11,672 dispatches first try. All 7,347 earnings matched, MYR 1,054.54 with zero difference. Concurrent retries, refunds and settlement reconciled. When 20 jobs competed for the last daily COM number, one succeeded, 18 recovered via the worker next day and one required source reprocessing. Both terminal cases across the capacity tests retained FAILED dispatches after successful reprocessing. Check actual ledger postings before recovery. No product change or deployment. See [capacity and recovery evidence](../06-phase-reports/post-v1/SIX_MONTH_FINANCIAL_SIMULATION_2026-12-13.md#capacity-and-recovery-evidence).

**Commission reference fix, December 14, 2026 (post-D-085).** Bryan authorized remediation of the 15 same-day collisions. Commit `c583d570` adds migration 0045 and transactional COM/ADJ reference allocation for new writes. Both single-worker and 20-worker replays completed all 11,672 jobs on first attempt with 7,347 distinct postings, MYR 1,054.54, zero collisions, zero missed or duplicate earnings and zero delta. Repeated jobs, duplicate requests, stale leases, concurrent refunds, adjustment checks and the 5,835-credit next day reconciled. Existing identifiers and commercial versions stay unchanged. No deployment. Apply migration before writers. Capacity is 99,999 per prefix globally per UTC day. See [reference replay, limitations and rollout notes](../06-phase-reports/post-v1/SIX_MONTH_FINANCIAL_SIMULATION_2026-12-13.md).

**Commission remediation, December 14, 2026 (post-D-085).** Bryan authorized the four audit fixes in `af1b1c2d`. Existing D-054 versions govern new processing at the source instant. No rate changes, historical repricing, payout or deployment. Member Team and Wallet use the authenticated ledger. Merchant checkout retains its fee, MCP and reward snapshots. Admin commission configuration shows normalized percentages, raw values and unverifiable units. The isolated 5,836-sale run and separate delayed replay reconciled all 7,347 earnings to MYR 1,054.54, with zero missing, duplicate, amount or residual errors. All 184 historical jobs replayed without posting. Old and switched-rate refunds passed. Review legacy administrator versions lacking unit evidence before rollout. Same-day dispatch encountered 15 reference collisions, all successful on retry. See [test scope, affected surfaces and open risks](../06-phase-reports/post-v1/SIX_MONTH_FINANCIAL_SIMULATION_2026-12-13.md).

**Six-month financial QA, 2026-12-14 (post-D-085).** Independent replay of 5,836 purchases across 150 stores completed all 184 daily jobs. The 540,455 credits, wallet balances and merchant deductions reconciled. On December 14, the first Docker QA volume was archived read-only. Its damaged plan table required reconstruction in a separate database using the original links, snapshots and accruals. The recovered 96-day checkpoint and final 184-day results matched the independent replay. Full refund, repeat and next-day accrual checks passed. A separate restore of the recovered export also passed. Keep the damaged source offline.

**Agent promotion proposal, 2026-12-13 (新店开单奖).** Bryan requested that this proposal be saved for a later decision. Proposed pilot in one market: pay the recruiting agent a one-time RM30 bonus per new store when, within 30 days of opening, at least 10 distinct members have purchased across at least three trading days and qualifying platform service fees total at least RM300. Exclude refunds, reversals and agent or merchant self-purchases. Limit the pilot to 30 qualifying stores (RM900 maximum additional bonuses), alongside the existing 0.5% recruitment commission on confirmed service fees. Before authorizing launch, review margin after reward and operating costs and the feasibility of qualification for lower-fee stores. Compare incremental qualifying stores per 10 participating agents against existing terms, then measure whether those stores still transact at day 60. Pilot activation and payouts require Bryan's later decision.

**Post-V1 update, 2026-12-08 (D-085).** Bryan accepted the software delivery at `1a6651c6`, scoring **20/20 (100%)**. The shop-floor first sale is pending. The accepted branch is `codex/sellable-delivery`. See [the phase brief and candidate evidence](../06-phase-reports/post-v1/SELLABLE_DELIVERY_PHASE_BRIEF.md). The V1 figures below are the frozen August baseline.

**Member phone preview, 2026-12-08.** A dedicated member-experience chat has the project handover. A mobile-sized browser successfully signed in through the LAN preview, fetched the member profile (HTTP 200) and displayed My QR. The member-to-merchant first-sale smoke also passed against the isolated preview database. Bryan's physical-phone result is pending. The next checkpoint is his login result or the first reproducible issue.

**Final integration workflow, 2026-12-09 (Bryan's instructions).** [AGENTS.md](../../AGENTS.md#9-final-integration-and-release-readiness) now records the three-app regression, authorization and financial integrity, and three-failed-attempt rules. The repository includes project skills for API contracts, RBAC and idempotency, and final UI and end-to-end QA. Validation covers skill YAML, naming, local references, and formatting of the new content. The source review identified three priorities for the next verification pass. Check the member wallet's market currency contract, exercise correction retries after a lost response across merchant and admin views, and trace the same first-sale receipt from a physical member device through merchant confirmation to admin reconciliation.

## 0. TL;DR (read this if you read nothing else)

- **Project:** iPoint - consumption-reward points platform (Member / Merchant / Admin apps; one account, multi-market). Modular monolith, pnpm TypeScript monorepo: React/Vite web apps + NestJS API + PostgreSQL 17 + Redis 7 + Drizzle ORM.
- **Engineering status:** **V1 ENGINEERING COMPLETE - CLOSED / FROZEN** (D-083). Final gate P8-S9 **32/32 GREEN**, **0 unresolved CRITICAL / 0 unresolved HIGH**. `main` untouched (`69240bf8`); all work lives on `phase/8-final-delivery-readiness`.
- **Progress:** SELLABLE_DELIVERABLE_PROGRESS **93.75%** (below 100% for exactly three UI gaps, see §6); PRODUCTION_READY_V1_PROGRESS **100%**.
- **Do NOT:** merge to `main`, push `main`, deploy to production, modify frozen domains, touch the untracked baseline, or implement Phase 12 backlog items - all require explicit new decisions (Bryan for business/commercial, per D-079).
- **Next decision point:** the **production-launch strategy gate** (Bryan-exclusive): production deployment, SEC-01 advisory re-review, backup/PITR config, Redis pool-acquire-timeout config.

---

## 1. Governance model (who decides what)

| Role | Persona | Authority |
|---|---|---|
| **Bryan** | Final business decision owner | Approves business/commercial/legal decisions (deployment, payment rules, commissions, reward rates, positioning, paid commitments). Highest authority. |
| **ChatGPT Command Center** | Product commander & architecture authority | Original acceptance authority. **Unavailable to the project since 2026-08-11**; Bryan authorized OpenClaw to fully succeed the role through V1 closure (D-079, revocable). |
| **OpenClaw** | Project general manager | Does NOT write production code. Decomposes phases, dispatches executors, prevents conflicts, collects evidence, records decisions, files gate records. Succeeded Command Center per D-079 for the remainder of V1 (incl. final acceptance; issued D-083). |
| **Codex CLI / OpenClaw-managed subagents** | Engineering executors | The only code writers (A implementer -> B independent reviewer -> C verifier model; D-048/D-060 alternate executors while Codex CLI unavailable). |

Key decisions: D-058 (Phase 8 authorization, consolidation), D-079 (OpenClaw full succession), D-082 (final gate green), D-083 (V1 closure + gap archive).

## 2. Repository layout

```
apps/
  api/            NestJS backend (domain modules, controllers, services)
  admin-web/      Admin UI (React/Vite PWA)
  member-web/     Member UI (React/Vite PWA)
  merchant-web/   Merchant UI (React/Vite PWA)
packages/
  database/       Drizzle schema + versioned migrations (40 migrations, checksums 40/40 frozen)
  api-client/     Typed API clients (append-only growth discipline)
  ...             shared packages (design system, config, etc.)
docs/
  00-master/      GOVERNANCE (read these): DECISION_LOG, PHASE_REGISTRY, OPEN_QUESTIONS,
                  PROJECT_MASTER_CONTROL, DOCUMENT_AUTHORITY, BASELINE_ACKNOWLEDGMENT_V1.1,
                  EXECUTOR_PROVENANCE_REGISTER, PROJECT_STATUS_AND_HANDOVER (this file)
  06-phase-reports/  Per-phase delivery reports, gate records, fix records (p1-s1 ... p8-s10)
.github/workflows/  p8-ci.yml - full-repo Phase 8 CI (6 jobs; fail-closed `ipoint_p8sN_*` test DBs)
```

## 3. Current engineering state (as of 2026-08-12)

| Item | Value |
|---|---|
| Branch | `phase/8-final-delivery-readiness` (local = remote) |
| Phase 8 status | **ACCEPTED / COMPLETE / CLOSED / FROZEN** (D-083) |
| V1 status | **IPOINT_V1_ENGINEERING_COMPLETE** (D-083) |
| Final gate | P8-S9 **32/32 GREEN**, unmet list none, **0 unresolved CRITICAL / 0 unresolved HIGH** (D-082) |
| Migrations | 40 migrations; checksums **40/40 frozen**; fresh+upgrade rehearsal 40/40 x2 |
| Tests | unit **2,114 passed / 52 skipped**; integration **116/116** real-PG + UAT L0 **36/36** (224 assertions); browser E2E **7/7** |
| OpenAPI | **301 paths**, 0 duplicate operationId, 0 missing schemas |
| RBAC | **51/51** controllers guarded; zero-owner-bypass scan 485 files / **0 direct bypass** |
| Secrets | 1,234 tracked files CLEAN |
| Dependency audit | prod **0C/6H/14M/2L** (6 HIGH = D-075 Bryan accepted set, financial-path zero exposure) |
| `main` | `69240bf8` - **untouched** (no Main PR / merge / push / deploy ever) |

## 4. Milestone timeline

| Phase | Scope | Final status | Authority |
|---|---|---|---|
| Phase 0 | Foundation: DB skeleton, auth, RBAC, market, audit, design tokens | APPROVED / CLOSED | D-009 |
| Phase 1 | Merchant Onboarding + MCP Ledger | COMPLETE / ACCEPTED | D-013 |
| Phase 2 | Member Core (profile, KYC, QR, discovery, market, referral) | COMPLETE | D-027 |
| Phase 3 | iPoint Wallet Ledger + Reward Plan + 00:00 Daily Job | COMPLETE / FROZEN | D-029 |
| Phase 4 | Transaction Engine | COMPLETE / CLOSED | D-038 |
| Phase 5 | Agent & Commission Engine | COMPLETE / CLOSED / FROZEN | D-042 |
| Phase 6 | Redemption Center | COMPLETE / CLOSED / FROZEN | D-045 |
| Phase 7 | Admin Operations (+ owner remediations D-051..D-054, SEC-01, SEC-02, O-13) | COMPLETE / CLOSED / FROZEN | D-057 |
| Phase 8 | Final Delivery & Production Readiness (P8-S0..P8-S10; consolidated old Phases 8-11) | **ACCEPTED / CLOSED / FROZEN** | D-058, D-082, **D-083** |
| Phase 12 | Deferred future backlog (incl. UI-1/UI-2/UI-3 added at closure) | DEFERRED (needs new decision) | D-058, D-083 |

Phase 8 sub-phase highlights: S1 Ads & Content (`d41a33d7`) · S2 Reconciliation engine (`8642ec2c`) · S3 Risk/Fraud engine (`04babe35`) · S4 Advanced Reports (`79a86e57`) · S5a reports UI (`e701ebd3`) · S5b member UI (`a71d0a46`) · S5c merchant transaction UI (`7fe4ed28`) · S5d full-repo CI (`eb83daaf`) · S5e consistency matrix (`b043e932`) · S6 Load/Perf (`dc6a69ee`) · S7 Backup/Monitoring/Security (`7916df69`) · S8 Final UAT (`6a64a3c6`+`8095a9b6`) · OBS-04 fix (`8d452835`) · SEC-01 fix (`50808892`) · L-06 member QR (`50a0ac94`) · P8-S9 gate (`63d3eb6e` + record `4a15b207`) · P8-S10 delivery report (`b3e3838a`) · **V1 closure (`26136cf0`, D-083)**.

## 5. Delivery evidence (where to look)

- **Final gate:** `docs/06-phase-reports/p8-s9/P8_S9_PRODUCTION_READINESS_GATE_REPORT.md` (32-row matrix) + `P8_S9_FINAL_GATE_RECORD.md` (independent audit addenda A1-A3)
- **Delivery inventory + progress recomputation:** `docs/06-phase-reports/p8-s10/PHASE_8_FINAL_DELIVERY_REPORT.md`
- **Gap archive (the honest list):** `docs/06-phase-reports/p8-s10/IPOINT_V1_CLOSURE_RECORD.md` (see §6 summary)
- **Per-phase reports:** `docs/06-phase-reports/p<phase>-s<sub>/` (gate records per sub-phase)
- **Decision history:** `docs/00-master/DECISION_LOG.md` (D-001..D-083, append-only)
- **Phase status matrix:** `docs/00-master/PHASE_REGISTRY.md`
- **Executor provenance:** `docs/00-master/EXECUTOR_PROVENANCE_REGISTER.md`

## 6. Known gaps - ACCEPTED WITH LIMITATION (recorded, not hidden)

All gaps below are formally accepted at V1 closure (D-083); none are defects and none affect the 0-Critical/0-High declaration. Full details: `IPOINT_V1_CLOSURE_RECORD.md` §4.

| ID | Gap | Impact | Disposition |
|---|---|---|---|
| UI-1 | Reconciliation admin-web management UI (run/exception queue surface) | Backend/API delivered (P8-S2); UI absent | Phase 12 backlog - future work, new decision required |
| UI-2 | Risk/fraud admin-web review UI | Backend/API delivered (P8-S3); UI absent | Phase 12 backlog |
| UI-3 | Merchant reversal/refund UI | Backend delivered (Phase 4); UI out of G-05(a) scope | Phase 12 backlog |
| OBS-06 | merchant-web transactions page INTERNAL_ERROR state in E2E harness | Low; backend green; root cause not isolated | P9-class triage (UI polish) |
| OBS-07 | member-web client path misuse (`/profile`, `/markets` etc. vs backend routes) | No backend impact | P9-class triage (routing polish) |
| OBS-10 | member-home red error panel (OBS-07 family) | Low | P9-class triage |
| QR display UI | member-web QR display page for delivered `/members/me/qr` API | API complete (D-081); display page absent | P9 follow-up (does NOT re-open the API) |
| SEC-01 remainder | 6 HIGH dependency advisories (lodash x1, js-yaml x2, fast-uri x2, react-router x1) | Financial-path zero exposure; Bryan written acceptance (D-075) | Re-review at production-launch gate |
| D-078 L-2 | Untracked stale-filename test artifact `packages/database/tests/p6-s1-schema.test.ts` | Excluded from CI; hygiene only | Cleanup requires explicit approval |

## 7. Handover checklist - what a new agent must do first

1. Verify repository state (must all hold):
   ```bash
   git rev-parse --show-toplevel        # C:/AI_WORKSPACE/iPoint App
   git remote -v                        # origin = https://github.com/bryangeh79/ipoint.git
   git branch --show-current            # phase/8-final-delivery-readiness
   git status --short                   # tracked 0 modified; untracked baseline untouched
   git log --oneline -3                 # 26136cf0 (closure) -> b3e3838a (P8-S10) -> 4a15b207 (gate record)
   ```
2. Read in order: `AGENTS.md` → this file → `PROJECT_MASTER_CONTROL.md` → `DOCUMENT_AUTHORITY.md` → `OPENCLAW_OPERATING_RULES.md` → `BASELINE_ACKNOWLEDGMENT_V1.1.md` → `DECISION_LOG.md` (tail) → `PHASE_REGISTRY.md` → `OPEN_QUESTIONS.md`.
3. Read the gap archive: `docs/06-phase-reports/p8-s10/IPOINT_V1_CLOSURE_RECORD.md`.
4. If resuming verification work: run `pnpm db:checksum` (expect 40/40), `pnpm typecheck`, `pnpm lint`, and consult `.github/workflows/p8-ci.yml` for the canonical CI envelope. Do NOT re-run heavy load/UAT evidence (recorded as standing, per D-082).
5. Communicate in Chinese (all sessions/channels, per Bryan directive D-049). Repository docs/commits stay in English.

## 8. Boundaries & prohibitions (unchanged, enforced)

- ❌ Main PR / Main Merge / Push Main / Production Deployment - **NOT_AUTHORIZED**
- ❌ Modifying frozen domain code (Phase 3-8 technical baseline) without explicit new authorization
- ❌ Implementing Phase 12 deferred backlog items (incl. UI-1/UI-2/UI-3) - new decision required
- ❌ Implementing OPEN questions from `OPEN_QUESTIONS.md`
- ❌ Changing LOCKED business rules / hard-coding CONFIGURABLE values
- ❌ Deleting, cleaning, stashing, or batch-adding untracked files (baseline discipline; 100+ untracked items are official observed baseline)
- ❌ Force-push / rebase / amend pushed history
- ✅ Allowed: reading/analyzing, governance updates, preparing proposals, evidence collection, and - after a new Bryan decision - executing the production-launch gate

## 9. Next decision points (all Bryan-exclusive per D-079)

| Decision | Gate | Held items |
|---|---|---|
| Production launch strategy | production-launch gate | Deployment authorization, SEC-01 6-HIGH re-review, production backup/PITR config, Redis pool-acquire-timeout config (D-077 note) |
| Post-V1 backlog prioritization | new decision | Phase 12 items + UI-1/UI-2/UI-3 + P9 triage items (OBS-06/07/10, QR display UI) |

## 10. How to keep this file truthful

- Update after every major state change (phase status, decisions D-xxx, new gaps, branch moves).
- Keep every claim traceable: cite decision IDs, gate records, or commit SHAs. Never write "done" without a reference.
- Never delete history: this file supersedes, it does not erase.

---

_End of Project Status & Handover. Maintained by OpenClaw (D-079, revocable). 2026-08-12._

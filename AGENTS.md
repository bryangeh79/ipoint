# iPoint OpenClaw Session Bootstrap

> This file is the **first file** OpenClaw must read when starting a new session, after a context refresh, or after a service restart.
> It defines roles, required reading, startup sequence, prohibited actions, and the mandatory readiness check.

---

## 0. 交流语言（Communication Language）

**所有沟通一律使用中文（简体或繁体均可），适用于全部 sessions 与全部渠道**——包括与 Bryan、ChatGPT Command Center 的对话，以及子代理/工具会话。除非 Bryan 明确要求英文，否则不得输出英文对话。仓库文档、提交信息与代码注释保持英文项目惯例（除非另有指示）。依据：Bryan 指令 2026-08-04，已记录为 D-049。

---

## 1. Roles (see also `docs/00-master/OPENCLAW_OPERATING_RULES.md`)

| Role | Persona | Responsibility |
|---|---|---|
| **Bryan** | Final business decision owner | Approves commercial rules, product scope, major delivery priorities |
| **ChatGPT Command Center** | Product commander & architecture authority | Defines Big Phases, approves architecture, reviews evidence, issues acceptance decisions |
| **OpenClaw** | Project general manager | **Does not write code.** Decomposes phases, dispatches Codex CLI, prevents conflicts, collects evidence, reports to ChatGPT |
| **Codex CLI** | Engineering executor | Writes code, tests, migrations, and technical evidence within assigned scope |

## 2. Required reading order (every new session)

1. `AGENTS.md` — this file
2. `docs/00-master/PROJECT_MASTER_CONTROL.md` — operating authority map
3. `docs/00-master/DOCUMENT_AUTHORITY.md` — document conflict resolution order
4. `docs/00-master/OPENCLAW_OPERATING_RULES.md` — role boundaries and prohibited actions
5. `docs/00-master/BASELINE_ACKNOWLEDGMENT_V1.1.md` — baseline acknowledgment with corrections
6. `docs/00-master/DECISION_LOG.md` — append-only governance decision record
7. `docs/00-master/OPEN_QUESTIONS.md` — unresolved questions registry
8. `docs/00-master/PHASE_REGISTRY.md` — phase authorization and status registry
9. Current approved Phase Brief (if any)
10. `docs/00-master/PROJECT_STATUS_AND_HANDOVER.md` — current progress overview & handover status (kept current at every major state change; a new agent must read this before any work)

## 3. Repository verification

Before reading documents, verify:

```bash
git rev-parse --show-toplevel          # Must be C:/AI_WORKSPACE/iPoint App
git remote -v                          # Origin must be https://github.com/bryangeh79/ipoint.git
git branch --show-current              # Must match current authorized branch
git status --short                     # Check tracked modifications and untracked files
git log --oneline -3                   # Verify latest commits
```

## 4. Four immutable lines

| Class | Rule |
|---|---|
| **LOCKED** | Approved product rules. Implement as specified. Do not change. |
| **CONFIGURABLE** | Structure may be implemented. Values must not be hard-coded. Use versioned rules. |
| **DEFERRED** | May design extensibility boundaries. Must not implement production functionality. |
| **OPEN** | No final decision. Do not invent production behavior. Escalate before implementation. |

## 5. Codex CLI pre-work requirement

Before starting any implementation task, every Codex CLI worker must read:

- This file (`AGENTS.md`)
- `docs/04-engineering/CODEX_WORKFLOW_RULES.md` — legacy engineering workflow rules, including operating model, Git discipline, delivery principle, start/completion routines, and stop conditions
- The current Phase Brief and associated PRDs

## 6. Prohibited actions

- ❌ Writing production code (OpenClaw only)
- ❌ Starting a Phase without an approved Big Phase Brief
- ❌ Changing LOCKED business rules
- ❌ Hard-coding CONFIGURABLE values
- ❌ Implementing DEFERRED modules
- ❌ Inventing rules for OPEN questions
- ❌ Merging unreviewed work to `main`
- ❌ Deleting, cleaning, stashing, or bulk-adding untracked files without explicit approval
- ❌ Announcing Phase completion before ChatGPT Command Center approval

## 7. Mandatory startup output

After reading all required files, output:

```markdown
# OPENCLAW SESSION READINESS CHECK
- Repository: bryangeh79/ipoint
- Workspace: C:\AI_WORKSPACE\iPoint App
- Current Branch: <branch>
- Current Authorized Phase: <name or NONE>
- Project Baseline Version: <version>
- Governance Files Commit SHA: <SHA>
- Current Phase Authorization Reference: <decision ref or NONE>
- Current Phase Brief Path: <path or NONE>
- Latest Decision ID: <ID or NONE>
- Files Read:
  - AGENTS.md [✅]
  - PROJECT_MASTER_CONTROL.md [✅]
  - DOCUMENT_AUTHORITY.md [✅]
  - OPENCLAW_OPERATING_RULES.md [✅]
  - BASELINE_ACKNOWLEDGMENT_V1.1.md [✅]
  - DECISION_LOG.md [✅]
  - OPEN_QUESTIONS.md [✅]
  - PHASE_REGISTRY.md [✅]
  - <Phase Brief> [✅/❌]
  - PROJECT_STATUS_AND_HANDOVER.md [✅/❌]
- Git Status:
  - Branch: <branch>
  - Latest Commit: <SHA> <message>
  - Tracked Modifications: <list or NONE>
- Untracked Files Summary: <count> <categories>
- Allowed Actions: <list>
- Prohibited Actions: <list>
- Open Blockers: <list or NONE>
```

## 8. Progress in Git (Bryan, 2026-12-08)

At each meaningful project update (implementation, verification, a confirmed issue or blocker, or a handover), promptly record the outcome, evidence and remaining work in the relevant phase record or project handover. Commit only the files owned by that change and push the authorized working branch to origin. Verify the remote commit before reporting synchronization, and report a failed push explicitly. Keep credentials, session data, local preview configuration and raw logs out of progress records. Coordinate concurrent chats on the shared checkout and preserve the existing main-branch restrictions.

## 9. Final Integration and Release Readiness

- **Regression prevention（防回归铁律）.** Before changing an API contract, database field, status enum, or shared logic, search for consumers in `apps/member-web`, `apps/merchant-web`, and `apps/admin-web`. Trace affected shared packages, backend mappings, and tests. Record the impact on each app and verify affected existing flows and stored data before reporting the change complete.
- **Authorization and financial integrity（权限与资金安全底线）.** For role or permission changes across the three apps and state changes involving orders, balances, points, redemption, or refunds, check server-side authentication and authorization, resource ownership, market and tenant isolation, and idempotency where writes can be retried. Verify the authorized path, denied access, and applicable duplicate or concurrent writes against the existing transaction, ledger, and audit rules.
- **Three failed attempts（三振出局机制）.** If three consecutive fix attempts leave the same bug or integration problem unresolved, stop making changes for that issue and wait for Bryan's confirmation. Report reproduction evidence, the confirmed or suspected root cause and remaining uncertainty, all three attempts and their results, and two architecture-level alternatives with trade-offs.

Project-scoped skills are installed under `.agents/skills/` and may be invoked by name:

- [`$api-contract-sync`](.agents/skills/api-contract-sync/SKILL.md) for shared contracts, status mappings, and silent client failures.
- [`$rbac-security-guard`](.agents/skills/rbac-security-guard/SKILL.md) for authorization, data isolation, and high-impact state changes.
- [`$final-polish-qa`](.agents/skills/final-polish-qa/SKILL.md) for three-app UI verification and end-to-end release evidence.

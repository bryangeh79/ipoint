---
name: final-polish-qa
description: Verify iPoint member, merchant, and admin UI states, form feedback, responsive layouts, and the full member action to merchant processing to admin reconciliation journey before release.
---

# Verify the Release Candidate

1. Identify the candidate revision, affected routes, and approved workflow. Use isolated test data, the existing test setup and the roles assigned to each step. Start with `tests/e2e/p8-s8-uat.spec.ts` and `tests/e2e/merchant-admin.spec.ts` for existing browser coverage.
2. Check affected pages in all three apps at supported phone and desktop sizes. Exercise Loading, true Empty, Error and retry, success, permission denied, and relevant expired or offline states. Check that failed requests are visible, layouts avoid clipping and horizontal overflow, and keyboard focus and primary actions remain usable. Check required fields, invalid values, server field errors, preserved input, and repeated submit handling.
3. Follow a single approved business event across the apps. For first-sale acceptance, generate the member QR, identify the member in the merchant transaction flow, confirm and capture the receipt, then find and reconcile that same transaction in Admin with the appropriate market and permissions. For a member order or other action, follow the approved merchant and admin hand-off where the workflow defines one. Match the transaction or order identifier, market, amounts, visible statuses and applicable ledger or audit records. Exercise one relevant failure path and verify recovery leaves a consistent result.
4. Run applicable scoped tests and browser checks with `pnpm test:e2e` or the relevant existing harness. Label evidence by unit, mock UI, real API and test database, or physical device. Record camera, live OTP, or store-network checks as pending when the required device or separately authorized service is unavailable.
5. Report the revision, scenario, role, expected and actual result, redacted evidence, and any incomplete acceptance items. Follow the three-attempt stop rule in `AGENTS.md` for unresolved problems.

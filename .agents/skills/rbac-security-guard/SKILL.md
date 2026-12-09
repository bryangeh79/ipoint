---
name: rbac-security-guard
description: Review iPoint member, merchant, and admin authorization, object ownership, market isolation, and idempotency for orders, balances, points, redemptions, and refunds.
---

# Review Authorization and State Changes

1. List each action with its expected role, permission, market, and resource owner. Follow the entry point to the NestJS controller, guards and service queries. Use `apps/api/src/auth`, `apps/api/src/platform-access`, merchant ownership guards, and the domain owner modules as starting points. Treat web route guards and hidden controls as UI behavior. Verify the server enforces the policy for direct API requests.
2. Verify identity comes from the authenticated principal and ownership filters constrain the actual lookup or mutation. Check member ownership; merchant and branch scope; and admin role, market access, and action permission. For sensitive commands check the approved maker/checker, step-up and audit requirements when applicable. Cover both list and detail paths as well as writes.
3. Trace state transitions for order, refund, redemption, balance and point operations. Check the transaction boundary, ledger entries, audit events, and any deferred processing. Verify that a retry of the same logical action keeps its idempotency key and that the server applies the documented replay or conflict rule without duplicate effects. Check duplicate clicks, response loss followed by retry, and concurrent attempts where relevant.
4. Use existing integration tests or isolated synthetic fixtures for authorized access, unauthenticated access, wrong role, wrong owner and wrong market. Assert denied writes leave business state and ledgers intact. For replays, compare the final state, entries and events to a single successful write. Follow the repository's test database safeguards and use test adapters for messaging and payments.
5. Report code references, verified coverage and remaining gaps by action. Use synthetic identifiers and sanitized evidence. Keep any proposed fix within the approved business contract and the task's scope.

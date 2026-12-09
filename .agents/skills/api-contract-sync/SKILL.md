---
name: api-contract-sync
description: Trace iPoint member, merchant, and admin API contracts during integration, including shared types, request and response fields, state enums, and silent client failures.
---

# Synchronize API Contracts

1. Identify the business action, route, and affected state. Search all three web apps for the route, client method, field, and enum names, including mocks, translations, and status-to-action maps. Record each app's matching consumers or the searches that found none.
2. Trace the contract from the NestJS controller, DTO and response mapping in `apps/api` to `packages/api-client`, `packages/types`, `packages/validation`, and the UI consumers that use them. For persisted fields and states, also check `packages/database` schema and migrations. Compare runtime OpenAPI where available. Resolve conflicts using the approved contract and record any unresolved behavior before editing.
3. Compare routes, verbs, required headers (including market and idempotency where applicable), IDs, serialization, optional versus nullable fields, response envelopes, error codes, and the precision of monetary strings. Follow enum values from storage and server transitions to labels and allowed actions. Check legacy records and unknown values for safe rendering.
4. Check a real response from an isolated fixture or an existing integration test. A typed client can accept a JSON shape that differs at runtime. Follow affected pages through loading, empty, and error branches to find swallowed exceptions, misleading empty states, or actions that look successful after a failed write.
5. Run the relevant client and app tests, service or controller tests, and `pnpm openapi:validate` when a route contract changes. Report the route, expected and observed contract, affected consumers, compatibility impact, and exact checks and results.

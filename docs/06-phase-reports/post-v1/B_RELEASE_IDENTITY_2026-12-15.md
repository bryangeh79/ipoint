# B — release identity across iPoint

December 15, 2026. D-093, shared branch `codex/sellable-delivery`, starting at `6ad6dea6`. Implementation `0707e6cb`. Bryan authorized version identity only. The [A4d synchronized 10,050-store case](A4D_CHECKOUT_QUEUE_2026-12-15.md) remains a required gate before broad access. No financial, access, session, service worker, update or navigation policy changes.

## Contract

The release source is `apps/api/src/config/release.json`. The first stable version is reserved as 1.0.0. This work uses **1.0.0-beta.1** because acceptance gates remain. The legacy environment label APP_VERSION no longer controls the public version. Workspace package versions are packaging metadata. API URL versioning remains unchanged.

- Each Vite build generates its own application-prefixed random 12-hex-digit identifier. The build plugin injects a constant into the running JavaScript and emits the corresponding public build-info.json. The UI reads only the loaded constant, never network, storage or service worker metadata. Development mode uses an explicit app-dev identifier. The IDs distinguish artifacts, not chronological sequence or trusted signatures.
- The API build stamps its compiled release JSON. A standalone API build reports its own ID and an empty webBuilds object. A successful root `pnpm build` pairs the three web artifacts with that API through `scripts/stamp-api.mjs --link-web`. A standalone web rebuild cannot retrospectively update an earlier API. A difference indicates unpaired artifacts or an older loaded client. No client is forced to reload.
- Existing public GET /health/live and /health/ready retain status, service, timestamp, version and readiness checks where applicable. The additive buildId and webBuilds fields identify the API artifact and the three web artifacts paired with it. Health does not know which bundle a given person is running. No dependencies, credentials, hostnames, paths, branch names, commit IDs or account information are added to the response. Swagger version uses the same release. No new access endpoint or permission.
- Member Settings → App Version, Chinese and English. Merchant mobile More footer and desktop Access footer. Admin desktop navigation footer and mobile navigation drawer footer. All use the existing visibility rules. No new actions on checkout, wallet or revenue views.

## Paired evidence

Both retained sample builds used release 1.0.0-beta.1. A rebuild creates fresh identifiers even from unchanged source. These are the exact local artifacts observed, not Git commit IDs.

| Artifact | Earlier | Verified |
|---|---|---|
| Member | member-3d8f085035bf | member-36ab5a037b19 |
| Merchant | merchant-1825c613b742 | merchant-6422b76c32bf |
| Admin | admin-17e17570082f | admin-689e2e291bc8 |
| API | api-9a89acaf9474 | api-1935ffed1967 |

1. Build the entire workspace with `pnpm build`. Run `node tests/simulation/release-build-check.mjs` to compare the release file, API map, web manifests and the actual entry modules selected by the three HTML files. Passed. The compiled Nest health controller on loopback returned matching fields for both probes on both builds with synthetic healthy dependency providers and an intentionally stale environment label. A disposable metadata fixture also rejected missing, wrong-release and malformed web IDs, kept the previous mapping unchanged on failure, and cleared mappings on an independent API rebuild.
2. Browser checks used fresh Chromium contexts on loopback with service workers enabled, 390 × 844 mobile and 1366 × 850 desktop viewports, synthetic account, market and MFA responses, and static build outputs. Open the member Settings page, both merchant locations and both admin navigation surfaces. All five displayed the expected old label, with no horizontal overflow. Check the Chinese member label and English settings separately. Use a synthetic merchant account to enter 123.45 via Scan Member QR → Enter amount first. No preview, confirmation or transaction write was sent.
3. Switch the served artifacts without navigating an open page. Compare the final compiled API liveness response through the local test server, check for worker updates, then briefly take the loaded pages offline. All five documents retained their original identity. The merchant draft retained 123.45. Cache Storage showed seven member entries, five per merchant context and none for admin. No API or health entries. Restore network, manually refresh, and sign in again where normally required. All five labels matched the verified column. No forced reload.
4. Repeat without explicitly requesting a worker update, returning a synthetic different release label from the comparison endpoint. Close each tab and reopen in the same browser context. All five loaded the new build, and the synthetic API label never replaced the client version. These tests exercise loaded pages and normal online re-entry. They do not certify cold offline startup. The existing member Workbox navigation fallback refers to offline.html outside the observed precache. Normal Settings refresh and reopen passed. The fallback was left unchanged.
5. Targeted Vitest results were 17 API config, health and HTTP cases, 29 member translation and profile cases, 23 merchant shell and transaction cases, and 14 admin shell and PWA policy cases. All 83 passed. An isolated Vitest transform pointed the existing API test's deliberately unavailable dependencies to unused loopback ports to avoid local services. Initial test discovery exposed missing Vitest build constants and an incorrectly sized synthetic key. Both were corrected before the final run. Type checks for the four applications, workspace build, scoped lint and formatting, and runtime OpenAPI validation passed. Vite still warns about large chunks.

No installed iOS or Android device, real customer, external service or production configuration was used. Physical install, OS eviction, real network proxies and cold offline launch remain unverified. No later item started.

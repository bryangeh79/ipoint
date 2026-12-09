# Member sign-in branding

Bryan supplied the horizontal iPoint wordmark and square iP brand mark and requested a more distinctive member sign-in page. The wordmark is displayed on public member authentication screens. The square mark is used in the signed-in member header and as the member browser favicon.

The login design uses a green brand panel alongside the form on desktop and above it on narrow screens. Password visibility is a local UI toggle. Sign-in, registration and password recovery continue through their existing routes. The source PNG bitmap data and colour information were retained. The web copies omit embedded provenance and EXIF metadata. The two PNGs together are approximately 1.9 MB and are included in the existing PWA static precache. The install manifest, session and credential handling, API and database were outside this change.

Member Web passed 329 tests across 24 files, including wordmark and password visibility coverage. Typecheck, production build, touched source lint, formatting and diff checks passed. The existing KYC test and JavaScript chunk-size warnings remain.

Chromium verified signed-out Home redirects to the new login page, both brand assets load, the password toggles without submitting, required-field feedback remains visible, and the registration and password-recovery entry links resolve. No registration or recovery form was submitted during this browser check. An isolated test member signed in through the real preview and reached Home with the square mark in the header. Layout was checked at 320 × 568, 390 × 844 and 1280 × 900. The visible browser was left on the 390 px Chinese login page. Physical-device sign-in remains Bryan's check.

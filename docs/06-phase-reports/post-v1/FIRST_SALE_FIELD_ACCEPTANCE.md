# First sale field acceptance

Candidate checkout commit `1b799e2a`. Field result **PENDING**. Use this record for the member phone and the merchant's physical checkout scanner on an isolated test environment.

| Run details                                    | Value to record |
| ---------------------------------------------- | --------------- |
| Candidate revision and test environment        |                 |
| Tester, date, local time and market            |                 |
| Phone, OS and browser                          |                 |
| Scanner model, connection and checkout browser |                 |
| Test merchant, branch and currency             |                 |

Use a test member and merchant in the same market. The phone must be able to reach the test member site and API. A service bound to the checkout computer's loopback address is only reachable on that computer. Use the browser's label for the current market and the merchant's existing test configuration. Keep only the receipt number and masked screenshots in this record.

| Step                                                                                                                                                                                                   | Expected result                                                                                                                                                                        | Observed result |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| 1. Log in on the phone. From Home open **My QR** and request a code.                                                                                                                                   | A scannable QR appears on the phone.                                                                                                                                                   |                 |
| 2. On the merchant terminal open **Transactions → New transaction**, enter MYR 100.00, focus **Member QR token** and scan the phone using the checkout scanner. Use the scanner's keyboard input mode. | The scanner populates the input. Submitting the preview shows the amount, market, fee and projected MCP balance. A scanner configured to append Enter may submit the preview directly. |                 |
| 3. Compare the preview with the test merchant's active fee rule and funded MCP balance. Confirm once.                                                                                                  | The receipt shows **CONFIRMED**, MYR 100 and the same fee as the preview. Record the public receipt number below.                                                                      |                 |
| 4. Go back to transaction history, find the receipt number and reopen it.                                                                                                                              | Exactly one row has that number. The reopened receipt agrees on amount, fee, member reference and branch.                                                                              |                 |
| 5. In test evidence compare that transaction's MCP debit, wallet entry, reward plan and commission dispatch records.                                                                                   | One MCP debit for the quoted fee, one wallet entry, one reward plan and one event per expected commission category. Record counts only.                                                |                 |

Receipt number: \_**\_ · Quoted fee: \_\_** · Observed MCP debit: \_**\_ · Evidence counts: \_\_**

Field outcome: PENDING / PASS / FAIL · Tester: \_**\_ · Evidence reference: \_\_**

If a scanner or network step fails, record the step, device and visible error. Keep QR payloads, credentials and session material out of screenshots and notes. If confirmation is uncertain, check transaction history before starting another sale.

## Operator check for step 5

From an authorized psql session connected to the same **test** database, replace the 0 in the first line with the public **Transaction number** on the receipt. Run the block once. The branch and market on the receipt must match the intended test merchant. Keep the query result with the field record.

```sql
\set receipt_no 0
BEGIN READ ONLY;
SELECT t.transaction_number, t.status, t.currency, t.purchase_amount,
       (SELECT count(*) FROM transaction_service_fees WHERE transaction_id = t.id) AS fee_rows,
       (SELECT count(*) FROM transaction_mcp_debits WHERE transaction_id = t.id) AS debit_rows,
       (SELECT sum(amount) FROM transaction_mcp_debits WHERE transaction_id = t.id) AS mcp_debit,
       (SELECT count(*) FROM member_wallet_entries
         WHERE reference_type = 'TRANSACTION' AND reference_id = t.id::text
           AND member_id = t.member_id AND market_id = t.market_id) AS wallet_rows,
       (SELECT count(*) FROM reward_plans WHERE source_id = t.id AND market_id = t.market_id) AS reward_plans,
       (SELECT count(*) FROM transaction_commission_dispatch
         WHERE transaction_id = t.id AND event_type = 'MEMBER_CONSUMPTION') AS consumption_events,
       (SELECT count(*) FROM transaction_commission_dispatch
         WHERE transaction_id = t.id AND event_type = 'MERCHANT_RECRUITMENT') AS recruitment_events
  FROM transactions t
 WHERE t.transaction_number = :'receipt_no'::bigint;
ROLLBACK;
```

Pass when exactly one result is returned, its amount and currency match the receipt, the status is CONFIRMED, the MCP debit matches the quoted fee, and all six count columns equal 1. If evidence is missing or differs, record the receipt number and the differing column and keep field acceptance pending investigation.

## Desktop rehearsal evidence

On 2026-12-07 the BW-MC1 browser scenario passed on checkout revision `1b799e2a` using disposable PostgreSQL. The receipt opened again from merchant history. The query above returned one CONFIRMED MYR 100 transaction, a MYR 10 MCP debit and 1 in every count column. The field tester should record the actual site's receipt number, quoted fee and device observations in the blank form above.

## Merchant phone-sized browser rehearsal, 2026-12-09

Checkout `1873db01` served the merchant build on the Wi-Fi interface and reused the running member preview's loopback API and isolated PostgreSQL 17 database. Chromium at 390 × 844 signed in through that LAN origin as the existing test store's primary owner (HTTP 200). The branch was active in MY and the retained test receipt used MYR. Transaction history and receipt detail each returned HTTP 200. The retained MYR 100 receipt showed CONFIRMED, and the New transaction form opened without page-level horizontal overflow. This rehearsal stopped at the form and created no sale. The merchant web suite passed 24 tests with an existing React `act` warning.

The account form's Branch ID requires the branch UUID for the profile, application, KYC, packages and MCP endpoints. A public merchant identifier caused all five reads to return HTTP 500. With the fixture's UUID, profile, KYC, packages and MCP returned HTTP 200. The application lookup returned HTTP 404 because the isolated fixture has no application row, and Overview presents that error for its combined request. Transactions remained usable from the mobile navigation.

**Isolated fixture follow-up.** With Bryan's approval, one `APPROVED` application row was added for the pre-existing active MY test branch. The insert preserved any existing application and did not add review or submission history. A fresh 390 × 844 Chromium login through the LAN origin returned HTTP 200 for login and all five Overview reads. The browser displayed `ACTIVE`, `APPROVED`, KYC and MCP available, with no page-level horizontal overflow. Refresh also completed successfully. This is a local test-data repair and requires reseeding if the preview database is recreated.

Bryan's physical phone access, checkout scanner input and a new field sale remain pending. The merchant form accepts scanner keyboard input or pasted QR token text.

## Merchant PWA verification, 2026-12-09

The merchant build now supplies a standalone install manifest, iPoint icons sized for Chromium and Apple home screens, and a network-first entry that shows a public offline page when the browser cannot connect. The service worker precaches only the manifest, icons and offline page. API requests have no service worker cache or background replay.

Chromium in a persistent profile on the loopback preview reported no installability errors. At 390 × 844 the worker controlled the page, the test owner signed in, and an existing confirmed receipt opened through the isolated API. After disconnecting, the transaction API call failed, reloading showed the offline page, and reconnecting and choosing Try again returned to merchant sign-in. Cache Storage contained only the five expected public resources. The build, merchant web suite (24 tests, with existing React `act` warnings) and targeted formatting and lint checks passed.

The LAN HTTP preview serves the new build. Installing on a physical phone and checking standalone launch and the offline screen still require verification on a phone-accessible HTTPS preview.

**LAN HTTPS follow-up.** An HTTPS listener on the Wi-Fi interface served checkout `7038b155` and used the same loopback API and isolated PostgreSQL fixture. A TLS client validated the short-lived test CA, the server IP and HTTP 200 for the entry, worker, manifest and both install icons over TLS 1.3. The phone certificate downloads returned the expected MIME types and contained the same public test CA. A dedicated 390 × 844 Chromium profile restricted to the preview certificate verified a secure context, an active service worker and zero Chromium installability errors. The test owner signed in, opened Overview and viewed an existing confirmed receipt. Device certificate trust, installation from the home screen and field checkout remain pending.

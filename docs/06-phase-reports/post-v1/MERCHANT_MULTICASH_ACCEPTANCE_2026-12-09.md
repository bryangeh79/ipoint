# Merchant multi-member checkout acceptance

## Fix verification, 2026-12-10

The reconciliation comparator derives a negative expected delta for `COMPENSATION` entries with a `TRANSACTION_CORRECTION` source. It compares that expected delta with the recorded balance change. The PostgreSQL integration test matched a correct debit and flagged a wrong-direction credit of the same magnitude. The merchant quote and receipt use exact decimal strings with separate MYR, MCP and iPoint labels.

A fresh isolated 390 × 844 Chromium run repeated the same three synthetic member scenarios, four purchases and full refund. MC-02 matched with expected and actual deltas both `-0.0187300000` and difference `0.0000000000`. Admin iPoint reconciliation matched 5 of 5 items and MCP matched 2 of 2, with zero exceptions. The merchant history and receipt recorded the refund. B's wallet displayed 0 pending, 0 available and 0.018730 reversed. Net totals were MYR 148.44, 14.85 MCP debited, 4,985.15 MCP available and 0.074220 iPoint pending.

For MC-01 the quote showed `MYR 19.95`, `2 MCP` estimated debit, `4998 MCP` remaining, `0.009975 iPoint` daily reward and a `1000 iPoint` cap. The receipt showed `MYR 19.95`, `MYR 2` service fee, `0.009975 iPoint` daily reward and a `1000 iPoint` cap.

Returning from scan and discarding a quote produced no posting. Confirm double-click generated one request. A lost confirm response followed by a retry reused one key and kept one sale, one debit and one pending reward. Offline preview recovered after reconnection. The complete browser case, 26 backend reconciliation tests and 25 merchant tests passed. The API typecheck and build, merchant build, targeted ESLint and formatting checks passed. The merchant HTTPS preview now serves the updated display build.

Physical iPhone, external scanner, real payment and cross-day settlement remain unverified. The full refund used the existing isolated internal execution path.

## Original findings, 2026-12-09

1. **iPoint reconciliation falsely flags an executed refund.** Admin completed both runs. MCP matched both checks with zero exceptions. iPoint matched four of five entries and created one exception for the refund compensation. MC-02 reduced the balance from 0.018730 to 0. The reconciliation comparator classified the positive stored magnitude of the `COMPENSATION` entry as a credit. It expected +0.018730, observed −0.018730 and reported a −0.037460 iPoint difference. Its expected aggregate was 0.111680 against the actual 0.074220. This can trigger manual investigation of a correctly posted refund. Use the recorded source and direction when deriving the expected delta for transaction correction compensation, and add a regression for a refund after posting to pending.
2. **The merchant quote and receipt show iPoint with a currency unit.** MC-01 displayed `MYR 0.009975` for the daily reward and `MYR 1000` for the reward cap. The wallet correctly recorded 0.009975 iPoint pending. The quote also uses the currency formatter for estimated MCP debit and balances. Use separate formatters for MYR, MCP and iPoint, with a display regression using a fractional reward.

## Fixture and expected values

Product revision `696b8ccb`, using Chromium at 390 × 844 and real browser routes backed by Nest and a fresh test PostgreSQL database and dedicated Redis. The existing phone preview was separate. Four confirmed sales used three separate synthetic member sessions, including one return purchase. Member QR tokens came from decoding the pixels rendered by My QR and were entered through the merchant's scanner fallback.

The fixture opens with 5,000.00 MCP via a synthetic ledger credit. The MYR fixture uses a 10% service fee, two-decimal half-up rounding and an equal MCP debit. Its daily reward is 0.05% of purchase, with a zero minimum, a 1,000 iPoint cap and a ten-decimal scale. Expectations were calculated as integer minor units before checking the quote and postings. The first reward goes to pending at confirmation, with the plan scheduled and the available wallet unchanged at zero in this run.

| Sale  | Member | Expected / recorded MYR | Expected / recorded MCP debit | Expected / recorded MCP balance after purchase | Expected / recorded pending iPoint credit | Result                                                                                                     |
| ----- | ------ | ----------------------: | ----------------------------: | ---------------------------------------------: | ----------------------------------------: | ---------------------------------------------------------------------------------------------------------- |
| MC-01 | A      |           19.95 / 19.95 |                   2.00 / 2.00 |                            4,998.00 / 4,998.00 |                       0.009975 / 0.009975 | Accounting pass. Returned from scan, discarded a quote, and double-clicked confirm.                        |
| MC-02 | B      |           37.46 / 37.46 |                   3.75 / 3.75 |                            4,994.25 / 4,994.25 |                       0.018730 / 0.018730 | Accounting pass. Confirm response lost after commit, then retried with the same key. Full refund followed. |
| MC-03 | C      |             5.04 / 5.04 |                   0.50 / 0.50 |                            4,993.75 / 4,993.75 |                       0.002520 / 0.002520 | Accounting pass. Went offline before preview, then completed after reconnecting.                           |
| MC-04 | A      |         123.45 / 123.45 |                 12.35 / 12.35 |                            4,981.40 / 4,981.40 |                       0.061725 / 0.061725 | Accounting pass. Repeat purchase, same member wallet.                                                      |

Each original sale generated one MCP debit, one pending iPoint entry and one scheduled reward plan. Each receipt appeared exactly once in the transaction history. The double click generated one POST. The lost-response retry generated two POSTs with one key and kept one sale, one debit and one pending entry. Offline preview displayed an error before reconnecting. Returning from scan preserved the entered amount. Starting over after the abandoned quote created zero sales and left MCP at 5,000.00.

Across the four sales, gross purchase amount was MYR 185.90, fees and MCP debits were 18.60, and pending rewards were 0.092950 iPoint. Member wallets showed A 0.071700, B 0.018730 and C 0.002520 pending, all with 0 available.

## Refund and operational boundaries

An owner submitted a full refund for MC-02 in the merchant browser. At request time its 3.75 MCP debit and 0.018730 iPoint pending balance still stood. The existing internal correction service executed the refund against the isolated fixture and replayed the same execution key. The resulting ledger has one 3.75 MCP credit and one wallet compensation reducing pending by 0.018730 iPoint. The request is EXECUTED, the transaction is REFUNDED and its reward plan is REVERSED.

After refund, the independently calculated and observed totals were three retained sales for MYR 148.44, 14.85 in net service fees and MCP debits, 4,985.15 MCP available, and 0.074220 iPoint pending. B's wallet displayed 0 pending, 0 available and 0.018730 reversed. Wallets A and C retained their pending entries. Merchant history and the receipt both displayed REFUNDED. The service executed as SYSTEM in the test harness. A staff-facing refund approval or execution route is absent for this merchant transaction flow, so no manual Admin review result is claimed.

The Playwright acceptance case reached its final assertion and failed on the iPoint exception above. The MCP check, sales, retry, refund and balance assertions passed. A separate fixture passed the three existing desktop checkout, mobile checkout and merchant correction-request regression cases. Physical iPhone installation and camera capture, an external scanner, real payments, a separate reversal execution and cross-day settlement were outside this run. The harness writes sanitized measurements containing sale aliases and amounts.

The scenario is enabled for a fresh, local `ipoint_p8s8_multicash_*` database. Set the E2E database and dedicated Redis environment, then run `pnpm test:e2e tests/e2e/p8-s8-uat.spec.ts --grep "MULTICASH synthetic" --workers=1`.

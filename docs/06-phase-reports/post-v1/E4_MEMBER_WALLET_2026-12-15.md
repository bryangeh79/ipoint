# E4 — member wallet

December 15, 2026. Authorized after B on the shared branch `codex/sellable-delivery`, starting at `318a6bf0`. Scope covers Member Web only.

## Member display

- On mobile, the point wallet comes first. Available iPoint is the largest figure, with pending and reversed balances in the same card. The subordinate next-credit row uses the existing selected-market purchase response. When `nextCredit` supplies both a date and a positive decimal amount and `awaitingEstimate` is false, the row shows the business date and amount. An explicitly empty schedule and an incomplete or unavailable estimate have distinct text. The client does not calculate an amount or display a payout time.
- The main wallet omits the market-wide unrealized estimate. Each eligible consumption row shows its existing `remainingToCap` as the estimated remainder, with the cap/settlement qualifier. Stopped rows retain their historical distance to cap. A reversed row identifies the previously credited points.
- The wallet uses the signed-in member's existing `GET /agent/status?market=...` response. It requires `ACTIVE` and a matching market before showing the commission card and ledger controls or requesting the commission summary or ledger. Market switching clears the selected ledger and discards late responses. The existing posted commission is shown for the viewed market. A pending commission amount remains unavailable. Server ownership rules and existing read access to one's own historical commission remain as they were. This is wallet visibility, with no server authorization change or additional API.

## Verification

Member Web typecheck and build passed, along with all 349 member tests. Targeted checks include an inactive or wrong-market activation, a late ledger response after a market switch, and suppression of a partial next-credit amount. The independent read review confirmed the activation and historical commission contracts.

Headed Chromium at 390 × 844 ran the compiled Member Web build against isolated synthetic HTTP responses. The ordinary member had no commission card, ledger control or commission request. The active MY agent saw posted MYR 12.34 after the point wallet and the existing ledger requested MY. The capped/reversed pair had no scheduled next credit. A partial response displayed an unavailable estimate and suppressed its exact date and amount. The evidence validates the client only. No API process, backend application, real ledger or physical phone was used.

Settings displayed release `1.0.0-beta.1` and the matching emitted local build ID `member-6330b8140e15`. The B comparison build had the same release and build ID `member-36ab5a037b19`. The identifiers distinguish artifacts. No deployment or next work item was started.

The synthetic screenshots are in `output/playwright/member-wallet-e4` in the shared checkout. Open `member.png`, `agent.png`, `capped-refunded.png`, `capped-refunded-details.png`, `unconfirmed-next.png`, and `settings-version.png`. No customer names, credentials or account identifiers appear in the captures.

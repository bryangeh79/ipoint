import {
  AdminAccessApiClient,
  AdminAgentOpsApiClient,
  AdminAdsContentApiClient,
  AdminApiClient,
  AdminAuditOpsApiClient,
  AdminBankAccountApiClient,
  AdminCommissionOpsApiClient,
  AdminIpointAdjustOpsApiClient,
  AdminKycOpsApiClient,
  AdminMarketOpsApiClient,
  AdminMerchantApiClient,
  AdminMerchantListingApiClient,
  AdminPackageOpsApiClient,
  AdminRedemptionFulfilmentOpsApiClient,
  AdminRedemptionOpsApiClient,
  AdminReportOpsApiClient,
  AdminRewardOpsApiClient,
  AdminSaleRefundApiClient,
  AdminStoreDetailsApiClient,
  ApiClient,
} from '@ipoint/api-client';

const apiBaseUrl: string =
  typeof import.meta.env.VITE_API_BASE_URL === 'string'
    ? import.meta.env.VITE_API_BASE_URL
    : '/api/v1';

/**
 * The one signed-in admin session. The access token lives in memory on this
 * instance only, so every client below must wrap it: a separate ApiClient
 * never receives the token and fails with 401 after sign-in.
 */
export const operationsApi = new ApiClient(apiBaseUrl);
export const adminApi = new AdminApiClient(operationsApi);

/**
 * P7-S5B selected-market Admin Merchant Operations client.
 * Uses the signed-in admin session. The market is validated server-side
 * against the Current Admin Market on every request.
 */
export const adminMerchantApi = new AdminMerchantApiClient(operationsApi);
/** Staff, roles and market access (D-098). Not bound to the current market. */
export const adminAccessApi = new AdminAccessApiClient(operationsApi);
export const adminMerchantListingApi = new AdminMerchantListingApiClient(
  operationsApi,
);
/** Bank account that receives merchant MCP top-ups (D-100). */
export const adminBankAccountApi = new AdminBankAccountApiClient(operationsApi);
/** Category, way of selling and map location of stores (D-099). */
export const adminStoreDetailsApi = new AdminStoreDetailsApiClient(
  operationsApi,
);

/**
 * P7-S5C selected-market Admin KYC review + privacy client.
 * Uses the signed-in admin session. The server validates the current market,
 * and evidence requests carry the recorded reason and step-up token headers.
 */
export const adminKycOpsApi = new AdminKycOpsApiClient(operationsApi);

/**
 * P7-S6A selected-market Admin Package Operations client.
 * Uses the signed-in admin session; the market is validated server-side against the
 * Current Admin Market on every request, and the privileged special-
 * percentage read carries the fresh step-up token.
 */
export const adminPackageOpsApi = new AdminPackageOpsApiClient(operationsApi);

/**
 * P7-S6B selected-market Admin Reward Configuration client.
 * Uses the signed-in admin session; the market is validated server-side against the
 * Current Admin Market on every request, and the SUPER_ADMIN-only schedule
 * write carries a mandatory Idempotency-Key + reason.
 */
export const adminRewardOpsApi = new AdminRewardOpsApiClient(operationsApi);

/**
 * P7-S6C selected-market Admin Redemption Rate Configuration client.
 * Uses the signed-in admin session; the market is validated server-side against the
 * Current Admin Market on every request, and the SUPER_ADMIN-only rate
 * write carries a mandatory Idempotency-Key + reason. Markets without an
 * approved configuration return the explicit blocked state (no fallback).
 */
export const adminRedemptionOpsApi = new AdminRedemptionOpsApiClient(
  operationsApi,
);
/**
 * P7-S6D selected-market Admin Commission Rate Configuration client.
 * Shares the authenticated admin session with dispatch controls. Validate the
 * Current Admin Market on every request, and the SUPER_ADMIN-only rate
 * write carries a mandatory Idempotency-Key + reason. The create delegates
 * entirely to the secured Phase 5 owner command (D-054); the read exposes
 * the frozen taxonomy and the per-definition current/scheduled/history
 * windows. Markets that are not ACTIVE stay blocked (no fallback).
 */
export const adminCommissionOpsApi = new AdminCommissionOpsApiClient(
  operationsApi,
);

/**
 * P7-S6E selected-market Admin Market Configuration client.
 * Uses the signed-in admin session; the market is validated server-side against the
 * Current Admin Market on every request, and the SUPER_ADMIN-only update
 * carries a mandatory Idempotency-Key + reason (step-up required
 * server-side). The secured market owner commits the row update +
 * idempotency claim + privileged audit in one transaction; the read
 * exposes the registry projection with the explicit blocked state for
 * markets that are not ACTIVE (no fallback).
 */
export const adminMarketOpsApi = new AdminMarketOpsApiClient(operationsApi);

/**
 * P7-S7B selected-market Admin iPoint Adjustment Operations client
 * (Maker/Checker workflow over the frozen SEC-01 owner).
 * Uses the signed-in admin session; the market is validated server-side against
 * the Current Admin Market on every request, the create carries a
 * mandatory Idempotency-Key, and checker decide/execute carry the fresh
 * step-up token (x-step-up-token).
 */
export const adminIpointAdjustOpsApi = new AdminIpointAdjustOpsApiClient(
  operationsApi,
);

/**
 * P7-S8 selected-market Admin Agent Operations client.
 * Uses the signed-in admin session; the market is validated server-side against
 * the Current Admin Market on every request, and suspend/deactivate carry
 * the mandatory reason. Agent status operations delegate 1:1 to the frozen
 * Phase 5 owner commands (P5-R1 actor attribution).
 */
export const adminAgentOpsApi = new AdminAgentOpsApiClient(operationsApi);

/**
 * P7-S8 selected-market Admin Redemption Fulfilment Operations client.
 * Uses the signed-in admin session; the market is validated server-side against
 * the Current Admin Market on every request. The six fulfilment queues,
 * the order detail/audit and the SEC-02 refund queue/detail/status-history
 * read face are bounded projections; suspend/resume/retry delegate 1:1 to
 * the frozen Phase 6 owner commands. No refund write exists on this
 * surface.
 */
export const adminRedemptionFulfilmentOpsApi =
  new AdminRedemptionFulfilmentOpsApiClient(operationsApi);

/**
 * P7-S9 selected-market Audit Viewer client.
 * Read-only, market-scoped projections over the immutable audit log: the
 * masked limited view for every role incl. Support, and the raw evidence
 * view (audit.sensitive-diff.view) carrying the recorded reason + fresh
 * step-up token. The market is validated server-side against the Current
 * Admin Market on every request.
 */
export const adminAuditOpsApi = new AdminAuditOpsApiClient(operationsApi);

/**
 * P7-S9 selected-market Basic Reports client.
 * On-screen, market-scoped, bounded operational reports (report.read) with
 * honest freshness (asOf / freshness / stale / unavailable, never a
 * fabricated zero). There is deliberately no export method — Command
 * Center §7 prohibits CSV/download export.
 */
export const adminReportOpsApi = new AdminReportOpsApiClient(operationsApi);

/** P8-S1 selected-market Ads & Content Operations client. */
export const adminAdsContentApi = new AdminAdsContentApiClient(operationsApi);

/** Finance Approver queue and decisions for merchant sale refunds. */
export const adminSaleRefundApi = new AdminSaleRefundApiClient(operationsApi);

import {
  ApiError,
  type AdminSaleRefundBlockCode,
  type AdminSaleRefundDecisionDto,
} from '@ipoint/api-client';

export type RefundDecisionChoice = 'approve' | 'reject';
export type RefundDecisionStatus = AdminSaleRefundDecisionDto['status'];

const reasonLabels: Record<string, string> = {
  CUSTOMER_REQUEST: 'Customer asked for a refund',
  GOODS_RETURNED: 'Goods returned or service not provided',
  WRONG_AMOUNT: 'Wrong amount entered',
  WRONG_MEMBER: 'Wrong member scanned',
  DUPLICATE_SALE: 'Sale recorded twice',
  OTHER: 'Other reason',
};

export const refundReasonLabel = (code: string) => reasonLabels[code] ?? code;

/** Tells apart separate requests for the same receipt. */
export const refundReference = (id: string) => id.slice(0, 8).toUpperCase();

const blockedReasons: Record<AdminSaleRefundBlockCode, string> = {
  TRANSACTION_REFUND_MEMBER_POINTS_INSUFFICIENT:
    'The member no longer has enough available iPoint to return what this purchase earned.',
  TRANSACTION_REFUND_MCP_ACCOUNT_CLOSED:
    "The merchant's MCP account is closed, so the MCP cannot be returned.",
};

export function refundBlockedReason(code: string | null | undefined) {
  return code && Object.hasOwn(blockedReasons, code)
    ? blockedReasons[code as AdminSaleRefundBlockCode]
    : null;
}

/**
 * What to tell Finance when the server definitely refused a decision, or null
 * when the outcome is unknown and the same decision has to be sent again.
 */
export function refundRefusal(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const code = error.body.code;
  const blocked = refundBlockedReason(code);
  if (blocked)
    return `Refund not made. ${blocked} Nothing changed and the request is still waiting. It needs to be handled manually.`;
  switch (code) {
    case 'TRANSACTION_CORRECTION_EXECUTION_FAILED':
      return 'Refund not made because of a system problem. Nothing changed and the request is still waiting.';
    case 'TRANSACTION_CORRECTION_CONFLICT':
      return 'This request already has a decision. Refresh pending requests.';
    case 'TRANSACTION_CORRECTION_NOT_FOUND':
      return 'This request was not found. Refresh pending requests.';
    case 'TRANSACTION_CORRECTION_ACCESS_DENIED':
      return 'You cannot decide this request. The person who requested it cannot approve it, and your Finance Approver access must be active in this market. This attempt changed nothing.';
    case 'MARKET_SELECTION_REQUIRED':
      return 'Your session no longer has a market selected, so this attempt made no decision. Sign in again, select the market and check the request.';
    default:
      return null;
  }
}

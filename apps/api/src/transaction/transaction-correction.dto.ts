import { z } from 'zod';

export const merchantCorrectionRoles: readonly string[] = [
  'PRIMARY_OWNER',
  'OWNER',
  'ADMIN',
];

export const transactionCorrectionRequestSchema = z
  .object({
    reasonCode: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Z0-9][A-Z0-9_-]*$/u),
    reasonNote: z
      .string()
      .max(500)
      .refine((value) =>
        [...value].every((character) => {
          const codePoint = character.codePointAt(0) ?? 0;
          return (
            codePoint === 9 ||
            codePoint === 10 ||
            codePoint === 13 ||
            (codePoint >= 32 && codePoint !== 127)
          );
        }),
      )
      .nullable()
      .optional(),
  })
  .strict();

export type TransactionCorrectionRequestDto = z.infer<
  typeof transactionCorrectionRequestSchema
>;

export type TransactionCorrectionType = 'REVERSAL' | 'REFUND';
export type TransactionCorrectionStatus = 'REQUESTED' | 'EXECUTED' | 'REJECTED';

export interface TransactionCorrectionResponse {
  transactionNumber: string;
  requestType: TransactionCorrectionType;
  status: TransactionCorrectionStatus;
  reasonCode: string;
  reasonNote: string | null;
  requestedAt: string;
  executedAt: string | null;
  rejectedAt: string | null;
  /** What Finance told the merchant when declining; null in every other state. */
  rejectionReason: string | null;
}

export interface TransactionCorrectionHistory {
  /** False while a request is open and after the sale was corrected. */
  canRequestRefund: boolean;
  /** Every request for the sale, newest first. */
  items: TransactionCorrectionResponse[];
}

/** Why approving a pending refund would fail right now. */
export type RefundBlockCode =
  | 'TRANSACTION_REFUND_MCP_ACCOUNT_CLOSED'
  | 'TRANSACTION_REFUND_MEMBER_POINTS_INSUFFICIENT';

export interface PendingRefund {
  id: string;
  transactionNumber: string;
  merchantName: string;
  branchName: string;
  amount: string;
  currency: string;
  mcp: string;
  reason: string;
  reasonNote: string | null;
  requestedAt: string;
  blockedBy: RefundBlockCode | null;
}

export interface PendingRefundPage {
  items: PendingRefund[];
  /** Pass as `after` for the next page; null on the last page. */
  nextCursor: string | null;
}

export interface TransactionCorrectionExecutionResponse {
  transactionNumber: string;
  requestType: TransactionCorrectionType;
  status: 'REVERSED' | 'REFUNDED';
  executedAt: string;
}

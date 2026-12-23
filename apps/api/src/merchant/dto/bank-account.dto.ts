import { z } from 'zod';

const reason = z.string().trim().min(1).max(500);
const text = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .regex(/^[^\p{Cc}]+$/u);

export const bankAccountChangeSchema = z
  .object({
    currency: z.string().regex(/^[A-Z]{3}$/u),
    bank_name: text,
    account_name: text,
    account_number: z
      .string()
      .trim()
      .regex(/^[0-9A-Za-z](?:[ -]?[0-9A-Za-z]){4,33}$/u),
    mcp_per_currency_unit: z
      .string()
      .regex(/^\d{1,7}(?:\.\d{1,10})?$/u)
      .refine((value) => Number(value) > 0 && Number(value) <= 1_000_000, {
        message: 'Enter a value above 0, up to 1000000.',
      }),
    reason,
  })
  .strict();

export const bankAccountReviewSchema = z
  .object({ decision: z.enum(['APPROVE', 'REJECT']), reason })
  .strict();

export type BankAccountChangeDto = z.infer<typeof bankAccountChangeSchema>;
export type BankAccountReviewDto = z.infer<typeof bankAccountReviewSchema>;

import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

const money = z
  .string()
  .trim()
  .regex(/^\d{1,12}(\.\d{1,2})?$/u);
const reason = z.string().trim().min(1).max(500);
const uuid = z.string().uuid();

export const storefrontDraft = z
  .object({
    kind: z.enum(['AVATAR', 'BANNER', 'PRODUCT', 'PROMOTION']),
    title: z.string().trim().min(1).max(100),
    description: z.string().trim().max(500).default(''),
    itemId: uuid.optional(),
    referencePrice: money.optional(),
    position: z.coerce.number().int().min(0).max(999).default(0),
    expiresAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .superRefine((draft, ctx) => {
    if (draft.referencePrice !== undefined && draft.kind !== 'PRODUCT')
      ctx.addIssue({
        code: 'custom',
        message: 'Only products can have a reference price.',
      });
    if ((draft.kind === 'PROMOTION') !== Boolean(draft.expiresAt))
      ctx.addIssue({
        code: 'custom',
        message: 'Promotions require an end date.',
      });
  });
export const storefrontDecision = z
  .object({
    decision: z.enum(['PUBLISH', 'REJECT', 'UNPUBLISH']),
    reason: reason.optional(),
  })
  .strict()
  .refine((value) => value.decision === 'PUBLISH' || Boolean(value.reason), {
    message: 'Enter a decision reason.',
  });
export const bankTopup = z
  .object({
    destinationId: uuid,
    amount: money.refine(
      (value) => /[1-9]/u.test(value),
      'Enter a positive amount.',
    ),
    bankReference: z
      .string()
      .trim()
      .min(4)
      .max(100)
      .regex(/^[\p{L}\p{N} ._/-]+$/u)
      .refine(
        (value) => value.replace(/[^\p{L}\p{N}]/gu, '').length >= 4,
        'Enter the bank transaction reference.',
      ),
  })
  .strict();
export const bankVerification = z
  .object({
    amount: money,
    bankReference: z.string().trim().min(4).max(100),
    reason,
  })
  .strict();
export const bankDecision = z
  .object({ decision: z.enum(['APPROVE', 'REQUEST_INFO', 'REJECT']), reason })
  .strict();

export type StorefrontDraft = z.infer<typeof storefrontDraft>;
export type StorefrontDecision = z.infer<typeof storefrontDecision>;
export type BankTopup = z.infer<typeof bankTopup>;
export type BankVerification = z.infer<typeof bankVerification>;
export type BankDecision = z.infer<typeof bankDecision>;

export interface CommerceFile {
  buffer: Buffer;
}

export function commerceFile(
  file: CommerceFile | undefined,
  privateReceipt = false,
) {
  const bytes = file?.buffer;
  if (!bytes?.length || bytes.length > (privateReceipt ? 5 : 2) * 1024 * 1024)
    throw new BadRequestException(
      privateReceipt
        ? 'Attach a receipt up to 5 MB.'
        : 'Attach an image up to 2 MB.',
    );
  let type: string;
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    type = 'image/png';
  else if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])))
    type = 'image/jpeg';
  else if (
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
    type = 'image/webp';
  else if (privateReceipt && bytes.toString('ascii', 0, 5) === '%PDF-')
    type = 'application/pdf';
  else
    throw new BadRequestException(
      privateReceipt
        ? 'Use a PNG, JPEG, WebP or PDF receipt.'
        : 'Use a PNG, JPEG or WebP image.',
    );
  return { bytes, type };
}

import {
  merchantBusinessModeCodes,
  merchantIndustries,
  type MerchantBusinessMode,
  type MerchantIndustryCode,
} from '@ipoint/types';
import { z } from 'zod';

export const storeDetailsSchema = z
  .object({
    category: z.enum(
      merchantIndustries.map(({ code }) => code) as [
        MerchantIndustryCode,
        ...MerchantIndustryCode[],
      ],
    ),
    business_mode: z.enum(
      merchantBusinessModeCodes as [
        MerchantBusinessMode,
        ...MerchantBusinessMode[],
      ],
    ),
    coordinates: z
      .object({
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .superRefine((details, context) => {
    if ((details.business_mode === 'online') !== (details.coordinates === null))
      context.addIssue({
        code: 'custom',
        path: ['coordinates'],
        message:
          details.business_mode === 'online'
            ? 'An online store has no map location.'
            : 'A store that sells in person needs a map location.',
      });
  });

export const storeDetailsReviewSchema = z
  .object({
    decision: z.enum(['APPROVE', 'REJECT']),
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine(({ decision, reason }) => decision === 'APPROVE' || reason, {
    path: ['reason'],
    message: 'Enter the reason for the merchant.',
  });

export type StoreDetailsDto = z.infer<typeof storeDetailsSchema>;
export type StoreDetailsReviewDto = z.infer<typeof storeDetailsReviewSchema>;

import { z } from 'zod';

export const merchantListingSchema = z
  .object({
    listed: z.boolean(),
    reason: z.string().trim().min(1).max(2000),
  })
  .strict();

export type MerchantListingDto = z.infer<typeof merchantListingSchema>;

import {
  findMerchantIndustry,
  merchantBusinessModeCodes,
  merchantIndustries,
  type MerchantApplicationActivity,
} from '@ipoint/types';
import { z } from 'zod';

const industryCodeSchema = z.enum(merchantIndustries.map(({ code }) => code));
const businessModeSchema = z.enum(merchantBusinessModeCodes);
const industryClassificationSchema = z
  .object({
    primary: industryCodeSchema,
    subcategory: z.string().optional(),
    secondary: z.array(industryCodeSchema).max(2).default([]),
    other_activity: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((classification, ctx) => {
    const {
      primary,
      subcategory,
      secondary,
      other_activity: other,
    } = classification;
    const validSubcategory =
      primary === 'other'
        ? subcategory === undefined
        : findMerchantIndustry(primary)?.subcategories.some(
            ([code]) => code === subcategory,
          );
    if (!validSubcategory) {
      ctx.addIssue({
        code: 'custom',
        path: ['subcategory'],
        message: 'Select a subcategory for the primary industry.',
      });
    }
    if (
      secondary.includes(primary) ||
      new Set(secondary).size !== secondary.length
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['secondary'],
        message:
          'Secondary industries must be distinct from each other and the primary industry.',
      });
    }
    if (
      (primary === 'other' || secondary.includes('other')) !== Boolean(other)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['other_activity'],
        message: 'Describe the business activity when Other is selected.',
      });
    }
  });

export const submitMerchantApplicationSchema = z
  .object({
    application_data: z
      .object({
        industry_classification: industryClassificationSchema,
        business_mode: businessModeSchema.optional(),
      })
      .catchall(z.unknown()),
  })
  .strict();

export function readMerchantApplicationActivity(
  snapshot: unknown,
): MerchantApplicationActivity | undefined {
  const result = z
    .object({
      application_data: z.record(z.string(), z.unknown()),
    })
    .safeParse(snapshot);
  if (!result.success) return undefined;
  const data = result.data.application_data;
  const classification = industryClassificationSchema.safeParse(
    data.industry_classification,
  );
  const mode = businessModeSchema.safeParse(data.business_mode);
  const activity: MerchantApplicationActivity = {};
  if (classification.success)
    activity.industry_classification = classification.data;
  if (mode.success) activity.business_mode = mode.data;
  if (typeof data.business_activity === 'string')
    activity.business_activity = data.business_activity;
  return Object.keys(activity).length > 0 ? activity : undefined;
}

export const reviewMerchantApplicationSchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED']),
    reason: z.string().trim().min(1).max(2000),
  })
  .strict();

export const merchantApplicationQueueSchema = z
  .object({
    status: z
      .enum([
        'SUBMITTED',
        'UNDER_REVIEW',
        'RESUBMISSION_REQUIRED',
        'APPROVED',
        'REJECTED',
      ])
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export const merchantListSchema = z
  .object({
    query: z.string().trim().max(200).optional(),
    status: z
      .enum([
        'PENDING_APPLICATION',
        'PENDING_KYC',
        'PENDING_MCP',
        'ACTIVE',
        'SUSPENDED',
        'CLOSURE_PENDING',
        'CLOSED',
      ])
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export const merchantStatusActionSchema = z
  .object({ reason: z.string().trim().min(1).max(2000) })
  .strict();

export type SubmitMerchantApplicationDto = z.infer<
  typeof submitMerchantApplicationSchema
>;
export type ReviewMerchantApplicationDto = z.infer<
  typeof reviewMerchantApplicationSchema
>;
export type MerchantApplicationQueueDto = z.infer<
  typeof merchantApplicationQueueSchema
>;
export type MerchantListDto = z.infer<typeof merchantListSchema>;
export type MerchantStatusActionDto = z.infer<
  typeof merchantStatusActionSchema
>;

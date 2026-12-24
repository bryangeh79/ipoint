import { z } from 'zod';
import { addressSchema } from './registration.dto.js';

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u);
const intervalSchema = z
  .object({ opens: timeSchema, closes: timeSchema })
  .strict();
const daySchema = z
  .array(intervalSchema)
  .max(2, 'A day can have at most two periods.');

const days = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;
type Interval = z.infer<typeof intervalSchema>;

const minutes = (time: string) =>
  Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
/** Minutes from the start of the day; the end can lie in the next day. */
const range = ({ opens, closes }: Interval) => {
  const start = minutes(opens);
  const end = minutes(closes);
  return { start, end: end > start ? end : end + 1440 };
};

/**
 * Weekly hours in market time (D-101). An empty day is closed and a single
 * 00:00 to 00:00 is open all day. A period may end after midnight, so it is
 * also compared with the next day. Every problem names its day in the path.
 */
export const businessHoursSchema = z
  .object({
    monday: daySchema.optional(),
    tuesday: daySchema.optional(),
    wednesday: daySchema.optional(),
    thursday: daySchema.optional(),
    friday: daySchema.optional(),
    saturday: daySchema.optional(),
    sunday: daySchema.optional(),
  })
  .strict()
  .superRefine((hours, context) => {
    const refuse = (path: (string | number)[], message: string) =>
      context.addIssue({ code: 'custom', path, message });
    days.forEach((day, position) => {
      const periods = hours[day] ?? [];
      periods.forEach(({ opens, closes }, index) => {
        if (opens === closes && (opens !== '00:00' || periods.length > 1))
          refuse(
            [day, index],
            'Opening and closing time are the same. Only a single period from 00:00 to 00:00 means open all day.',
          );
      });
      const [first, second] = periods.map(range);
      if (
        first &&
        second &&
        first.start < second.end &&
        second.start < first.end
      )
        refuse([day, 1], 'The two periods overlap.');
      const next = days[(position + 1) % days.length]!;
      const nextStarts = (hours[next] ?? []).map((item) => minutes(item.opens));
      periods.forEach((period, index) => {
        const end = range(period).end - 1440;
        if (nextStarts.some((start) => start < end))
          refuse([day, index], `This period runs into the hours of ${next}.`);
      });
    });
  });

const nullableObjectKey = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine((value) => !value.includes('://'), 'Expected an opaque object key.')
  .nullable();

export const updateMerchantProfileSchema = z
  .object({
    display_name: z.string().trim().min(1).max(160).optional(),
    phone: z.string().trim().min(3).max(40).nullable().optional(),
    address: addressSchema.nullable().optional(),
    about: z.string().trim().max(1000).nullable().optional(),
    business_hours: businessHoursSchema.nullable().optional(),
    website: z.url().max(500).nullable().optional(),
    whatsapp: z.string().trim().min(3).max(80).nullable().optional(),
    socials: z
      .record(z.string().trim().min(1).max(40), z.url().max(500))
      .nullable()
      .optional(),
    logo_object_key: nullableObjectKey.optional(),
    banner_object_key: nullableObjectKey.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one profile field is required.',
  });

export const addGalleryEntrySchema = z
  .object({
    object_key: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine(
        (value) => !value.includes('://'),
        'Expected an opaque object key.',
      ),
    position: z.coerce.number().int().min(1).max(10).optional(),
  })
  .strict();

export type UpdateMerchantProfileDto = z.infer<
  typeof updateMerchantProfileSchema
>;
export type AddGalleryEntryDto = z.infer<typeof addGalleryEntrySchema>;

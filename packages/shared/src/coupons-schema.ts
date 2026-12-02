import { z } from 'zod';
import { COUPON_DISCOUNT_TYPES, isValidCouponCode, normalizeCouponCode } from './coupons';
import { PAYMENT_MONTHS } from './payments';
import { REQUESTABLE_PLANS } from './plans';

export const couponCodeSchema = z
  .string()
  .trim()
  .min(3)
  .max(40)
  .transform(normalizeCouponCode)
  .refine(isValidCouponCode, { message: 'Use 3–32 letters, digits, hyphens, or underscores' });

export const couponDiscountTypeSchema = z.enum(COUPON_DISCOUNT_TYPES);

export const createCouponBodySchema = z
  .object({
    code: couponCodeSchema,
    description: z.string().trim().max(240).nullable().optional(),
    discountType: couponDiscountTypeSchema,
    discountValue: z.number().positive().max(100_000),
    allowedPlans: z.array(z.enum(REQUESTABLE_PLANS)).max(10).default([]),
    minMonths: z
      .number()
      .int()
      .refine((m): m is (typeof PAYMENT_MONTHS)[number] => (PAYMENT_MONTHS as readonly number[]).includes(m), {
        message: 'Choose 1, 3, 6, or 12 months',
      })
      .default(1),
    maxRedemptions: z.number().int().min(1).max(1_000_000).nullable().optional(),
    maxPerWorkspace: z.number().int().min(1).max(1_000).nullable().default(1),
    firstPurchaseOnly: z.boolean().default(false),
    allowOnSale: z.boolean().default(true),
    startsAt: z.iso.datetime().nullable().optional(),
    expiresAt: z.iso.datetime().nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    if (val.discountType === 'percent' && (val.discountValue < 1 || val.discountValue > 100 || !Number.isInteger(val.discountValue))) {
      ctx.addIssue({ code: 'custom', path: ['discountValue'], message: 'Percentage discount must be a whole number from 1 to 100' });
    }
    if (val.startsAt && val.expiresAt && new Date(val.expiresAt).getTime() <= new Date(val.startsAt).getTime()) {
      ctx.addIssue({ code: 'custom', path: ['expiresAt'], message: 'Expiry date must be after the start date' });
    }
  });

export const updateCouponBodySchema = z
  .object({
    description: z.string().trim().max(240).nullable().optional(),
    allowedPlans: z.array(z.enum(REQUESTABLE_PLANS)).max(10).optional(),
    minMonths: z
      .number()
      .int()
      .refine((m): m is (typeof PAYMENT_MONTHS)[number] => (PAYMENT_MONTHS as readonly number[]).includes(m), {
        message: 'Choose 1, 3, 6, or 12 months',
      })
      .optional(),
    maxRedemptions: z.number().int().min(1).max(1_000_000).nullable().optional(),
    maxPerWorkspace: z.number().int().min(1).max(1_000).nullable().optional(),
    firstPurchaseOnly: z.boolean().optional(),
    allowOnSale: z.boolean().optional(),
    startsAt: z.iso.datetime().nullable().optional(),
    expiresAt: z.iso.datetime().nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.startsAt && val.expiresAt && new Date(val.expiresAt).getTime() <= new Date(val.startsAt).getTime()) {
      ctx.addIssue({ code: 'custom', path: ['expiresAt'], message: 'Expiry date must be after the start date' });
    }
  });

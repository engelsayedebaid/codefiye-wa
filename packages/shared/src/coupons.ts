import { planPriceEgp } from './payments';
import { roundMoney } from './plan-pricing';

/**
 * Discount coupons for plan subscriptions (Zod-free so the dashboard bundle can import it directly).
 *
 * All pricing authority lives on the server: the dashboard uses these helpers for instant UI previews
 * and formatting, while every payment/request endpoint re-evaluates the coupon inside a DB lock.
 */

export const COUPON_DISCOUNT_TYPES = ['percent', 'fixed_usd'] as const;
export type CouponDiscountType = (typeof COUPON_DISCOUNT_TYPES)[number];

export const COUPON_REDEMPTION_STATUSES = ['reserved', 'redeemed', 'released'] as const;
export type CouponRedemptionStatus = (typeof COUPON_REDEMPTION_STATUSES)[number];

export const COUPON_REJECTION_CODES = [
  'invalid_code',
  'not_found',
  'disabled',
  'not_started',
  'expired',
  'plan_not_allowed',
  'min_months',
  'sale_excluded',
  'exhausted',
  'workspace_limit',
  'first_purchase_only',
  'not_applicable',
] as const;
export type CouponRejectionCode = (typeof COUPON_REJECTION_CODES)[number];

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;

/** Uppercases, strips whitespace, and keeps `[A-Z0-9_-]` so ` launch 30 ` becomes `LAUNCH30`. */
export function normalizeCouponCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/[^A-Z0-9_-]/g, '');
}

export function isValidCouponCode(code: string): boolean {
  return CODE_RE.test(code);
}

/** Generates a readable promo code such as `WA-K8M4X2` for the admin editor. */
export function generateCouponCode(prefix = 'WA', length = 6): string {
  let body = '';
  for (let i = 0; i < length; i++) {
    body += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return prefix ? `${prefix.toUpperCase()}-${body}` : body;
}

/** Converts a human value (`30` for 30%, `7.5` for $7.50) to an exact integer stored in Postgres. */
export function toDiscountBasis(type: CouponDiscountType, value: number): number {
  return type === 'percent' ? Math.round(value) : Math.round(value * 100);
}

/** Converts the integer stored in Postgres back to a human number (`30` for 30%, `7.5` for $7.50). */
export function fromDiscountBasis(type: CouponDiscountType, basis: number): number {
  return type === 'percent' ? basis : roundMoney(basis / 100);
}

export type CouponQuote = {
  code: string;
  discountType: CouponDiscountType;
  discountValue: number;
  /** Listed total before the coupon (USD, across `months`). */
  subtotalUsd: number;
  /** Discount granted by the coupon (USD). */
  discountUsd: number;
  /** Final USD total after the coupon (`>= 0`). */
  finalUsd: number;
  /** Listed total in EGP before the coupon (`null` when no EGP rate is active). */
  subtotalEgp: number | null;
  /** Discount in EGP (`subtotalEgp - finalEgp`, so the invoice rows always sum cleanly). */
  discountEgp: number | null;
  /** Final EGP charged (`0` = 100% free; at least `1` EGP when `finalUsd > 0`). */
  finalEgp: number | null;
  /** Whole-percent savings badge (`1..100`). */
  effectivePercent: number;
  /** True when the coupon covers 100% of the plan cost (`finalUsd === 0`). */
  free: boolean;
};

/**
 * Computes the exact USD and EGP breakdown of applying a coupon to a plan's listed monthly price.
 * Returns `null` when the plan is already free/custom-priced (`priceUsd === null || priceUsd <= 0`).
 */
export function computeCouponQuote(input: {
  code: string;
  discountType: CouponDiscountType;
  discountValue: number;
  monthlyPriceUsd: number | null;
  months: number;
  egpPerUsd: number;
}): CouponQuote | null {
  const { code, discountType, discountValue, monthlyPriceUsd, months, egpPerUsd } = input;
  if (monthlyPriceUsd === null || monthlyPriceUsd <= 0 || months < 1) return null;

  const subtotalUsd = roundMoney(monthlyPriceUsd * months);
  const rawDiscountUsd =
    discountType === 'percent'
      ? discountValue >= 100
        ? subtotalUsd
        : roundMoney(subtotalUsd * (Math.min(100, Math.max(0, discountValue)) / 100))
      : roundMoney(Math.min(subtotalUsd, Math.max(0, discountValue)));

  const discountUsd = Math.min(subtotalUsd, Math.max(0, rawDiscountUsd));
  const finalUsd = roundMoney(Math.max(0, subtotalUsd - discountUsd));
  const free = finalUsd <= 0;

  const subtotalEgp = egpPerUsd > 0 ? planPriceEgp(monthlyPriceUsd, months, egpPerUsd) : null;
  let finalEgp: number | null = null;
  let discountEgp: number | null = null;
  if (subtotalEgp !== null && egpPerUsd > 0) {
    if (free) {
      finalEgp = 0;
      discountEgp = subtotalEgp;
    } else {
      const rawFinalEgp = Math.round(finalUsd * egpPerUsd);
      // Never round a partial discount down to 0 EGP or up to full price when discountUsd > 0.
      finalEgp = Math.max(1, Math.min(Math.max(1, subtotalEgp - 1), rawFinalEgp));
      discountEgp = Math.max(0, subtotalEgp - finalEgp);
    }
  }

  const effectivePercent = free
    ? 100
    : subtotalUsd > 0
      ? Math.max(1, Math.min(99, Math.round((discountUsd / subtotalUsd) * 100)))
      : 0;

  return {
    code,
    discountType,
    discountValue,
    subtotalUsd,
    discountUsd,
    finalUsd: free ? 0 : finalUsd,
    subtotalEgp,
    discountEgp,
    finalEgp,
    effectivePercent,
    free,
  };
}

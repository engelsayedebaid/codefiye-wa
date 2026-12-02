import { describe, expect, it } from 'vitest';
import {
  computeCouponQuote,
  fromDiscountBasis,
  generateCouponCode,
  isValidCouponCode,
  normalizeCouponCode,
  toDiscountBasis,
} from '../src/coupons';

describe('coupons shared logic', () => {
  it('normalizes and validates coupon codes', () => {
    expect(normalizeCouponCode('  launch 30! ')).toBe('LAUNCH30');
    expect(isValidCouponCode('LAUNCH30')).toBe(true);
    expect(isValidCouponCode('WA-VIP_2026')).toBe(true);
    expect(isValidCouponCode('AB')).toBe(false);
    expect(isValidCouponCode(generateCouponCode('WA', 6))).toBe(true);
  });

  it('converts percent and fixed USD discounts cleanly to integer basis', () => {
    expect(toDiscountBasis('percent', 30)).toBe(30);
    expect(fromDiscountBasis('percent', 30)).toBe(30);
    expect(toDiscountBasis('fixed_usd', 7.5)).toBe(750);
    expect(fromDiscountBasis('fixed_usd', 750)).toBe(7.5);
  });

  it('computes exact percentage and fixed USD quotes where EGP rows sum cleanly', () => {
    const pct = computeCouponQuote({
      code: 'SAVE30',
      discountType: 'percent',
      discountValue: 30,
      monthlyPriceUsd: 15,
      months: 3,
      egpPerUsd: 50,
    });
    expect(pct).toEqual({
      code: 'SAVE30',
      discountType: 'percent',
      discountValue: 30,
      subtotalUsd: 45,
      discountUsd: 13.5,
      finalUsd: 31.5,
      subtotalEgp: 2250,
      discountEgp: 675,
      finalEgp: 1575,
      effectivePercent: 30,
      free: false,
    });

    const free = computeCouponQuote({
      code: 'GIFT100',
      discountType: 'percent',
      discountValue: 100,
      monthlyPriceUsd: 15,
      months: 1,
      egpPerUsd: 50,
    });
    expect(free?.free).toBe(true);
    expect(free?.finalUsd).toBe(0);
    expect(free?.finalEgp).toBe(0);
    expect(free?.discountEgp).toBe(750);
  });
});

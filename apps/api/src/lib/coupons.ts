import { couponRedemptions, eq, type Sql, type TxSql } from '@wa/db';
import {
  computeCouponQuote,
  type CouponDiscountType,
  type CouponQuote,
  type CouponRejectionCode,
  discountPercent,
  fromDiscountBasis,
  isCustomerPlan,
  isValidCouponCode,
  listedPriceUsd,
  normalizeCouponCode,
  type PlanPricing,
} from '@wa/shared';
import { unprocessable } from './errors';
import type { Tx } from './plans';

type Query = Sql | TxSql;

export type CouponRow = {
  id: string;
  code: string;
  description: string | null;
  discount_type: CouponDiscountType;
  discount_basis: number;
  allowed_plans: string[];
  min_months: number;
  max_redemptions: number | null;
  max_per_workspace: number | null;
  first_purchase_only: boolean;
  allow_on_sale: boolean;
  starts_at: Date | null;
  expires_at: Date | null;
  enabled: boolean;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
};

/** Online checkouts hold a coupon reservation for 25 minutes unless settled or failed earlier. */
const ONLINE_RESERVATION_MINUTES = 25;

function rejectCoupon(code: CouponRejectionCode, message: string, details?: Record<string, unknown>): never {
  throw unprocessable(message, { couponCode: [message] }, { code: `coupon_${code}`, details });
}

/** Releases stale online reservations or reservations tied to failed/rejected/cancelled rows. */
export async function releaseStaleCouponReservations(q: Query, couponId?: string, releasePendingOnlineForWorkspace?: string) {
  await q`
    update coupon_redemptions r
    set status = 'released'
    where r.status = 'reserved'
      ${couponId ? q`and r.coupon_id = ${couponId}` : q``}
      and (
        (r.expires_at is not null and r.expires_at <= now())
        or (
          r.payment_id is not null and (
            exists (select 1 from payments p where p.id = r.payment_id and p.status in ('failed', 'refunded'))
            ${
              releasePendingOnlineForWorkspace
                ? q`or (r.workspace_id = ${releasePendingOnlineForWorkspace} and exists (select 1 from payments p where p.id = r.payment_id and p.status = 'pending'))`
                : q``
            }
          )
        )
        or (
          r.plan_request_id is not null
          and exists (select 1 from plan_requests pr where pr.id = r.plan_request_id and pr.status in ('rejected', 'cancelled'))
        )
      )`;
}

export type EvaluatedCoupon = {
  coupon: CouponRow;
  quote: CouponQuote;
};

/**
 * Validates `rawCode` against the coupon's rules, time window, plan/duration eligibility, and
 * usage quotas, returning the exact USD/EGP quote. Pass `lock: true` inside a write transaction.
 */
export async function evaluateCouponSql(
  q: Query,
  input: {
    rawCode: string;
    workspaceId: string;
    planId: string;
    months: number;
    pricing: PlanPricing;
    egpPerUsd: number;
    lock?: boolean;
  },
): Promise<EvaluatedCoupon> {
  const code = normalizeCouponCode(input.rawCode);
  if (!isValidCouponCode(code)) rejectCoupon('invalid_code', 'Enter a valid coupon code');

  const [coupon] = input.lock
    ? await q<CouponRow[]>`select * from coupons where code = ${code} for update`
    : await q<CouponRow[]>`select * from coupons where code = ${code}`;

  if (!coupon) rejectCoupon('not_found', 'This coupon code is not valid');
  if (!coupon.enabled) rejectCoupon('disabled', 'This coupon is no longer active');

  const now = Date.now();
  if (coupon.starts_at && new Date(coupon.starts_at).getTime() > now) {
    rejectCoupon('not_started', 'This coupon is not active yet');
  }
  if (coupon.expires_at && new Date(coupon.expires_at).getTime() <= now) {
    rejectCoupon('expired', 'This coupon has expired');
  }

  if (coupon.allowed_plans.length > 0 && !coupon.allowed_plans.includes(input.planId)) {
    rejectCoupon('plan_not_allowed', 'This coupon does not apply to the selected plan');
  }

  if (input.months < coupon.min_months) {
    rejectCoupon('min_months', `This coupon requires at least ${coupon.min_months} months`, { minMonths: coupon.min_months });
  }

  if (!coupon.allow_on_sale && isCustomerPlan(input.planId)) {
    const offer = input.pricing.plans[input.planId];
    if (discountPercent(offer.priceUsd, offer.compareAtUsd) !== null) {
      rejectCoupon('sale_excluded', 'This coupon cannot be combined with an active plan discount');
    }
  }

  if (coupon.first_purchase_only) {
    const [prior] = await q<{ used: boolean }[]>`
      select (
        exists (select 1 from workspaces w where w.id = ${input.workspaceId} and w.plan_id <> 'trial')
        or exists (select 1 from plan_requests pr where pr.workspace_id = ${input.workspaceId} and pr.status = 'approved')
      ) as used`;
    if (prior?.used) {
      rejectCoupon('first_purchase_only', 'This coupon is only valid for your first subscription');
    }
  }

  // Clean up expired/abandoned reservations before counting active usage.
  await releaseStaleCouponReservations(q, coupon.id, input.lock ? input.workspaceId : undefined);

  const [counts] = await q<{ total: number; ws: number }[]>`
    select
      count(*) filter (where status in ('redeemed', 'reserved'))::int as total,
      count(*) filter (
        where workspace_id = ${input.workspaceId}
          and (
            status = 'redeemed'
            or (status = 'reserved' and (payment_id is null or not ${Boolean(input.lock)}))
          )
      )::int as ws
    from coupon_redemptions
    where coupon_id = ${coupon.id}
      and (
        status = 'redeemed'
        or (status = 'reserved' and (expires_at is null or expires_at > now()))
      )`;

  if (coupon.max_redemptions !== null && (counts?.total ?? 0) >= coupon.max_redemptions) {
    rejectCoupon('exhausted', 'This coupon has reached its maximum redemptions');
  }
  if (coupon.max_per_workspace !== null && (counts?.ws ?? 0) >= coupon.max_per_workspace) {
    rejectCoupon('workspace_limit', 'Your workspace has already used this coupon');
  }

  const monthlyPriceUsd = listedPriceUsd(input.planId, input.pricing);
  const discountValue = fromDiscountBasis(coupon.discount_type, coupon.discount_basis);
  const quote = computeCouponQuote({
    code: coupon.code,
    discountType: coupon.discount_type,
    discountValue,
    monthlyPriceUsd,
    months: input.months,
    egpPerUsd: input.egpPerUsd,
  });
  if (!quote) rejectCoupon('not_applicable', 'This coupon cannot be applied to this plan');

  return { coupon, quote };
}

/** Records a 25-minute coupon reservation tied to a newly opened online `payments` row. */
export async function insertPaymentCouponReservation(
  tx: TxSql,
  input: {
    couponId: string;
    workspaceId: string;
    userId: string | null;
    planId: string;
    months: number;
    quote: CouponQuote;
    paymentId: string;
  },
) {
  await tx`
    insert into coupon_redemptions (
      coupon_id, workspace_id, user_id, plan_id, months,
      subtotal_usd_cents, discount_usd_cents, subtotal_egp, discount_egp, final_egp,
      status, payment_id, expires_at
    ) values (
      ${input.couponId}, ${input.workspaceId}, ${input.userId}, ${input.planId}, ${input.months},
      ${Math.round(input.quote.subtotalUsd * 100)}, ${Math.round(input.quote.discountUsd * 100)},
      ${input.quote.subtotalEgp}, ${input.quote.discountEgp}, ${input.quote.finalEgp},
      'reserved', ${input.paymentId}, now() + make_interval(mins => ${ONLINE_RESERVATION_MINUTES})
    )`;
}

/** Records a coupon reservation tied to a manual `plan_requests` row (held until admin decision). */
export async function insertRequestCouponReservation(
  tx: TxSql,
  input: {
    couponId: string;
    workspaceId: string;
    userId: string | null;
    planId: string;
    months: number;
    quote: CouponQuote;
    planRequestId: string;
  },
) {
  await tx`
    insert into coupon_redemptions (
      coupon_id, workspace_id, user_id, plan_id, months,
      subtotal_usd_cents, discount_usd_cents, subtotal_egp, discount_egp, final_egp,
      status, plan_request_id
    ) values (
      ${input.couponId}, ${input.workspaceId}, ${input.userId}, ${input.planId}, ${input.months},
      ${Math.round(input.quote.subtotalUsd * 100)}, ${Math.round(input.quote.discountUsd * 100)},
      ${input.quote.subtotalEgp}, ${input.quote.discountEgp}, ${input.quote.finalEgp},
      'reserved', ${input.planRequestId}
    )`;
}

/** Settles a coupon reservation when an online payment succeeds (`activatePaidPayment`). */
export async function settleCouponForPaidPayment(tx: Tx, paymentId: string, planRequestId: string) {
  await tx
    .update(couponRedemptions)
    .set({ status: 'redeemed', planRequestId, redeemedAt: new Date(), expiresAt: null })
    .where(eq(couponRedemptions.paymentId, paymentId));
}

/** Releases a coupon reservation when an online payment fails or is refunded. */
export async function releaseCouponForPayment(tx: Tx, paymentId: string) {
  await tx
    .update(couponRedemptions)
    .set({ status: 'released', expiresAt: null })
    .where(eq(couponRedemptions.paymentId, paymentId));
}

/** Confirms or releases a coupon reservation when an admin decides on a manual `plan_requests` row. */
export async function settleCouponForPlanRequest(tx: Tx, planRequestId: string, approved: boolean) {
  await tx
    .update(couponRedemptions)
    .set(approved ? { status: 'redeemed', redeemedAt: new Date() } : { status: 'released' })
    .where(eq(couponRedemptions.planRequestId, planRequestId));
}

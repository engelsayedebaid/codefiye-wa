import { PG_ERRORS, pgError } from '@wa/db';
import {
  COUPON_DISCOUNT_TYPES,
  COUPON_REDEMPTION_STATUSES,
  type CouponDiscountType,
  type CouponRedemptionStatus,
  createCouponBodySchema,
  fromDiscountBasis,
  ok,
  paymentMonthsSchema,
  REQUESTABLE_PLANS,
  roundMoney,
  successSchema,
  toDiscountBasis,
  TRIAL_DAYS,
  updateCouponBodySchema,
} from '@wa/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Deps } from '../deps';
import { audit } from '../lib/audit';
import { requireAdmin, requirePat } from '../lib/auth';
import { type CouponRow, evaluateCouponSql } from '../lib/coupons';
import { getEgpQuote } from '../lib/currency';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { getPlanPricing } from '../lib/plan-pricing';
import { addMonths } from '../lib/plans';

const couponQuoteDto = z.object({
  code: z.string(),
  discountType: z.enum(COUPON_DISCOUNT_TYPES),
  discountValue: z.number(),
  subtotalUsd: z.number(),
  discountUsd: z.number(),
  finalUsd: z.number(),
  subtotalEgp: z.number().nullable(),
  discountEgp: z.number().nullable(),
  finalEgp: z.number().nullable(),
  effectivePercent: z.number(),
  free: z.boolean(),
});

const adminSchemaBase = { tags: ['Admin'], hide: true };

type CouponWithStatsRow = CouponRow & {
  redeemed_count: number;
  reserved_count: number;
  total_discount_usd_cents: number;
  total_discount_egp: number;
};

function computeCouponState(c: CouponWithStatsRow): 'active' | 'disabled' | 'scheduled' | 'expired' | 'exhausted' {
  if (!c.enabled) return 'disabled';
  const now = Date.now();
  if (c.starts_at && new Date(c.starts_at).getTime() > now) return 'scheduled';
  if (c.expires_at && new Date(c.expires_at).getTime() <= now) return 'expired';
  if (c.max_redemptions !== null && c.redeemed_count >= c.max_redemptions) return 'exhausted';
  return 'active';
}

function toAdminCouponDto(c: CouponWithStatsRow) {
  return {
    id: c.id,
    code: c.code,
    description: c.description,
    discountType: c.discount_type,
    discountValue: fromDiscountBasis(c.discount_type, c.discount_basis),
    allowedPlans: c.allowed_plans ?? [],
    minMonths: c.min_months,
    maxRedemptions: c.max_redemptions,
    maxPerWorkspace: c.max_per_workspace,
    firstPurchaseOnly: c.first_purchase_only,
    allowOnSale: c.allow_on_sale,
    startsAt: c.starts_at ? new Date(c.starts_at).toISOString() : null,
    expiresAt: c.expires_at ? new Date(c.expires_at).toISOString() : null,
    enabled: c.enabled,
    state: computeCouponState(c),
    redeemedCount: c.redeemed_count,
    reservedCount: c.reserved_count,
    totalDiscountUsd: roundMoney((c.total_discount_usd_cents ?? 0) / 100),
    totalDiscountEgp: c.total_discount_egp ?? 0,
    createdAt: new Date(c.created_at).toISOString(),
    updatedAt: new Date(c.updated_at).toISOString(),
  };
}

export function couponRoutes({ sql, auth, throttle }: Deps): FastifyPluginAsyncZod {
  async function loadCouponWithStats(id: string) {
    const [row] = await sql<CouponWithStatsRow[]>`
      select c.*,
        count(r.id) filter (where r.status = 'redeemed')::int as redeemed_count,
        count(r.id) filter (where r.status = 'reserved' and (r.expires_at is null or r.expires_at > now()))::int as reserved_count,
        coalesce(sum(r.discount_usd_cents) filter (where r.status = 'redeemed'), 0)::int as total_discount_usd_cents,
        coalesce(sum(r.discount_egp) filter (where r.status = 'redeemed'), 0)::int as total_discount_egp
      from coupons c
      left join coupon_redemptions r on r.coupon_id = c.id
      where c.id = ${id}
      group by c.id`;
    if (!row) throw notFound('Coupon not found', 'coupon_not_found');
    return row;
  }

  return async (app) => {
    // --- Customer endpoints ----------------------------------------------------------------------

    app.post(
      '/coupons/preview',
      {
        schema: {
          tags: ['Account'],
          summary: 'Validate a discount coupon and calculate the exact checkout breakdown',
          body: z.object({
            code: z.string().trim().min(1).max(40),
            planId: z.enum(REQUESTABLE_PLANS),
            months: paymentMonthsSchema.default(1),
          }),
          response: { 200: successSchema(z.object({ coupon: couponQuoteDto })) },
        },
      },
      async (req) => {
        requirePat(req);
        await throttle.consume(
          [
            { key: `cpn:ws:${req.auth.workspaceId}`, limit: 30, windowSec: 600 },
            { key: `cpn:ip:${req.ip}`, limit: 40, windowSec: 600 },
          ],
          'Too many coupon attempts. Try again in a few minutes.',
        );

        const [quoteRate, pricing] = await Promise.all([
          getEgpQuote(sql, (err) => req.log.warn({ err }, 'exchange rates refresh failed')),
          getPlanPricing(sql),
        ]);
        const { quote } = await evaluateCouponSql(sql, {
          rawCode: req.body.code,
          workspaceId: req.auth.workspaceId,
          planId: req.body.planId,
          months: req.body.months,
          pricing,
          egpPerUsd: quoteRate.effective,
          lock: false,
        });
        return ok({ coupon: quote });
      },
    );

    app.post(
      '/payments/coupon-redeem',
      {
        schema: {
          tags: ['Account'],
          summary: 'Redeem a 100% discount coupon to activate a plan immediately',
          body: z.object({
            couponCode: z.string().trim().min(1).max(40),
            planId: z.enum(REQUESTABLE_PLANS),
            months: paymentMonthsSchema.default(1),
          }),
          response: {
            201: successSchema(
              z.object({
                activated: z.literal(true),
                planId: z.string(),
                months: z.number(),
                couponCode: z.string(),
                expiresAt: z.string().nullable(),
              }),
            ),
          },
        },
      },
      async (req, reply) => {
        requirePat(req);
        if (!req.auth.isAdmin && !req.auth.phoneVerified) {
          throw forbidden('Verify your phone number before activating a plan', 'phone_unverified');
        }
        await throttle.consume(
          [
            { key: `cpn:redeem:ws:${req.auth.workspaceId}`, limit: 10, windowSec: 3600 },
            { key: `cpn:redeem:ip:${req.ip}`, limit: 15, windowSec: 3600 },
          ],
          'Too many redemption attempts. Try again later.',
        );

        const { couponCode, planId, months } = req.body;
        const [quoteRate, pricing] = await Promise.all([
          getEgpQuote(sql, (err) => req.log.warn({ err }, 'exchange rates refresh failed')),
          getPlanPricing(sql),
        ]);
        const workspaceId = req.auth.workspaceId;

        const result = await sql.begin(async (tx) => {
          const [ws] = await tx<{ id: string; name: string; plan_id: string; plan_expires_at: Date | null }[]>`
            select id, name, plan_id, plan_expires_at from workspaces where id = ${workspaceId} for update`;
          if (!ws) throw notFound('Workspace not found');

          const { coupon, quote } = await evaluateCouponSql(tx, {
            rawCode: couponCode,
            workspaceId,
            planId,
            months,
            pricing,
            egpPerUsd: quoteRate.effective,
            lock: true,
          });
          if (!quote.free) {
            throw unprocessable(
              'This coupon reduces the price but does not make the plan 100% free. Complete payment for the remaining balance.',
              { couponCode: ['Partial discount requires payment'] },
              { code: 'coupon_not_free' },
            );
          }

          // Cancel any open manual request and release its coupon hold, if any.
          const cancelled = await tx<{ id: string }[]>`
            update plan_requests set status = 'cancelled', decided_at = now()
            where workspace_id = ${workspaceId} and status = 'pending'
            returning id`;
          if (cancelled.length > 0) {
            await tx`
              update coupon_redemptions set status = 'released'
              where plan_request_id = any(${cancelled.map((r) => r.id)}::uuid[]) and status = 'reserved'`;
          }

          const now = new Date();
          const nextExpiresAt =
            planId === ('trial' as string)
              ? null
              : addMonths(ws.plan_id === planId && ws.plan_expires_at && new Date(ws.plan_expires_at) > now ? new Date(ws.plan_expires_at) : now, months);
          const nextTrialEndsAt = planId === ('trial' as string) ? new Date(now.getTime() + TRIAL_DAYS * 86_400_000) : undefined;

          if (nextTrialEndsAt) {
            await tx`update workspaces set plan_id = ${planId}, trial_ends_at = ${nextTrialEndsAt}, plan_expires_at = null where id = ${workspaceId}`;
          } else {
            await tx`update workspaces set plan_id = ${planId}, plan_expires_at = ${nextExpiresAt} where id = ${workspaceId}`;
          }

          const [request] = await tx<{ id: string }[]>`
            insert into plan_requests (
              workspace_id, plan_id, months, status, coupon_id, coupon_code,
              coupon_discount_usd_cents, coupon_discount_egp, admin_note, decided_at
            ) values (
              ${workspaceId}, ${planId}, ${months}, 'approved', ${coupon.id}, ${coupon.code},
              ${Math.round(quote.discountUsd * 100)}, ${quote.discountEgp},
              ${`100% Coupon (${coupon.code})`}, now()
            )
            returning id`;

          await tx`
            insert into coupon_redemptions (
              coupon_id, workspace_id, user_id, plan_id, months,
              subtotal_usd_cents, discount_usd_cents, subtotal_egp, discount_egp, final_egp,
              status, plan_request_id, redeemed_at
            ) values (
              ${coupon.id}, ${workspaceId}, ${req.auth.userId}, ${planId}, ${months},
              ${Math.round(quote.subtotalUsd * 100)}, ${Math.round(quote.discountUsd * 100)},
              ${quote.subtotalEgp}, ${quote.discountEgp}, 0,
              'redeemed', ${request!.id}, now()
            )`;

          await tx`
            insert into audit_logs (actor_id, actor_email, action, target_type, target_id, target_label, details, ip)
            values (
              ${req.auth.userId}, null, 'coupon.redeem_free', 'workspace', ${workspaceId}, ${ws.name},
              ${tx.json({ couponCode: coupon.code, planId, months, discountUsd: quote.discountUsd, expiresAt: nextExpiresAt?.toISOString() ?? null } as never)},
              ${req.ip}
            )`;

          return { couponCode: coupon.code, expiresAt: nextExpiresAt?.toISOString() ?? null };
        });

        await auth.revoke({ workspaceIds: [workspaceId] });
        reply.code(201);
        return ok({ activated: true as const, planId, months, couponCode: result.couponCode, expiresAt: result.expiresAt });
      },
    );

    // --- Admin endpoints -------------------------------------------------------------------------

    app.get('/admin/coupons', { schema: { ...adminSchemaBase, summary: 'List discount coupons with redemption totals' } }, async (req) => {
      requireAdmin(req);
      const rows = await sql<CouponWithStatsRow[]>`
        select c.*,
          count(r.id) filter (where r.status = 'redeemed')::int as redeemed_count,
          count(r.id) filter (where r.status = 'reserved' and (r.expires_at is null or r.expires_at > now()))::int as reserved_count,
          coalesce(sum(r.discount_usd_cents) filter (where r.status = 'redeemed'), 0)::int as total_discount_usd_cents,
          coalesce(sum(r.discount_egp) filter (where r.status = 'redeemed'), 0)::int as total_discount_egp
        from coupons c
        left join coupon_redemptions r on r.coupon_id = c.id
        group by c.id
        order by c.created_at desc
        limit 250`;
      return ok(rows.map(toAdminCouponDto));
    });

    app.post(
      '/admin/coupons',
      { schema: { ...adminSchemaBase, summary: 'Create a discount coupon', body: createCouponBodySchema } },
      async (req, reply) => {
        requireAdmin(req);
        const b = req.body;
        const basis = toDiscountBasis(b.discountType as CouponDiscountType, b.discountValue);
        const created = await sql<{ id: string }[]>`
          insert into coupons (
            code, description, discount_type, discount_basis, allowed_plans, min_months,
            max_redemptions, max_per_workspace, first_purchase_only, allow_on_sale,
            starts_at, expires_at, enabled, created_by
          ) values (
            ${b.code}, ${b.description ?? null}, ${b.discountType}, ${basis},
            ${b.allowedPlans}, ${b.minMonths}, ${b.maxRedemptions ?? null}, ${b.maxPerWorkspace ?? null},
            ${b.firstPurchaseOnly}, ${b.allowOnSale},
            ${b.startsAt ? new Date(b.startsAt) : null}, ${b.expiresAt ? new Date(b.expiresAt) : null},
            ${b.enabled}, ${req.auth.userId}
          )
          returning id`.catch((err) => {
          if (pgError(err)?.code === PG_ERRORS.uniqueViolation) {
            throw conflict(`A coupon with code ${b.code} already exists`, 'duplicate_coupon');
          }
          throw err;
        });

        const row = await loadCouponWithStats(created[0]!.id);
        await audit(sql, req, {
          action: 'coupon.create',
          targetType: 'coupon',
          targetId: row.id,
          targetLabel: row.code,
          details: { discountType: row.discount_type, discountValue: b.discountValue, maxRedemptions: row.max_redemptions },
        });
        reply.code(201);
        return ok(toAdminCouponDto(row));
      },
    );

    app.patch(
      '/admin/coupons/:id',
      {
        schema: {
          ...adminSchemaBase,
          summary: 'Update a discount coupon',
          params: z.object({ id: z.uuid() }),
          body: updateCouponBodySchema,
        },
      },
      async (req) => {
        requireAdmin(req);
        const current = await loadCouponWithStats(req.params.id);
        const b = req.body;
        const nextStartsAt = b.startsAt === undefined ? current.starts_at : b.startsAt ? new Date(b.startsAt) : null;
        const nextExpiresAt = b.expiresAt === undefined ? current.expires_at : b.expiresAt ? new Date(b.expiresAt) : null;
        if (nextStartsAt && nextExpiresAt && nextExpiresAt.getTime() <= nextStartsAt.getTime()) {
          throw unprocessable('Expiry date must be after the start date', { expiresAt: ['Must be after start date'] });
        }

        await sql`
          update coupons set
            description = ${b.description === undefined ? current.description : b.description},
            allowed_plans = ${b.allowedPlans === undefined ? current.allowed_plans : b.allowedPlans},
            min_months = ${b.minMonths === undefined ? current.min_months : b.minMonths},
            max_redemptions = ${b.maxRedemptions === undefined ? current.max_redemptions : b.maxRedemptions},
            max_per_workspace = ${b.maxPerWorkspace === undefined ? current.max_per_workspace : b.maxPerWorkspace},
            first_purchase_only = ${b.firstPurchaseOnly === undefined ? current.first_purchase_only : b.firstPurchaseOnly},
            allow_on_sale = ${b.allowOnSale === undefined ? current.allow_on_sale : b.allowOnSale},
            starts_at = ${nextStartsAt},
            expires_at = ${nextExpiresAt},
            enabled = ${b.enabled === undefined ? current.enabled : b.enabled},
            updated_at = now()
          where id = ${current.id}`;

        const updated = await loadCouponWithStats(current.id);
        await audit(sql, req, {
          action: 'coupon.update',
          targetType: 'coupon',
          targetId: updated.id,
          targetLabel: updated.code,
          details: { enabled: updated.enabled, maxRedemptions: updated.max_redemptions, expiresAt: updated.expires_at?.toISOString() ?? null },
        });
        return ok(toAdminCouponDto(updated));
      },
    );

    app.delete(
      '/admin/coupons/:id',
      { schema: { ...adminSchemaBase, summary: 'Delete a discount coupon', params: z.object({ id: z.uuid() }) } },
      async (req) => {
        requireAdmin(req);
        const current = await loadCouponWithStats(req.params.id);
        await sql`delete from coupons where id = ${current.id}`;
        await audit(sql, req, {
          action: 'coupon.delete',
          targetType: 'coupon',
          targetId: current.id,
          targetLabel: current.code,
          details: { redeemedCount: current.redeemed_count },
        });
        return ok({ deleted: true });
      },
    );

    app.get(
      '/admin/coupons/:id/redemptions',
      {
        schema: {
          ...adminSchemaBase,
          summary: 'List redemptions of a coupon',
          params: z.object({ id: z.uuid() }),
          response: {
            200: successSchema(
              z.array(
                z.object({
                  id: z.uuid(),
                  status: z.enum(COUPON_REDEMPTION_STATUSES),
                  workspace: z.object({ id: z.uuid(), name: z.string() }),
                  ownerEmail: z.string().nullable(),
                  planId: z.string(),
                  months: z.number(),
                  subtotalUsd: z.number(),
                  discountUsd: z.number(),
                  discountEgp: z.number().nullable(),
                  finalEgp: z.number().nullable(),
                  createdAt: z.string(),
                  redeemedAt: z.string().nullable(),
                }),
              ),
            ),
          },
        },
      },
      async (req) => {
        requireAdmin(req);
        await loadCouponWithStats(req.params.id);
        const rows = await sql<
          {
            id: string;
            status: CouponRedemptionStatus;
            workspace_id: string;
            workspace_name: string;
            owner_email: string | null;
            plan_id: string;
            months: number;
            subtotal_usd_cents: number;
            discount_usd_cents: number;
            discount_egp: number | null;
            final_egp: number | null;
            created_at: Date;
            redeemed_at: Date | null;
          }[]
        >`
          select r.id, r.status, r.workspace_id, w.name as workspace_name, u.email as owner_email,
            r.plan_id, r.months, r.subtotal_usd_cents, r.discount_usd_cents, r.discount_egp, r.final_egp,
            r.created_at, r.redeemed_at
          from coupon_redemptions r
          join workspaces w on w.id = r.workspace_id
          left join users u on u.id = coalesce(r.user_id, w.owner_id)
          where r.coupon_id = ${req.params.id}
          order by r.created_at desc
          limit 100`;
        return ok(
          rows.map((r) => ({
            id: r.id,
            status: r.status,
            workspace: { id: r.workspace_id, name: r.workspace_name },
            ownerEmail: r.owner_email,
            planId: r.plan_id,
            months: r.months,
            subtotalUsd: roundMoney(r.subtotal_usd_cents / 100),
            discountUsd: roundMoney(r.discount_usd_cents / 100),
            discountEgp: r.discount_egp,
            finalEgp: r.final_egp,
            createdAt: new Date(r.created_at).toISOString(),
            redeemedAt: r.redeemed_at ? new Date(r.redeemed_at).toISOString() : null,
          })),
        );
      },
    );
  };
}

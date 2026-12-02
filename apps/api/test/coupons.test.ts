import { apiKeys, createDb, createListener, type Db, runMigrations, type Sql, users, workspaces } from '@wa/db';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { createAuth } from '../src/lib/auth';
import { EventBus } from '../src/lib/events';
import { generateKey } from '../src/lib/keys';
import { createThrottle } from '../src/lib/throttle';
import { WorkerClient } from '../src/lib/workers';

const dbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!dbUrl)('discount coupons (api)', () => {
  let sql: Sql;
  let db: Db;
  let end: () => Promise<unknown>;
  let events: EventBus;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const createdUsers: string[] = [];
  const createdWorkspaces: string[] = [];
  const createdCoupons: string[] = [];

  beforeAll(async () => {
    await runMigrations(dbUrl!);
    ({ sql, db, end } = createDb(dbUrl!, { max: 5 }));
    const logger = pino({ level: 'silent' });
    events = new EventBus({ createListener: () => createListener(dbUrl!), sql, logger });
    await events.start();
    app = await buildApp(
      {
        sql,
        db,
        auth: createAuth(sql),
        events,
        workers: new WorkerClient(sql, 'x'.repeat(16)),
        throttle: createThrottle(sql),
        otp: { key: Buffer.alloc(32, 1), sender: null, dailyLimit: 0 },
        encryptionKey: Buffer.alloc(32, 7),
      },
      { logger, corsOrigins: [], publicUrl: 'http://test' },
    );
  });

  afterAll(async () => {
    await app?.close();
    if (createdCoupons.length) await sql`delete from coupons where id = any(${createdCoupons}::uuid[])`;
    if (createdWorkspaces.length) await sql`delete from workspaces where id = any(${createdWorkspaces}::uuid[])`;
    if (createdUsers.length) await sql`delete from users where id = any(${createdUsers}::uuid[])`;
    await events?.stop();
    await end?.();
  });

  it('creates coupons, enforces plan/duration/workspace caps, and redeems 100% free coupons atomically', async () => {
    const suffix = Date.now().toString(36).toUpperCase();
    const digits = String(Date.now()).slice(-8);

    // Admin user + workspace
    const [adminUser] = await db
      .insert(users)
      .values({ email: `admin-cpn-${suffix}@example.com`, role: 'admin', phone: `+2019${digits}`, phoneVerifiedAt: new Date() })
      .returning();
    createdUsers.push(adminUser!.id);
    const [adminWs] = await db.insert(workspaces).values({ name: 'admin-cpn-ws', ownerId: adminUser!.id, planId: 'unlimited' }).returning();
    createdWorkspaces.push(adminWs!.id);
    const adminKey = generateKey('pat');
    await db.insert(apiKeys).values({ workspaceId: adminWs!.id, name: 'admin', keyHash: adminKey.hash, prefix: adminKey.prefix });

    // Customer user + trial workspace (verified phone)
    const [custUser] = await db
      .insert(users)
      .values({ email: `cust-cpn-${suffix}@example.com`, role: 'user', phone: `+2018${digits}`, phoneVerifiedAt: new Date() })
      .returning();
    createdUsers.push(custUser!.id);
    const [custWs] = await db
      .insert(workspaces)
      .values({ name: 'cust-cpn-ws', ownerId: custUser!.id, planId: 'trial', trialEndsAt: new Date(Date.now() + 86_400_000) })
      .returning();
    createdWorkspaces.push(custWs!.id);
    const custKey = generateKey('pat');
    await db.insert(apiKeys).values({ workspaceId: custWs!.id, name: 'cust', keyHash: custKey.hash, prefix: custKey.prefix });

    // 1. Admin creates a 30% coupon requiring >= 3 months on Pro
    const code30 = `PRO30-${suffix}`;
    const create30 = await app.inject({
      method: 'POST',
      url: '/api/admin/coupons',
      headers: { authorization: `Bearer ${adminKey.key}` },
      payload: {
        code: code30,
        description: 'Pro 3m promo',
        discountType: 'percent',
        discountValue: 30,
        allowedPlans: ['pro'],
        minMonths: 3,
        maxRedemptions: 5,
        maxPerWorkspace: 1,
      },
    });
    expect(create30.statusCode, create30.body).toBe(201);
    createdCoupons.push(create30.json().data.id);

    // Wrong plan -> rejected
    const wrongPlan = await app.inject({
      method: 'POST',
      url: '/api/coupons/preview',
      headers: { authorization: `Bearer ${custKey.key}` },
      payload: { code: code30, planId: 'basic', months: 3 },
    });
    expect(wrongPlan.statusCode).toBe(422);
    expect(wrongPlan.json().code).toBe('coupon_plan_not_allowed');

    // Too few months -> rejected with minMonths detail
    const shortMonths = await app.inject({
      method: 'POST',
      url: '/api/coupons/preview',
      headers: { authorization: `Bearer ${custKey.key}` },
      payload: { code: code30, planId: 'pro', months: 1 },
    });
    expect(shortMonths.statusCode).toBe(422);
    expect(shortMonths.json().code).toBe('coupon_min_months');
    expect(shortMonths.json().details).toMatchObject({ minMonths: 3 });

    // Valid 3-month Pro preview -> 30% off
    const validPreview = await app.inject({
      method: 'POST',
      url: '/api/coupons/preview',
      headers: { authorization: `Bearer ${custKey.key}` },
      payload: { code: code30, planId: 'pro', months: 3 },
    });
    expect(validPreview.statusCode, validPreview.body).toBe(200);
    expect(validPreview.json().data.coupon).toMatchObject({
      code: code30,
      effectivePercent: 30,
      free: false,
    });

    // 2. Admin creates a 100% VIP coupon (maxPerWorkspace = 1)
    const code100 = `VIP100-${suffix}`;
    const create100 = await app.inject({
      method: 'POST',
      url: '/api/admin/coupons',
      headers: { authorization: `Bearer ${adminKey.key}` },
      payload: {
        code: code100,
        discountType: 'percent',
        discountValue: 100,
        maxRedemptions: 2,
        maxPerWorkspace: 1,
      },
    });
    expect(create100.statusCode, create100.body).toBe(201);
    const vipCouponId = create100.json().data.id as string;
    createdCoupons.push(vipCouponId);

    // Customer redeems 100% coupon -> activates Pro immediately!
    const redeemed = await app.inject({
      method: 'POST',
      url: '/api/payments/coupon-redeem',
      headers: { authorization: `Bearer ${custKey.key}` },
      payload: { couponCode: code100, planId: 'pro', months: 1 },
    });
    expect(redeemed.statusCode, redeemed.body).toBe(201);
    expect(redeemed.json().data).toMatchObject({ activated: true, planId: 'pro', months: 1, couponCode: code100 });

    const [updatedWs] = await sql<{ plan_id: string; plan_expires_at: Date | null }[]>`
      select plan_id, plan_expires_at from workspaces where id = ${custWs!.id}`;
    expect(updatedWs!.plan_id).toBe('pro');
    expect(updatedWs!.plan_expires_at).not.toBeNull();

    // Second use by same workspace -> blocked by maxPerWorkspace = 1
    const again = await app.inject({
      method: 'POST',
      url: '/api/coupons/preview',
      headers: { authorization: `Bearer ${custKey.key}` },
      payload: { code: code100, planId: 'pro', months: 1 },
    });
    expect(again.statusCode).toBe(422);
    expect(again.json().code).toBe('coupon_workspace_limit');

    // Admin sees redemption count = 1 and history row
    const redemptions = await app.inject({
      method: 'GET',
      url: `/api/admin/coupons/${vipCouponId}/redemptions`,
      headers: { authorization: `Bearer ${adminKey.key}` },
    });
    expect(redemptions.statusCode).toBe(200);
    expect(redemptions.json().data).toHaveLength(1);
    expect(redemptions.json().data[0]).toMatchObject({ status: 'redeemed', planId: 'pro', finalEgp: 0 });
  });
});

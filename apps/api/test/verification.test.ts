import { apiKeys, consumeInboundVerification, createDb, createListener, type Db, hashVerificationToken, runMigrations, sessions, type Sql, workspaces } from '@wa/db';
import { verificationTokenKey } from '@wa/provider';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { createAuth } from '../src/lib/auth';
import { EventBus } from '../src/lib/events';
import { generateKey } from '../src/lib/keys';
import { createThrottle } from '../src/lib/throttle';
import { WorkerClient } from '../src/lib/workers';

const url = process.env.TEST_DATABASE_URL;
const TOKEN_RE = /^CF-[0-9A-HJKMNP-TV-Z]{10}$/;

type Method = 'GET' | 'POST' | 'PATCH';

describe.skipIf(!url)('inbound verification (api)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let bare: Awaited<ReturnType<typeof buildApp>>;
  let sql: Sql;
  let db: Db;
  let end: () => Promise<unknown>;
  let events: EventBus;
  const ws: Record<'a' | 'b' | 'trial', { id: string; pat: string; sessionId: string }> = {} as never;

  let ip = 1;
  const nextIp = () => `10.66.${ip >> 8}.${ip++ & 255}`;

  const call = (method: Method, path: string, credential?: string, body?: unknown, ipAddress = nextIp()) =>
    app.inject({
      method,
      url: path,
      headers: credential ? { authorization: `Bearer ${credential}` } : {},
      ...(ipAddress ? { remoteAddress: ipAddress } : {}),
      ...(body !== undefined ? { payload: body as object } : {}),
    });

  const createWorkspace = async (name: string, planId: string, trialEndsAt: Date | null, phone: string | null = '+201000000009') => {
    const [w] = await db.insert(workspaces).values({ name, planId, trialEndsAt }).returning();
    const key = generateKey('pat');
    await db.insert(apiKeys).values({ workspaceId: w!.id, name: 'test', keyHash: key.hash, prefix: key.prefix });
    const [s] = await db
      .insert(sessions)
      .values({ workspaceId: w!.id, name: 'Receiver', phone, status: 'connected', desiredState: 'running' })
      .returning();
    return { id: w!.id, pat: key.key, sessionId: s!.id };
  };

  const start = (pat: string, body: Record<string, unknown> = {}) => call('POST', '/api/v1/verification/whatsapp/start', pat, body);

  beforeAll(async () => {
    await runMigrations(url!);
    ({ sql, db, end } = createDb(url!, { max: 5 }));
    const logger = pino({ level: 'silent' });
    events = new EventBus({ createListener: () => createListener(url!), sql, logger });
    await events.start();
    await sql`delete from throttles`;
    const deps = {
      sql,
      db,
      auth: createAuth(sql),
      events,
      workers: new WorkerClient(sql, 'x'.repeat(16)),
      throttle: createThrottle(sql),
      otp: { key: Buffer.alloc(32, 1), sender: null, dailyLimit: 0 },
      encryptionKey: Buffer.alloc(32, 5),
    };
    app = await buildApp(deps, { logger, corsOrigins: [], publicUrl: 'http://test' });
    bare = await buildApp({ ...deps, encryptionKey: null }, { logger, corsOrigins: [], publicUrl: 'http://test' });
    ws.a = await createWorkspace('verify-api-a', 'pro', null);
    ws.b = await createWorkspace('verify-api-b', 'pro', null);
    ws.trial = await createWorkspace('verify-api-trial', 'trial', new Date(Date.now() + 86_400_000));
    for (const w of [ws.a, ws.b, ws.trial]) {
      const res = await call('PATCH', '/api/v1/verification/whatsapp/settings', w.pat, { receiverSessionId: w.sessionId });
      expect(res.statusCode, res.body).toBe(200);
    }
  });

  afterAll(async () => {
    await app.close();
    await bare.close();
    await sql`delete from workspaces where id in (${ws.a.id}, ${ws.b.id}, ${ws.trial.id})`;
    await sql`delete from throttles where key like 'vf:%'`;
    await events.stop();
    await end();
  });

  it('needs a server key to hash tokens', async () => {
    const res = await bare.inject({ method: 'POST', url: '/api/v1/verification/whatsapp/start', headers: { authorization: `Bearer ${ws.a.pat}` }, payload: {} });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('verification_unavailable');
  });

  it('mints a single-use token and a wa.me link, and stores only its hash', async () => {
    const res = await start(ws.a.pat);
    expect(res.statusCode, res.body).toBe(201);
    const data = res.json().data;
    expect(data.status).toBe('pending');
    expect(data.token).toMatch(TOKEN_RE);
    expect(data.message).toBe(`VERIFY ${data.token}`);
    expect(data.whatsappUrl).toBe(`https://wa.me/201000000009?text=${encodeURIComponent(`VERIFY ${data.token}`)}`);
    expect(new Date(data.expiresAt).getTime()).toBeGreaterThan(Date.now());

    // The token itself is nowhere in the database; the row holds an HMAC.
    const rows = await sql<{ n: number }[]>`select count(*)::int as n from whatsapp_verifications where token_hash = ${data.token}`;
    expect(rows[0]!.n).toBe(0);
    const [row] = await sql<{ token_hash: string; status: string }[]>`
      select token_hash, status from whatsapp_verifications where id = ${data.verificationId}`;
    expect(row!.status).toBe('pending');
    expect(row!.token_hash).toMatch(/^[0-9a-f]{64}$/);

    const status = await call('GET', `/api/v1/verification/whatsapp/status/${data.verificationId}`, ws.a.pat);
    expect(status.statusCode, status.body).toBe(200);
    expect(status.json().data).toMatchObject({ status: 'pending', phoneNumber: null, verificationId: data.verificationId });
  });

  it('returns the number WhatsApp reported once the message has arrived', async () => {
    const res = await start(ws.a.pat, { phoneNumber: '+201012345678' });
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().data.verificationId;
    await sql`update whatsapp_verifications set status = 'verified', verified_phone_number = '+201012345678', verified_at = now() where id = ${id}`;
    const status = await call('GET', `/api/v1/verification/whatsapp/status/${id}`, ws.a.pat);
    expect(status.json().data).toMatchObject({ status: 'verified', phoneNumber: '+201012345678', requestedPhoneNumber: '+201012345678' });
  });

  it('cancels a pending request, and refuses to cancel a finished one', async () => {
    const first = await start(ws.a.pat);
    const id = first.json().data.verificationId;
    const cancelled = await call('POST', `/api/v1/verification/whatsapp/cancel/${id}`, ws.a.pat);
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(cancelled.json().data.status).toBe('cancelled');

    const verified = await start(ws.a.pat);
    const vid = verified.json().data.verificationId;
    await sql`update whatsapp_verifications set status = 'verified', verified_at = now() where id = ${vid}`;
    const again = await call('POST', `/api/v1/verification/whatsapp/cancel/${vid}`, ws.a.pat);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('already_verified');
  });

  it('keeps one workspace out of another one', async () => {
    const res = await start(ws.a.pat);
    const id = res.json().data.verificationId;
    const peek = await call('GET', `/api/v1/verification/whatsapp/status/${id}`, ws.b.pat);
    expect(peek.statusCode).toBe(404);
    const cancel = await call('POST', `/api/v1/verification/whatsapp/cancel/${id}`, ws.b.pat);
    expect(cancel.statusCode).toBe(404);
    // A session of another workspace cannot be the receiver.
    const patch = await call('PATCH', '/api/v1/verification/whatsapp/settings', ws.b.pat, { receiverSessionId: ws.a.sessionId });
    expect(patch.statusCode).toBe(404);
    expect(patch.json().code).toBe('session_not_found');
  });

  it('validates the phone number instead of guessing', async () => {
    const res = await start(ws.a.pat, { phoneNumber: '01012345678' });
    expect(res.statusCode).toBe(422);
    expect(res.json().errors.phoneNumber).toBeTruthy();
  });

  it('refuses a receiver that has not connected yet', async () => {
    const w = await createWorkspace('verify-api-nophone', 'pro', null, null);
    try {
      await call('PATCH', '/api/v1/verification/whatsapp/settings', w.pat, { receiverSessionId: w.sessionId });
      const res = await start(w.pat);
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('receiver_not_ready');
    } finally {
      await sql`delete from workspaces where id = ${w.id}`;
    }
  });

  it('refuses when the feature is switched off', async () => {
    const w = await createWorkspace('verify-api-off', 'pro', null);
    try {
      await call('PATCH', '/api/v1/verification/whatsapp/settings', w.pat, { receiverSessionId: w.sessionId, enabled: false });
      const res = await start(w.pat);
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('verification_disabled');
    } finally {
      await sql`delete from workspaces where id = ${w.id}`;
    }
  });

  it('caps the pending requests of a plan', async () => {
    const w = await createWorkspace('verify-api-pending', 'trial', new Date(Date.now() + 86_400_000));
    try {
      await call('PATCH', '/api/v1/verification/whatsapp/settings', w.pat, { receiverSessionId: w.sessionId });
      for (let i = 0; i < 3; i++) {
        const res = await start(w.pat);
        expect(res.statusCode, res.body).toBe(201);
      }
      const res = await start(w.pat);
      expect(res.statusCode).toBe(429);
      expect(res.json().code).toBe('verification_pending_limit');
    } finally {
      await sql`delete from workspaces where id = ${w.id}`;
    }
  });

  it('throttles repeated requests for the same number', async () => {
    // A plan whose pending cap is above the per-number window, so the number throttle is what stops it.
    const w = await createWorkspace('verify-api-phone', 'plus', null);
    const phone = '+201088877766';
    try {
      await call('PATCH', '/api/v1/verification/whatsapp/settings', w.pat, { receiverSessionId: w.sessionId });
      const codes: number[] = [];
      for (let i = 0; i < 11; i++) codes.push((await start(w.pat, { phoneNumber: phone })).statusCode);
      expect(codes.slice(0, 10)).toEqual(Array(10).fill(201));
      expect(codes[10]).toBe(429);
    } finally {
      await sql`delete from workspaces where id = ${w.id}`;
    }
  });

  it('masks numbers in the log and leaves the token out of it', async () => {
    const res = await start(ws.a.pat);
    const id = res.json().data.verificationId;
    await sql`update whatsapp_verifications set status = 'verified', verified_phone_number = '+201012345678', verified_at = now() where id = ${id}`;
    const logs = await call('GET', '/api/v1/verification/whatsapp/logs', ws.a.pat);
    expect(logs.statusCode, logs.body).toBe(200);
    const row = logs.json().data.logs.find((r: { verificationId: string }) => r.verificationId === id);
    expect(row.phoneMasked).toBe('+2010••••678');
    expect(row.phoneNumber).toBeUndefined();
    expect(JSON.stringify(logs.json())).not.toContain(res.json().data.token);
  });

  it('reports statistics, settings and the plan limits', async () => {
    const res = await call('GET', '/api/v1/verification/whatsapp/overview', ws.a.pat);
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json().data;
    expect(data.settings.receiver).toMatchObject({ id: ws.a.sessionId, connected: true });
    expect(data.limits.pending).toBeGreaterThan(0);
    expect(data.stats.verified).toBeGreaterThan(0);
    expect(data.stats.successRate).toBeGreaterThanOrEqual(0);
  });

  it('configures a signed webhook and never re-exposes its secret', async () => {
    const w = await createWorkspace('verify-api-hook', 'pro', null);
    try {
      await call('PATCH', '/api/v1/verification/whatsapp/settings', w.pat, { receiverSessionId: w.sessionId });

      const bad = await call('PATCH', '/api/v1/verification/whatsapp/settings', w.pat, { webhookUrl: 'ftp://example.com/hook' });
      expect(bad.statusCode).toBe(422);
      expect(bad.json().code).toBe('invalid_webhook_url');

      const saved = await call('PATCH', '/api/v1/verification/whatsapp/settings', w.pat, { webhookUrl: 'https://example.com/hook' });
      expect(saved.statusCode, saved.body).toBe(200);
      const secret = saved.json().data.webhookSecret as string;
      expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{20,}$/);
      expect(saved.json().data.settings.webhook).toMatchObject({ url: 'https://example.com/hook', hasSecret: true });

      // Stored sealed: the plaintext secret never sits in the column.
      const [row] = await sql<{ webhook_secret: string }[]>`
        select webhook_secret from whatsapp_verification_settings where workspace_id = ${w.id}`;
      expect(row!.webhook_secret).not.toContain(secret);

      // Saving the same URL again keeps the secret; rotating mints a new one.
      const again = await call('PATCH', '/api/v1/verification/whatsapp/settings', w.pat, { webhookUrl: 'https://example.com/hook' });
      expect(again.json().data.webhookSecret).toBeUndefined();
      const rotated = await call('PATCH', '/api/v1/verification/whatsapp/settings', w.pat, {
        webhookUrl: 'https://example.com/hook',
        rotateWebhookSecret: true,
      });
      expect(rotated.json().data.webhookSecret).toBeTruthy();
      expect(rotated.json().data.webhookSecret).not.toBe(secret);
    } finally {
      await sql`delete from workspaces where id = ${w.id}`;
    }
  });

  it('schedules a webhook when a verification completes', async () => {
    const w = await createWorkspace('verify-api-hook-run', 'pro', null);
    try {
      await call('PATCH', '/api/v1/verification/whatsapp/settings', w.pat, {
        receiverSessionId: w.sessionId,
        webhookUrl: 'https://example.com/hook',
      });
      const res = await start(w.pat);
      expect(res.statusCode, res.body).toBe(201);
      const { verificationId, token } = res.json().data;

      const result = await consumeInboundVerification(sql, {
        workspaceId: w.id,
        sessionId: w.sessionId,
        tokenHash: hashVerificationToken(verificationTokenKey(Buffer.alloc(32, 5)), token),
        senderPhone: '+201000000009',
        messageId: 1,
      });
      expect(result.outcome).toBe('verified');

      const [row] = await sql<{ webhook_next_at: Date | null }[]>`
        select webhook_next_at from whatsapp_verifications where id = ${verificationId}`;
      expect(row!.webhook_next_at).not.toBeNull();
    } finally {
      await sql`delete from workspaces where id = ${w.id}`;
    }
  });

  it('does not let an OTP-only key use verification', async () => {
    const key = generateKey('pat');
    await db.insert(apiKeys).values({ workspaceId: ws.a.id, name: 'otp', keyHash: key.hash, prefix: key.prefix, scopes: ['otp:send'] });
    const res = await start(key.key);
    expect(res.statusCode).toBe(403);
  });
});

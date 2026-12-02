import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import {
  apiKeys,
  claimDueVerificationWebhooks,
  consumeInboundVerification,
  createDb,
  createListener,
  hashVerificationToken,
  loadVerificationWebhookTargets,
  runMigrations,
  sessions,
  settleVerificationWebhook,
  workspaces,
} from '@wa/db';
import { verificationTokenKey } from '@wa/provider';
import { verificationWebhookPayload } from '@wa/shared';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { createAuth } from '../src/lib/auth';
import { EventBus } from '../src/lib/events';
import { generateKey } from '../src/lib/keys';
import { createThrottle } from '../src/lib/throttle';
import { isPrivateAddress, openWebhookSecret, sendVerificationWebhook, signVerificationWebhook } from '../src/lib/verification-webhook';
import { WorkerClient } from '../src/lib/workers';

const dbUrl = process.env.TEST_DATABASE_URL;

describe('verification webhook signing', () => {
  it('signs the timestamp and the raw body together', () => {
    const secret = 'whsec_test';
    const timestamp = '1796000000';
    const body = '{"event":"whatsapp.verification.verified"}';
    const expected = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex')}`;
    expect(signVerificationWebhook(secret, timestamp, body)).toBe(expected);
    // A different timestamp is a different signature, so a captured request can't be replayed.
    expect(signVerificationWebhook(secret, '1796000001', body)).not.toBe(expected);
  });

  it('refuses private and reserved addresses', () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', 'fe80::1']) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '2001:4860:4860::8888']) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });

  it('posts the payload with a signature over the exact bytes', async () => {
    const hits: { body: string; headers: Record<string, string | string[] | undefined> }[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        hits.push({ body, headers: req.headers });
        res.writeHead(204).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    try {
      const payload = verificationWebhookPayload({
        workspaceId: 'ws_1',
        verificationId: 'v_1',
        phoneNumber: '+201012345678',
        verifiedAt: new Date('2026-12-01T12:00:00.000Z'),
      });
      const result = await sendVerificationWebhook(
        { url: `http://127.0.0.1:${port}/hook`, secret: 'whsec_test' },
        payload,
        { allowPrivate: true },
      );
      expect(result).toEqual({ ok: true, status: 204, error: null });
      expect(hits).toHaveLength(1);

      const hit = hits[0]!;
      expect(hit.headers['content-type']).toBe('application/json');
      expect(hit.headers['x-wa-event']).toBe('whatsapp.verification.verified');
      expect(hit.headers['x-wa-delivery']).toBe('v_1');
      expect(JSON.parse(hit.body).phoneNumber).toBe('+201012345678');
      expect(hit.headers['x-wa-signature']).toBe(signVerificationWebhook('whsec_test', String(hit.headers['x-wa-timestamp']), hit.body));
    } finally {
      server.close();
    }
  });
});

describe.skipIf(!dbUrl)('verification webhook delivery (db)', () => {
  it('blocks private targets on test-delivery, retries a 500, and delivers the signed verified payload once', async () => {
    await runMigrations(dbUrl!);
    const { sql, db, end } = createDb(dbUrl!, { max: 4 });
    const logger = pino({ level: 'silent' });
    const events = new EventBus({ createListener: () => createListener(dbUrl!), sql, logger });
    await events.start();
    const encryptionKey = Buffer.alloc(32, 9);
    const app = await buildApp(
      {
        sql,
        db,
        auth: createAuth(sql),
        events,
        workers: new WorkerClient(sql, 'x'.repeat(16)),
        throttle: createThrottle(sql),
        otp: { key: Buffer.alloc(32, 1), sender: null, dailyLimit: 0 },
        encryptionKey,
      },
      { logger, corsOrigins: [], publicUrl: 'http://test' },
    );

    const hits: { status: number; body: string; headers: Record<string, string | string[] | undefined> }[] = [];
    let nextStatus = 500;
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        hits.push({ status: nextStatus, body, headers: req.headers });
        res.writeHead(nextStatus).end('ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    let workspaceId = '';
    try {
      const [w] = await db.insert(workspaces).values({ name: 'verify-hook-e2e', planId: 'pro' }).returning();
      workspaceId = w!.id;
      const key = generateKey('pat');
      await db.insert(apiKeys).values({ workspaceId, name: 'test', keyHash: key.hash, prefix: key.prefix });
      const [session] = await db
        .insert(sessions)
        .values({ workspaceId, name: 'Receiver', phone: '+201000000077', status: 'connected', desiredState: 'running' })
        .returning();

      const targetUrl = `http://127.0.0.1:${port}/wa-hook`;
      const saved = await app.inject({
        method: 'PATCH',
        url: '/api/v1/verification/whatsapp/settings',
        headers: { authorization: `Bearer ${key.key}` },
        payload: { receiverSessionId: session!.id, webhookUrl: targetUrl },
      });
      expect(saved.statusCode, saved.body).toBe(200);
      const webhookSecret = saved.json().data.webhookSecret as string;
      expect(webhookSecret).toMatch(/^whsec_/);

      // 1. Live `/webhook/test` route refuses loopback/private IPs (SSRF protection) and records the failure.
      const blocked = await app.inject({
        method: 'POST',
        url: '/api/v1/verification/whatsapp/webhook/test',
        headers: { authorization: `Bearer ${key.key}` },
      });
      expect(blocked.statusCode, blocked.body).toBe(200);
      expect(blocked.json().data).toMatchObject({ ok: false, status: null, error: 'The webhook URL points to a private address' });
      expect(hits).toHaveLength(0);

      // 2. Start + consume an inbound verification -> schedules webhook delivery.
      const started = await app.inject({
        method: 'POST',
        url: '/api/v1/verification/whatsapp/start',
        headers: { authorization: `Bearer ${key.key}` },
        payload: { phoneNumber: '+201012345678', metadata: { orderId: 'ORD-99' } },
      });
      expect(started.statusCode, started.body).toBe(201);
      const { verificationId, token } = started.json().data as { verificationId: string; token: string };

      const consumed = await consumeInboundVerification(sql, {
        workspaceId,
        sessionId: session!.id,
        tokenHash: hashVerificationToken(verificationTokenKey(encryptionKey), token),
        senderPhone: '+201012345678',
        messageId: 77,
      });
      expect(consumed.outcome).toBe('verified');

      // 3. First claim + delivery hits HTTP 500 -> backs off without marking delivered.
      const firstBatch = await claimDueVerificationWebhooks(sql, 10);
      const due1 = firstBatch.find((r) => r.id === verificationId);
      expect(due1).toBeDefined();
      const target = (await loadVerificationWebhookTargets(sql, [workspaceId])).get(workspaceId)!;
      const unsealed = openWebhookSecret(encryptionKey, workspaceId, target.sealedSecret!);
      expect(unsealed).toBe(webhookSecret);

      const failRes = await sendVerificationWebhook(
        { url: target.url!, secret: unsealed },
        verificationWebhookPayload({
          workspaceId,
          verificationId: due1!.id,
          phoneNumber: due1!.phoneNumber,
          requestedPhoneNumber: due1!.requestedPhoneNumber,
          metadata: due1!.metadata,
          createdAt: due1!.createdAt,
          expiresAt: due1!.expiresAt,
          verifiedAt: due1!.verifiedAt,
        }),
        { allowPrivate: true },
      );
      expect(failRes).toEqual({ ok: false, status: 500, error: 'The receiver answered HTTP 500' });
      await settleVerificationWebhook(sql, {
        id: due1!.id,
        workspaceId,
        ok: failRes.ok,
        status: failRes.status,
        error: failRes.error,
        attempts: due1!.attempts,
      });

      const [afterFail] = await sql<{ webhook_attempts: number; webhook_delivered_at: Date | null; webhook_next_at: Date | null }[]>`
        select webhook_attempts, webhook_delivered_at, webhook_next_at from whatsapp_verifications where id = ${verificationId}`;
      expect(afterFail!.webhook_attempts).toBe(1);
      expect(afterFail!.webhook_delivered_at).toBeNull();
      expect(afterFail!.webhook_next_at).not.toBeNull();

      // 4. Make retry due now, switch receiver to 200 -> delivers once with valid HMAC signature.
      nextStatus = 200;
      await sql`update whatsapp_verifications set webhook_next_at = now() - interval '1 second' where id = ${verificationId}`;
      const secondBatch = await claimDueVerificationWebhooks(sql, 10);
      const due2 = secondBatch.find((r) => r.id === verificationId);
      expect(due2?.attempts).toBe(2);

      const okRes = await sendVerificationWebhook(
        { url: target.url!, secret: unsealed },
        verificationWebhookPayload({
          workspaceId,
          verificationId: due2!.id,
          phoneNumber: due2!.phoneNumber,
          requestedPhoneNumber: due2!.requestedPhoneNumber,
          metadata: due2!.metadata,
          createdAt: due2!.createdAt,
          expiresAt: due2!.expiresAt,
          verifiedAt: due2!.verifiedAt,
        }),
        { allowPrivate: true },
      );
      expect(okRes).toEqual({ ok: true, status: 200, error: null });
      await settleVerificationWebhook(sql, {
        id: due2!.id,
        workspaceId,
        ok: okRes.ok,
        status: okRes.status,
        error: okRes.error,
        attempts: due2!.attempts,
      });

      expect(hits).toHaveLength(2);
      const delivered = hits[1]!;
      expect(delivered.headers['x-wa-event']).toBe('whatsapp.verification.verified');
      expect(delivered.headers['x-wa-delivery']).toBe(verificationId);
      expect(delivered.headers['x-wa-signature']).toBe(
        signVerificationWebhook(webhookSecret, String(delivered.headers['x-wa-timestamp']), delivered.body),
      );
      expect(JSON.parse(delivered.body)).toMatchObject({
        event: 'whatsapp.verification.verified',
        workspaceId,
        verificationId,
        status: 'verified',
        phoneNumber: '+201012345678',
        requestedPhoneNumber: '+201012345678',
        metadata: { orderId: 'ORD-99' },
      });

      const [afterOk] = await sql<{ webhook_delivered_at: Date | null; webhook_next_at: Date | null }[]>`
        select webhook_delivered_at, webhook_next_at from whatsapp_verifications where id = ${verificationId}`;
      expect(afterOk!.webhook_delivered_at).not.toBeNull();
      expect(afterOk!.webhook_next_at).toBeNull();

      // Never claimed again once delivered.
      const thirdBatch = await claimDueVerificationWebhooks(sql, 10);
      expect(thirdBatch.find((r) => r.id === verificationId)).toBeUndefined();
    } finally {
      server.close();
      await app.close();
      if (workspaceId) await sql`delete from workspaces where id = ${workspaceId}`;
      await events.stop();
      await end();
    }
  });
});

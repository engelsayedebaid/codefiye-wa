import { randomUUID } from 'node:crypto';
import {
  expireVerifications,
  generateVerificationToken,
  hashVerificationToken,
  listVerifications,
  loadVerificationSettings,
  verificationStats,
} from '@wa/db';
import { verificationTokenKey } from '@wa/provider';
import {
  maskVerifiedPhone,
  normalizePhone,
  ok,
  successSchema,
  VERIFICATION_STATUSES,
  verificationMessage,
  verificationPlanLimits,
  VERIFICATION_TTL_MAX_SEC,
  VERIFICATION_TTL_MIN_SEC,
  whatsappDeepLink,
} from '@wa/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Deps } from '../deps';
import { assertScope, requirePat } from '../lib/auth';
import { conflict, notFound, tooMany, unavailable, unprocessable } from '../lib/errors';
import { assertActive } from '../lib/limits';

const tags = ['Inbound verification'];

const metadataBody = z
  .record(z.string().max(64), z.string().max(500))
  .refine((value) => Object.keys(value).length <= 20, { message: 'At most 20 metadata keys' });

const statusSchema = z.enum(VERIFICATION_STATUSES);

const verificationDto = z.object({
  verificationId: z.uuid(),
  status: statusSchema,
  /** What the client said the number would be (E.164), when it said. */
  requestedPhoneNumber: z.string().nullable(),
  /** The number WhatsApp reported for the message that arrived — the only trusted one. */
  phoneNumber: z.string().nullable(),
  metadata: z.record(z.string(), z.string()),
  failureReason: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
  verifiedAt: z.string().nullable(),
});

const startDto = z.object({
  verificationId: z.uuid(),
  status: z.literal('pending'),
  /** Shown once: we keep only its hash, so a lost token means starting again. */
  token: z.string(),
  whatsappUrl: z.string(),
  message: z.string(),
  expiresAt: z.string(),
});

/**
 * Inbound ("reverse") WhatsApp verification: the user writes to us, we trust the sender's number.
 *
 * Nothing here sends a message. `start` only mints a token and a `wa.me` link; the request becomes
 * `verified` when the worker sees the token arrive (see apps/worker/src/verification.ts), which is
 * also where the sender's number comes from.
 */
export function verificationRoutes({ sql, throttle, encryptionKey }: Deps): FastifyPluginAsyncZod {
  /** Throws 503 when the deployment has no AUTH_ENCRYPTION_KEY (tokens couldn't be hashed). */
  function tokenKey() {
    if (!encryptionKey) throw unavailable('Inbound verification is not configured on this server', 'verification_unavailable');
    return verificationTokenKey(encryptionKey);
  }

  async function owned(id: string, workspaceId: string) {
    const [row] = await sql<
      {
        id: string;
        requested_phone_number: string | null;
        verified_phone_number: string | null;
        status: (typeof VERIFICATION_STATUSES)[number];
        metadata: Record<string, string>;
        failure_reason: string | null;
        expires_at: Date;
        verified_at: Date | null;
        created_at: Date;
      }[]
    >`
      select id, requested_phone_number, verified_phone_number, status, metadata, failure_reason, expires_at, verified_at, created_at
      from whatsapp_verifications where id = ${id} and workspace_id = ${workspaceId}`;
    if (!row) throw notFound('Verification not found', 'verification_not_found');
    return row;
  }

  const dto = (row: Awaited<ReturnType<typeof owned>>) => ({
    verificationId: row.id,
    status: row.status,
    requestedPhoneNumber: row.requested_phone_number,
    phoneNumber: row.verified_phone_number,
    metadata: row.metadata ?? {},
    failureReason: row.failure_reason,
    createdAt: new Date(row.created_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    verifiedAt: row.verified_at ? new Date(row.verified_at).toISOString() : null,
  });

  return async (app) => {
    app.post(
      '/v1/verification/whatsapp/start',
      {
        schema: {
          tags,
          summary: 'Start an inbound verification',
          description:
            'Mints a single-use token and a `wa.me` link. Verification only completes when the user sends the token ' +
            'from their own WhatsApp; the number is taken from that message, never from this request.',
          body: z.object({
            /** Optional: when given, the sender must be this number (E.164, or `00`/bare international digits). */
            phoneNumber: z.string().trim().min(5).max(30).optional(),
            metadata: metadataBody.optional(),
            ttlSeconds: z.number().int().min(VERIFICATION_TTL_MIN_SEC).max(VERIFICATION_TTL_MAX_SEC).optional(),
          }),
          response: { 201: successSchema(startDto) },
        },
      },
      async (req, reply) => {
        requirePat(req);
        assertScope(req, 'verification:start');
        assertActive(req.auth);
        const key = tokenKey();
        const workspaceId = req.auth.workspaceId;

        const requested = req.body.phoneNumber ? normalizePhone(req.body.phoneNumber) : null;
        if (req.body.phoneNumber && !requested) {
          throw unprocessable('Invalid phone number', { phoneNumber: ['Use an international number like +201012345678'] }, { code: 'invalid_phone' });
        }

        const settings = await loadVerificationSettings(sql, workspaceId);
        if (!settings.enabled) throw conflict('Inbound verification is turned off for this workspace', 'verification_disabled');
        const receiver = settings.receiver;
        if (!receiver) throw conflict('Choose the WhatsApp number that receives verifications first', 'receiver_not_configured');
        if (!receiver.phone) throw conflict('The receiving number has not connected to WhatsApp yet', 'receiver_not_ready');

        const limits = verificationPlanLimits(req.auth.planId);
        const ttl = Math.min(req.body.ttlSeconds ?? settings.ttlSeconds, limits.ttlSeconds, VERIFICATION_TTL_MAX_SEC);

        // Per number, per workspace and per caller: a burst of requests can't be used to enumerate or spam.
        // A person retrying their own verification is normal, so the number's window is generous; the
        // workspace cap is what actually stops abuse.
        await throttle.consume(
          [
            { key: `vf:ws:${workspaceId}`, limit: 120, windowSec: 3600 },
            ...(requested ? [{ key: `vf:phone:${workspaceId}:${requested}`, limit: 10, windowSec: 3600 }] : []),
            { key: `vf:ip:${req.ip}`, limit: 120, windowSec: 3600 },
          ],
          'Too many verification requests. Try again later.',
        );

        const token = generateVerificationToken();
        const tokenHash = hashVerificationToken(key, token);
        const link = whatsappDeepLink(receiver.phone, token);
        if (!link) throw conflict('The receiving number is not a valid phone number', 'receiver_not_ready');

        const id = randomUUID();
        await sql.begin(async (tx) => {
          // Serialises the caps of one workspace without a table of its own.
          await tx`select pg_advisory_xact_lock(hashtext(${`verification:${workspaceId}`}))`;
          const [pending] = await tx<{ n: number }[]>`
            select count(*)::int as n from whatsapp_verifications
            where workspace_id = ${workspaceId} and status = 'pending' and expires_at > now()`;
          if ((pending?.n ?? 0) >= limits.pending) {
            throw tooMany('Too many verifications are waiting for an answer. Wait for one to expire, or cancel it.', 60, 'verification_pending_limit');
          }
          if (limits.daily !== null) {
            const [today] = await tx<{ n: number }[]>`
              select count(*)::int as n from whatsapp_verifications
              where workspace_id = ${workspaceId} and created_at >= date_trunc('day', now())`;
            if ((today?.n ?? 0) >= limits.daily) {
              throw tooMany('Daily verification limit reached for this workspace', 3600, 'verification_daily_limit');
            }
          }
          await tx`
            insert into whatsapp_verifications (id, workspace_id, token_hash, requested_phone_number, metadata, receiver_session_id, expires_at)
            values (${id}, ${workspaceId}, ${tokenHash}, ${requested}, ${tx.json((req.body.metadata ?? {}) as never)},
                    ${receiver.id}, now() + make_interval(secs => ${ttl}))`;
        });

        const [row] = await sql<{ expires_at: Date }[]>`select expires_at from whatsapp_verifications where id = ${id}`;
        reply.code(201);
        return ok({
          verificationId: id,
          status: 'pending' as const,
          token,
          whatsappUrl: link,
          message: verificationMessage(token),
          expiresAt: new Date(row!.expires_at).toISOString(),
        });
      },
    );

    app.get(
      '/v1/verification/whatsapp/status/:verificationId',
      {
        schema: {
          tags,
          summary: 'Read one verification',
          params: z.object({ verificationId: z.uuid() }),
          response: { 200: successSchema(verificationDto) },
        },
      },
      async (req) => {
        requirePat(req);
        assertScope(req, 'verification:read');
        await expireVerifications(sql, req.auth.workspaceId);
        return ok(dto(await owned(req.params.verificationId, req.auth.workspaceId)));
      },
    );

    app.post(
      '/v1/verification/whatsapp/cancel/:verificationId',
      {
        schema: {
          tags,
          summary: 'Cancel a pending verification',
          params: z.object({ verificationId: z.uuid() }),
          response: { 200: successSchema(verificationDto) },
        },
      },
      async (req) => {
        requirePat(req);
        assertScope(req, 'verification:start');
        const [cancelled] = await sql<{ id: string }[]>`
          update whatsapp_verifications set status = 'cancelled', cancelled_at = now(), updated_at = now()
          where id = ${req.params.verificationId} and workspace_id = ${req.auth.workspaceId} and status = 'pending'
          returning id`;
        if (!cancelled) {
          const row = await owned(req.params.verificationId, req.auth.workspaceId);
          if (row.status === 'verified') throw conflict('This verification already succeeded', 'already_verified');
          throw conflict('This verification is no longer pending', 'verification_not_pending');
        }
        return ok(dto(await owned(req.params.verificationId, req.auth.workspaceId)));
      },
    );

    app.get(
      '/v1/verification/whatsapp/logs',
      {
        schema: {
          tags,
          summary: 'Recent verification requests',
          querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }),
          response: {
            200: successSchema(
              z.object({
                logs: z.array(
                  z.object({
                    verificationId: z.uuid(),
                    status: statusSchema,
                    requestedPhoneNumber: z.string().nullable(),
                    /** Masked: a list may be seen over someone's shoulder. The full number comes from `status`. */
                    phoneMasked: z.string().nullable(),
                    metadata: z.record(z.string(), z.string()),
                    failureReason: z.string().nullable(),
                    createdAt: z.string(),
                    verifiedAt: z.string().nullable(),
                  }),
                ),
              }),
            ),
          },
        },
      },
      async (req) => {
        requirePat(req);
        assertScope(req, 'verification:read');
        await expireVerifications(sql, req.auth.workspaceId);
        const rows = await listVerifications(sql, req.auth.workspaceId, req.query.limit);
        return ok({
          logs: rows.map((r) => ({
            verificationId: r.id,
            status: r.status,
            requestedPhoneNumber: r.requestedPhoneNumber,
            phoneMasked: maskVerifiedPhone(r.verifiedPhoneNumber),
            metadata: r.metadata,
            failureReason: r.failureReason,
            createdAt: r.createdAt,
            verifiedAt: r.verifiedAt,
          })),
        });
      },
    );

    app.get(
      '/v1/verification/whatsapp/overview',
      {
        schema: {
          tags,
          summary: 'Statistics and settings for the dashboard',
          querystring: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
        },
      },
      async (req) => {
        requirePat(req);
        assertScope(req, 'verification:read');
        await expireVerifications(sql, req.auth.workspaceId);
        const [stats, settings] = await Promise.all([
          verificationStats(sql, req.auth.workspaceId, req.query.days),
          loadVerificationSettings(sql, req.auth.workspaceId),
        ]);
        const limits = verificationPlanLimits(req.auth.planId);
        return ok({ stats, settings, limits });
      },
    );

    app.patch(
      '/v1/verification/whatsapp/settings',
      {
        schema: {
          tags,
          summary: 'Change the receiving number and the token lifetime',
          body: z.object({
            receiverSessionId: z.uuid().nullable().optional(),
            ttlSeconds: z.number().int().min(VERIFICATION_TTL_MIN_SEC).max(VERIFICATION_TTL_MAX_SEC).optional(),
            enabled: z.boolean().optional(),
            replyOnUnresolved: z.boolean().optional(),
          }),
        },
      },
      async (req) => {
        requirePat(req);
        assertScope(req, 'verification:start');
        const workspaceId = req.auth.workspaceId;
        const body = req.body;
        if (body.receiverSessionId) {
          const [session] = await sql<{ id: string }[]>`
            select id from sessions where id = ${body.receiverSessionId} and workspace_id = ${workspaceId}`;
          if (!session) throw notFound('Session not found', 'session_not_found');
        }
        await sql`
          insert into whatsapp_verification_settings (workspace_id, receiver_session_id, ttl_seconds, enabled, reply_on_unresolved)
          values (${workspaceId}, ${body.receiverSessionId ?? null}, ${body.ttlSeconds ?? 900}, ${body.enabled ?? true}, ${body.replyOnUnresolved ?? true})
          on conflict (workspace_id) do update set
            receiver_session_id = ${
              body.receiverSessionId === undefined ? sql`whatsapp_verification_settings.receiver_session_id` : body.receiverSessionId
            },
            ttl_seconds = coalesce(${body.ttlSeconds ?? null}, whatsapp_verification_settings.ttl_seconds),
            enabled = coalesce(${body.enabled ?? null}, whatsapp_verification_settings.enabled),
            reply_on_unresolved = coalesce(${body.replyOnUnresolved ?? null}, whatsapp_verification_settings.reply_on_unresolved),
            updated_at = now()`;
        return ok({ settings: await loadVerificationSettings(sql, workspaceId) });
      },
    );
  };
}

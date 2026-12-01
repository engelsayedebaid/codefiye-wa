import { createHmac, randomInt } from 'node:crypto';
import {
  formatVerificationToken,
  type VerificationStatus,
  VERIFICATION_ALPHABET,
  VERIFICATION_TOKEN_LENGTH,
} from '@wa/shared';
import type { Sql } from './client';

/**
 * Inbound ("reverse") WhatsApp verification, database side. Shared by the API (which creates and
 * reads requests) and the worker (which consumes one when the token arrives).
 */

/** HMAC-SHA256 of a token. Only this is stored, so a database leak can't be replayed. */
export function hashVerificationToken(key: Buffer, token: string): string {
  return createHmac('sha256', key).update(token, 'utf8').digest('hex');
}

/** `CF-` + 10 Crockford base32 characters, drawn from the CSPRNG one character at a time. */
export function generateVerificationToken(): string {
  let body = '';
  for (let i = 0; i < VERIFICATION_TOKEN_LENGTH; i++) body += VERIFICATION_ALPHABET[randomInt(VERIFICATION_ALPHABET.length)];
  return formatVerificationToken(body);
}

export type VerificationRow = {
  id: string;
  workspace_id: string;
  requested_phone_number: string | null;
  verified_phone_number: string | null;
  status: VerificationStatus;
  metadata: Record<string, string>;
  receiver_session_id: string | null;
  session_id: string | null;
  failure_reason: string | null;
  attempts: number;
  expires_at: Date;
  verified_at: Date | null;
  cancelled_at: Date | null;
  created_at: Date;
};

export type ConsumeOutcome =
  | { outcome: 'verified'; id: string; phone: string; metadata: Record<string, string>; verifiedAt: Date }
  | { outcome: 'mismatch' | 'expired' | 'consumed' | 'cancelled' | 'failed' | 'unknown' };

/**
 * Tries to consume the request a token belongs to, for the number WhatsApp reported.
 *
 * One statement does all of it: token, workspace, still pending, not expired, and — when the client
 * named a number — the sender must be that number. Two messages arriving together can't both win,
 * and a redelivered message finds the request already consumed. A sender whose number doesn't match
 * is counted as an attempt but never consumes the request: the real owner can still verify.
 */
export async function consumeInboundVerification(
  sql: Sql,
  input: { workspaceId: string; sessionId: string; tokenHash: string; senderPhone: string; messageId: number },
): Promise<ConsumeOutcome> {
  const [row] = await sql<{ id: string; verified_phone_number: string; metadata: Record<string, string>; verified_at: Date }[]>`
    update whatsapp_verifications
    set status = 'verified',
        verified_phone_number = ${input.senderPhone},
        verified_at = now(),
        consumed_at = now(),
        session_id = ${input.sessionId},
        consumed_message_id = ${input.messageId},
        failure_reason = null,
        updated_at = now()
    where token_hash = ${input.tokenHash}
      and workspace_id = ${input.workspaceId}
      and status = 'pending'
      and expires_at > now()
      and (requested_phone_number is null or requested_phone_number = ${input.senderPhone})
    returning id, verified_phone_number, metadata, verified_at`;
  if (row) {
    return { outcome: 'verified', id: row.id, phone: row.verified_phone_number, metadata: row.metadata ?? {}, verifiedAt: new Date(row.verified_at) };
  }

  const [state] = await sql<{ id: string; status: VerificationStatus; expired: boolean; same_phone: boolean }[]>`
    select id, status, expires_at <= now() as expired,
      (requested_phone_number is null or requested_phone_number = ${input.senderPhone}) as same_phone
    from whatsapp_verifications
    where token_hash = ${input.tokenHash} and workspace_id = ${input.workspaceId}`;
  if (!state) return { outcome: 'unknown' };
  if (state.status !== 'pending') return { outcome: state.status === 'verified' ? 'consumed' : state.status };
  if (state.expired) {
    await sql`update whatsapp_verifications set status = 'expired', updated_at = now() where id = ${state.id} and status = 'pending'`;
    return { outcome: 'expired' };
  }
  // Pending and not expired, so the sender is a different number than the one the client named.
  await sql`
    update whatsapp_verifications
    set attempts = attempts + 1, failure_reason = 'phone_mismatch', updated_at = now()
    where id = ${state.id} and status = 'pending'`;
  return { outcome: 'mismatch' };
}

/** Moves pending requests whose time is up to `expired`. Cheap enough to run on each read. */
export async function expireVerifications(sql: Sql, workspaceId?: string): Promise<number> {
  const rows = workspaceId
    ? await sql`update whatsapp_verifications set status = 'expired', updated_at = now() where status = 'pending' and expires_at <= now() and workspace_id = ${workspaceId} returning id`
    : await sql`update whatsapp_verifications set status = 'expired', updated_at = now() where status = 'pending' and expires_at <= now() returning id`;
  return rows.length;
}

export type VerificationStats = {
  total: number;
  verified: number;
  pending: number;
  expired: number;
  failed: number;
  cancelled: number;
  today: number;
  /** verified ÷ (verified + expired + failed), 0–1. */
  successRate: number;
};

export async function verificationStats(sql: Sql, workspaceId: string, days = 30): Promise<VerificationStats> {
  const [row] = await sql<
    { total: number; verified: number; pending: number; expired: number; failed: number; cancelled: number; today: number }[]
  >`
    select count(*)::int as total,
      count(*) filter (where status = 'verified')::int as verified,
      count(*) filter (where status = 'pending')::int as pending,
      count(*) filter (where status = 'expired')::int as expired,
      count(*) filter (where status = 'failed')::int as failed,
      count(*) filter (where status = 'cancelled')::int as cancelled,
      count(*) filter (where created_at >= date_trunc('day', now()))::int as today
    from whatsapp_verifications
    where workspace_id = ${workspaceId}
      and created_at >= now() - make_interval(days => ${days})`;
  const s = row ?? { total: 0, verified: 0, pending: 0, expired: 0, failed: 0, cancelled: 0, today: 0 };
  const finished = s.verified + s.expired + s.failed;
  return { ...s, successRate: finished === 0 ? 0 : s.verified / finished };
}

export type VerificationListItem = {
  id: string;
  requestedPhoneNumber: string | null;
  verifiedPhoneNumber: string | null;
  status: VerificationStatus;
  metadata: Record<string, string>;
  failureReason: string | null;
  createdAt: string;
  verifiedAt: string | null;
  expiresAt: string;
};

export async function listVerifications(sql: Sql, workspaceId: string, limit = 50): Promise<VerificationListItem[]> {
  const rows = await sql<VerificationRow[]>`
    select id, workspace_id, requested_phone_number, verified_phone_number, status, metadata,
      receiver_session_id, session_id, failure_reason, attempts, expires_at, verified_at, cancelled_at, created_at
    from whatsapp_verifications
    where workspace_id = ${workspaceId}
    order by created_at desc
    limit ${limit}`;
  return rows.map((r) => ({
    id: r.id,
    requestedPhoneNumber: r.requested_phone_number,
    verifiedPhoneNumber: r.verified_phone_number,
    status: r.status,
    metadata: r.metadata ?? {},
    failureReason: r.failure_reason,
    createdAt: new Date(r.created_at).toISOString(),
    verifiedAt: r.verified_at ? new Date(r.verified_at).toISOString() : null,
    expiresAt: new Date(r.expires_at).toISOString(),
  }));
}

/** The number the link points at, with enough about it for the dashboard to warn when it's offline. */
export async function loadVerificationSettings(
  sql: Sql,
  workspaceId: string,
): Promise<{ enabled: boolean; ttlSeconds: number; replyOnUnresolved: boolean; receiver: { id: string; name: string; phone: string | null; status: string; connected: boolean } | null }> {
  const [row] = await sql<
    {
      enabled: boolean;
      ttl_seconds: number;
      reply_on_unresolved: boolean;
      session_id: string | null;
      name: string | null;
      phone: string | null;
      status: string | null;
      desired_state: string | null;
    }[]
  >`
    select s.enabled, s.ttl_seconds, s.reply_on_unresolved,
      r.id as session_id, r.name, r.phone, r.status, r.desired_state
    from whatsapp_verification_settings s
    left join sessions r on r.id = s.receiver_session_id and r.workspace_id = s.workspace_id
    where s.workspace_id = ${workspaceId}`;
  const receiver =
    row?.session_id && row.name
      ? {
          id: row.session_id,
          name: row.name,
          phone: row.phone,
          status: row.status ?? 'created',
          connected: row.desired_state === 'running' && row.status === 'connected',
        }
      : null;
  return {
    enabled: row?.enabled ?? true,
    ttlSeconds: row?.ttl_seconds ?? 900,
    replyOnUnresolved: row?.reply_on_unresolved ?? true,
    receiver,
  };
}

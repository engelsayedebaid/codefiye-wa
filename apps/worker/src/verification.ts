import {
  consumeInboundVerification,
  hashVerificationToken,
  loadVerificationSettings,
} from '@wa/db';
import { verificationTokenKey } from '@wa/provider';
import {
  extractVerificationToken,
  jidToPhone,
  VERIFICATION_UNRESOLVED_REPLY,
  type WaEvent,
} from '@wa/shared';
import type { Logger } from 'pino';
import type { Sql } from '@wa/db';

/**
 * Inbound ("reverse") WhatsApp verification, worker side.
 *
 * Called from `SessionRunner.onMessage` for every direct message, after it is stored. It returns
 * immediately for anything that doesn't carry a token, so the normal pipeline is untouched.
 *
 * The number we verify is the sender's, as WhatsApp addressed the message — never something the
 * client submitted. When WhatsApp hides it (a LID we have no mapping for) we don't guess: we say so,
 * at most once per chat per ten minutes.
 */

export type InboundVerificationInput = {
  sql: Sql;
  sessionId: string;
  workspaceId: string;
  messageId: number;
  /** Sender JID (`…@s.whatsapp.net`, or a `…@lid` WhatsApp gave no number for). */
  from: string;
  /** The chat to answer in (the same as `from` in a 1:1 chat). */
  chatJid: string;
  text: string | null;
  isGroup: boolean;
  encryptionKey: Buffer;
  log: Logger;
  publish: (event: WaEvent) => Promise<unknown>;
};

/** The sender's phone number in E.164, resolving a LID through the pairs the phone taught us. */
async function senderPhone(sql: Sql, sessionId: string, from: string): Promise<string | null> {
  const direct = jidToPhone(from);
  if (direct) return direct;
  if (!from.endsWith('@lid')) return null;
  const [row] = await sql<{ pn: string }[]>`
    select pn from contact_lids where session_id = ${sessionId} and lid = ${from}`;
  return row ? jidToPhone(row.pn) : null;
}

/**
 * A short explanation, at most once per chat per ten minutes: a burst of messages must not turn
 * into a burst of replies. Uses the shared `throttles` table so every worker agrees.
 */
async function claimUnresolvedReply(sql: Sql, sessionId: string, chatJid: string): Promise<boolean> {
  const hits = await hitThrottle(sql, `vf:reply:${sessionId}:${chatJid}`, 10);
  return hits === 1;
}

/** Counts one hit for `key` in a window of `minutes`, returning the new count. */
async function hitThrottle(sql: Sql, key: string, minutes: number): Promise<number> {
  const [row] = await sql<{ hits: number }[]>`
    insert into throttles (key, hits, reset_at)
    values (${key}, 1, now() + make_interval(mins => ${minutes}))
    on conflict (key) do update set
      hits = case when throttles.reset_at <= now() then 1 else throttles.hits + 1 end,
      reset_at = case when throttles.reset_at <= now() then excluded.reset_at else throttles.reset_at end
    returning hits`;
  return row?.hits ?? 1;
}

/** Queues the "show your number" answer behind the session's normal send queue (paced, not immediate). */
async function queueUnresolvedReply(sql: Sql, input: { workspaceId: string; sessionId: string; chatJid: string }) {
  const text = `${VERIFICATION_UNRESOLVED_REPLY.ar}\n\n${VERIFICATION_UNRESOLVED_REPLY.en}`;
  await sql`
    insert into messages (workspace_id, session_id, direction, remote_jid, type, content, status, not_before)
    values (${input.workspaceId}, ${input.sessionId}, 'out', ${input.chatJid}, 'text',
      ${sql.json({ type: 'text', text, sentFrom: 'verification', reachable: true } as never)},
      'queued', now())`;
}

export async function handleInboundVerification(input: InboundVerificationInput): Promise<boolean> {
  if (input.isGroup || !input.text) return false;
  const token = extractVerificationToken(input.text);
  if (!token) return false;

  const { sql } = input;
  const tokenHash = hashVerificationToken(verificationTokenKey(input.encryptionKey), token);
  const phone = await senderPhone(sql, input.sessionId, input.from);

  if (!phone) {
    // Is this even ours? Answer only when the token belongs to this workspace's open request.
    const [known] = await sql<{ id: string }[]>`
      select id from whatsapp_verifications
      where token_hash = ${tokenHash} and workspace_id = ${input.workspaceId}
        and status = 'pending' and expires_at > now()`;
    if (!known) return false;
    const settings = await loadVerificationSettings(sql, input.workspaceId);
    if (!settings.replyOnUnresolved) return true;
    if (!(await claimUnresolvedReply(sql, input.sessionId, input.chatJid))) return true;
    await queueUnresolvedReply(sql, { workspaceId: input.workspaceId, sessionId: input.sessionId, chatJid: input.chatJid });
    input.log.info({ verificationId: known.id }, 'verification token from an unresolved number; asked for the number');
    return true;
  }

  // One number can't sit and guess tokens: 20 verification messages an hour, then silence (the
  // request itself is untouched — this only stops a flood from being processed).
  if ((await hitThrottle(sql, `vf:from:${input.sessionId}:${phone}`, 60)) > 20) {
    input.log.warn({ sessionId: input.sessionId }, 'verification messages from one number are throttled');
    return true;
  }

  const result = await consumeInboundVerification(sql, {
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    tokenHash,
    senderPhone: phone,
    messageId: input.messageId,
  });

  if (result.outcome === 'verified') {
    input.log.info({ verificationId: result.id }, 'inbound verification completed');
    await input
      .publish({
        type: 'whatsapp.verification.completed',
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        data: { verificationId: result.id, phoneNumber: result.phone, verifiedAt: result.verifiedAt.toISOString() },
      })
      .catch((err) => input.log.warn({ err }, 'could not publish the verification event'));
    return true;
  }
  // A mismatch is already counted on the row; expired/consumed/unknown need nothing.
  if (result.outcome === 'mismatch') {
    input.log.info('verification token from a different number than requested');
  }
  return true;
}

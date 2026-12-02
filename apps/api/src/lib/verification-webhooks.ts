import {
  claimDueVerificationWebhooks,
  loadVerificationWebhookTargets,
  settleVerificationWebhook,
  type Sql,
} from '@wa/db';
import { verificationWebhookPayload } from '@wa/shared';
import type { Logger } from 'pino';
import { openWebhookSecret, sendVerificationWebhook } from './verification-webhook';

/**
 * Delivers verification webhooks from the API process, not the worker: the worker owns the sockets
 * and must stay responsive, and the signing secrets are sealed with AUTH_ENCRYPTION_KEY, which the
 * API already holds. Claims are atomic (`for update skip locked`), so this is safe on more than one
 * API instance, and a crash after a claim simply retries on the shared backoff.
 */

const TICK_MS = 10_000;
const BATCH = 10;

export function startVerificationWebhooks(options: { sql: Sql; encryptionKey: Buffer; logger: Logger }): () => void {
  const { sql, encryptionKey, logger } = options;
  let running = false;
  let stopped = false;

  async function tick() {
    if (running || stopped) return;
    running = true;
    try {
      const due = await claimDueVerificationWebhooks(sql, BATCH);
      if (due.length === 0) return;

      const targets = await loadVerificationWebhookTargets(sql, [...new Set(due.map((row) => row.workspaceId))]);
      for (const row of due) {
        if (stopped) return;
        const target = targets.get(row.workspaceId);
        if (!target?.url || !target.sealedSecret) {
          // The URL or secret went away between claiming and sending: stop quietly rather than retry.
          await settleVerificationWebhook(sql, {
            id: row.id,
            workspaceId: row.workspaceId,
            ok: false,
            status: null,
            error: 'No webhook is configured',
            attempts: Number.MAX_SAFE_INTEGER,
          });
          continue;
        }

        let secret: string;
        try {
          secret = openWebhookSecret(encryptionKey, row.workspaceId, target.sealedSecret);
        } catch {
          await settleVerificationWebhook(sql, {
            id: row.id,
            workspaceId: row.workspaceId,
            ok: false,
            status: null,
            error: 'The signing secret could not be read (AUTH_ENCRYPTION_KEY changed?)',
            attempts: Number.MAX_SAFE_INTEGER,
          });
          continue;
        }

        const payload = verificationWebhookPayload({
          workspaceId: row.workspaceId,
          verificationId: row.id,
          phoneNumber: row.phoneNumber,
          requestedPhoneNumber: row.requestedPhoneNumber,
          metadata: row.metadata,
          createdAt: row.createdAt,
          expiresAt: row.expiresAt,
          verifiedAt: row.verifiedAt,
        });
        const result = await sendVerificationWebhook({ url: target.url, secret }, payload);
        await settleVerificationWebhook(sql, {
          id: row.id,
          workspaceId: row.workspaceId,
          ok: result.ok,
          status: result.status,
          error: result.error,
          attempts: row.attempts,
        });
        if (result.ok) {
          logger.info({ verificationId: row.id, status: result.status }, 'verification webhook delivered');
        } else {
          logger.warn({ verificationId: row.id, status: result.status, attempts: row.attempts, err: result.error }, 'verification webhook failed');
        }
      }
    } catch (err) {
      logger.warn({ err }, 'verification webhook pass failed');
    } finally {
      running = false;
    }
  }

  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref();
  void tick();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

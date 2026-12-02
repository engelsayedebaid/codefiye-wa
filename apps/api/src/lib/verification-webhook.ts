import { createHmac, randomBytes } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { decrypt, encrypt, verificationWebhookKey } from '@wa/provider';
import {
  isValidVerificationWebhookUrl,
  VERIFICATION_WEBHOOK_SECRET_PREFIX,
  type VerificationWebhookPayload,
} from '@wa/shared';

/**
 * Outbound verification webhooks: the signing scheme and the HTTP call.
 *
 * The receiver gets `X-WA-Signature: sha256=<hex>`, an HMAC-SHA256 of `<timestamp>.<raw body>`, so a
 * captured request can't be replayed with a new timestamp. Requests are checked at connect time
 * against private address ranges: a webhook URL is user input and must not become a way into the
 * database or the private network.
 */

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 4 * 1024;

export class WebhookError extends Error {
  override name = 'WebhookError';
}

const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked4.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked6.addSubnet(net, prefix, 'ipv6');
}

export function isPrivateAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '');
  const family = isIP(bare);
  if (family === 4) return blocked4.check(bare, 'ipv4');
  if (family === 6) return blocked6.check(bare, 'ipv6');
  return true;
}

/** Resolved at connect time, so a hostname that re-resolves to an internal IP is still refused. */
function safeLookup(hostname: string, options: { all?: boolean; family?: number }, callback: (...args: unknown[]) => void) {
  dnsLookup(hostname, { family: options.family ?? 0, all: true }, (err, addresses: LookupAddress[]) => {
    if (err) return callback(err);
    if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
      return callback(new WebhookError(`Webhook host ${hostname} resolves to a private address`));
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
}

/** `sha256=` + HMAC-SHA256 over `<unix seconds>.<raw body>`. */
export function signVerificationWebhook(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex')}`;
}

const aad = (workspaceId: string) => `verification-webhook:${workspaceId}`;

/** `whsec_` + 32 random bytes, shown once and stored only sealed. */
export function generateWebhookSecret(): string {
  return `${VERIFICATION_WEBHOOK_SECRET_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export function sealWebhookSecret(master: Buffer, workspaceId: string, secret: string): string {
  return encrypt(verificationWebhookKey(master), Buffer.from(secret, 'utf8'), aad(workspaceId)).toString('base64');
}

export function openWebhookSecret(master: Buffer, workspaceId: string, sealed: string): string {
  return decrypt(verificationWebhookKey(master), Buffer.from(sealed, 'base64'), aad(workspaceId)).toString('utf8');
}

export type WebhookDeliveryResult = { ok: boolean; status: number | null; error: string | null };

/** POSTs one payload. No redirects are followed (a redirect could point inside the network). */
export async function sendVerificationWebhook(
  target: { url: string; secret: string },
  payload: VerificationWebhookPayload,
  /** Tests only: allow a loopback receiver. */
  options: { allowPrivate?: boolean } = {},
): Promise<WebhookDeliveryResult> {
  if (!isValidVerificationWebhookUrl(target.url)) {
    return { ok: false, status: null, error: 'The webhook URL is not a valid http(s) URL' };
  }
  const url = new URL(target.url);
  if (!options.allowPrivate && isIP(url.hostname) && isPrivateAddress(url.hostname)) {
    return { ok: false, status: null, error: 'The webhook URL points to a private address' };
  }

  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = signVerificationWebhook(target.secret, timestamp, body);

  try {
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const client = url.protocol === 'https:' ? https : http;
      const req = client.request(
        url,
        {
          method: 'POST',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          lookup: options.allowPrivate ? undefined : (safeLookup as never),
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
            'user-agent': 'CodeFiye-Webhooks/1.0',
            'x-wa-event': payload.event,
            'x-wa-delivery': payload.verificationId ?? `test-${Date.now()}`,
            'x-wa-timestamp': timestamp,
            'x-wa-signature': signature,
          },
        },
        resolve,
      );
      req.on('error', reject);
      req.end(body);
    });

    const status = res.statusCode ?? 0;
    // Drain (bounded) so the socket is released, then close it: the body is not used, only the status.
    let read = 0;
    for await (const chunk of res) {
      read += (chunk as Buffer).length;
      if (read >= MAX_RESPONSE_BYTES) break;
    }
    res.destroy();

    if (status >= 200 && status < 300) return { ok: true, status, error: null };
    return { ok: false, status, error: `The receiver answered HTTP ${status}` };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, status: null, error: /timeout|aborted/i.test(message) ? 'The receiver did not answer in time' : message };
  }
}

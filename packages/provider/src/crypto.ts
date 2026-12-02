import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Parses AUTH_ENCRYPTION_KEY (base64 or hex) and insists on exactly 32 bytes. */
export function parseKey(value: string | undefined): Buffer {
  if (!value) throw new Error('AUTH_ENCRYPTION_KEY is not set (32 bytes, base64 or hex)');
  const key = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error(`AUTH_ENCRYPTION_KEY must decode to 32 bytes, got ${key.length}`);
  return key;
}

/**
 * AES-256-GCM. Output layout: iv (12) ‖ tag (16) ‖ ciphertext. `aad` binds the ciphertext to where
 * it is stored, so a row copied to another session/key id fails to decrypt.
 */
export function encrypt(key: Buffer, plaintext: Buffer, aad: string): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function decrypt(key: Buffer, blob: Buffer, aad: string): Buffer {
  if (blob.length < IV_BYTES + TAG_BYTES) throw new Error('ciphertext too short');
  const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, IV_BYTES));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(blob.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(blob.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
}

/**
 * A separate key for another purpose (e.g. the AI providers' keys), derived from the master key.
 * The master key itself is never used for two kinds of data, so one of them can't be read with the
 * other's context.
 */
export function deriveKey(master: Buffer, salt: string): Buffer {
  return Buffer.from(hkdfSync('sha256', master, Buffer.from(salt, 'utf8'), Buffer.from('wa-ai', 'utf8'), 32));
}

/** Separate from session creds and AI keys. AAD is still `otp:{challengeId}` at each call. */
export function otpDeliveryKey(master: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', master, Buffer.from('otp-delivery'), Buffer.from('otp-delivery-v1'), 32));
}

/**
 * The HMAC key for inbound verification tokens. Kept apart from every other derived key, so a token
 * hash can only be checked by a process holding AUTH_ENCRYPTION_KEY (the API and the workers).
 */
export function verificationTokenKey(master: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', master, Buffer.from('inbound-verification'), Buffer.from('inbound-verification-v1'), 32));
}

/**
 * Seals the signing secret a workspace's webhook receiver checks. Separate from the token key so a
 * leaked token hash can't be used to sign a webhook, or the reverse.
 */
export function verificationWebhookKey(master: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', master, Buffer.from('verification-webhook'), Buffer.from('verification-webhook-v1'), 32));
}
